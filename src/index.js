// Hisaab API. Runs on Cloudflare Workers with a D1 (SQLite) database.
import { normalizeIdentifier, normalizeUpi } from '../public/identity.js';
import { UPGRADES } from './schema.js';

const MINUTE = 60_000, DAY = 86_400_000;
const SESSION_DAYS = 60, INVITE_DAYS = 7;
const MAX_AMOUNT = 1_000_000_000; // ₹1 crore, in paise
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const fail = (status, message) => { throw new HttpError(status, message); };

// ---------- crypto ----------
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha256 = async (s) => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

// The browser already stretches the password with 600k rounds of PBKDF2 (see
// public/identity.js), so the server only ever sees a derived key. We hash that again
// with a per-user salt and a secret kept outside the database, so a leaked
// database alone cannot be used to log in or to guess passwords.
async function hashKey(env, salt, key) {
  const k = await crypto.subtle.importKey('raw', enc.encode(env.PEPPER), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(`${salt}:${key}`)));
}
function sameString(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- input checks ----------
function text(v, label, max) {
  if (typeof v !== 'string') fail(400, `${label} is required`);
  const s = v.replace(/\s+/g, ' ').trim();
  if (!s) fail(400, `${label} is required`);
  if (s.length > max) fail(400, `${label} is too long`);
  return s;
}
const validDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const derivedKey = (v) => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : fail(400, 'Invalid password data'));
const secretToken = (v) => (typeof v === 'string' && /^[0-9a-f]{64}$/.test(v) ? v : fail(400, 'This invite link is not valid'));
const identifier = (v) => normalizeIdentifier(v) || fail(400, 'Enter a valid mobile number or email');
const recoveryCode = (v) => (typeof v === 'string' ? v.toLowerCase().replace(/[^0-9a-f]/g, '') : '');

// ---------- rate limiting ----------
async function limit(env, key, max, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, reset_at) VALUES (?1, 1, ?2)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at < ?3 THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at < ?3 THEN ?2 ELSE reset_at END
     RETURNING count`,
  ).bind(key, now + windowMs, now).first();
  if (row.count > max) fail(429, 'Too many attempts. Please wait a while and try again.');
}
const clientIp = (req) => req.headers.get('CF-Connecting-IP') || 'local';

// ---------- sessions ----------
const COOKIE = '__Host-session';
const cookie = (value, maxAge) => `${COOKIE}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
const readCookie = (req) =>
  (req.headers.get('Cookie') || '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

async function startSession(env, userId) {
  const token = randomHex(32), now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM rate_limits WHERE reset_at < ?').bind(now),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)')
      .bind(await sha256(token), userId, now + SESSION_DAYS * DAY),
  ]);
  return cookie(token, SESSION_DAYS * 86_400);
}
const findUser = (env, tokenHash) => env.DB.prepare(
  `SELECT u.id, u.name, u.identifier, p.upi FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN upi_ids p ON p.user_id = u.id
   WHERE s.token_hash = ? AND s.expires_at > ?`,
).bind(tokenHash, Date.now());

// ---------- groups ----------
const findMembership = (env, tokenHash, groupId) => env.DB.prepare(
  `SELECT m.id, m.name, m.is_admin, g.name AS group_name
   FROM sessions s JOIN members m ON m.user_id = s.user_id JOIN groups g ON g.id = m.group_id
   WHERE s.token_hash = ? AND s.expires_at > ? AND m.group_id = ? AND m.active = 1`,
).bind(tokenHash, Date.now(), groupId);

// Checks who is asking and, for group routes, that they are an active member.
// Each trip to the database takes time, so the checks and whatever the route needs to
// read travel together. Nothing read is used unless both checks pass.
async function authorize(env, req, groupId, reads = []) {
  const token = readCookie(req);
  if (!token) fail(401, 'Please log in');
  const hash = await sha256(token);
  const results = await env.DB.batch([findUser(env, hash), ...(groupId ? [findMembership(env, hash, groupId)] : []), ...reads]);
  const user = results.shift().results[0] || fail(401, 'Please log in');
  const me = groupId ? results.shift().results[0] || fail(404, 'Group not found') : null;
  return { user, me, data: results.map((r) => r.results) };
}
const requireAdmin = (me) => me.is_admin || fail(403, 'Only a group admin can do this');
const log = (env, groupId, me, message) =>
  env.DB.prepare('INSERT INTO activity (group_id, actor, text, created_at) VALUES (?, ?, ?, ?)')
    .bind(groupId, me.name, message, Date.now());
const rupees = (paise) => `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0 })}`;

// One member's balance, reading only that group's entries.
const NET_SQL = `
  SELECT
    COALESCE((SELECT SUM(amount) FROM expenses WHERE group_id = m.group_id AND paid_by = m.id AND deleted_at IS NULL), 0) -
    COALESCE((SELECT SUM(s.amount) FROM expenses e CROSS JOIN shares s ON s.expense_id = e.id AND s.member_id = m.id
              WHERE e.group_id = m.group_id AND e.deleted_at IS NULL), 0)`;

// Everything on a group's screen. Every change adds an activity row, so the newest
// activity id doubles as the version of the whole group.
const groupReads = (env, g) => [
  env.DB.prepare(
    `SELECT m.id, m.name, m.is_admin AS isAdmin, m.active, m.user_id IS NOT NULL AS joined,
       CASE WHEN m.active = 1 THEN u.identifier END AS contact, -- lets members send each other bills
       CASE WHEN m.active = 1 THEN p.upi END AS upi
     FROM members m LEFT JOIN users u ON u.id = m.user_id LEFT JOIN upi_ids p ON p.user_id = m.user_id WHERE m.group_id = ? ORDER BY m.name COLLATE NOCASE`,
  ).bind(g),
  env.DB.prepare(
    `SELECT id, kind, description, amount, paid_by AS paidBy, created_by AS createdBy, date
     FROM expenses WHERE group_id = ? AND deleted_at IS NULL ORDER BY date DESC, created_at DESC`,
  ).bind(g),
  env.DB.prepare(
    `SELECT s.expense_id AS e, s.member_id AS m, s.amount AS a FROM expenses x CROSS JOIN shares s ON s.expense_id = x.id
     WHERE x.group_id = ? AND x.deleted_at IS NULL`,
  ).bind(g),
  env.DB.prepare(
    'SELECT id, actor, text, created_at AS at FROM activity WHERE group_id = ? ORDER BY id DESC LIMIT 100',
  ).bind(g),
];
function groupView(groupId, me, [members, expenses, shares, activity]) {
  const net = new Map(members.map((m) => [m.id, 0]));
  const byExpense = new Map(expenses.map((e) => [e.id, { ...e, shares: [] }]));
  for (const e of expenses) net.set(e.paidBy, net.get(e.paidBy) + e.amount);
  for (const s of shares) {
    net.set(s.m, net.get(s.m) - s.a);
    byExpense.get(s.e).shares.push({ memberId: s.m, amount: s.a });
  }
  return {
    id: groupId, name: me.group_name, me: me.id, isAdmin: !!me.is_admin, version: activity[0]?.id || 0,
    members: members.map((m) => ({ ...m, isAdmin: !!m.isAdmin, active: !!m.active, joined: !!m.joined, net: net.get(m.id) })),
    expenses: [...byExpense.values()],
    activity: activity.map(({ actor, text: words, at }) => ({ actor, text: words, at })),
  };
}
// Saves changes and reads the result back in the same trip.
async function writeAndView(env, groupId, me, writes) {
  const results = await env.DB.batch([...writes, ...groupReads(env, groupId)]);
  return groupView(groupId, me, results.slice(writes.length).map((r) => r.results));
}

async function newInvite(env, memberId) {
  const token = randomHex(32);
  await env.DB.prepare(
    `INSERT INTO invites (member_id, token_hash, expires_at) VALUES (?1, ?2, ?3)
     ON CONFLICT(member_id) DO UPDATE SET token_hash = ?2, expires_at = ?3`,
  ).bind(memberId, await sha256(token), Date.now() + INVITE_DAYS * DAY).run();
  return token;
}
async function findGroupInvite(env, token) {
  const row = await env.DB.prepare(
    `SELECT i.member_id, m.group_id, m.name, g.name AS group_name
     FROM invites i JOIN members m ON m.id = i.member_id JOIN groups g ON g.id = m.group_id
     WHERE i.token_hash = ? AND i.expires_at > ? AND m.user_id IS NULL AND m.active = 1`,
  ).bind(await sha256(secretToken(token)), Date.now()).first();
  return row;
}
// A link invites someone either into a group or to share a khata.
async function findInvite(env, token) {
  const invite = await findGroupInvite(env, token) || await env.DB.prepare(
    `SELECT i.contact_id, c.user_id AS owner_id, u.name AS owner FROM khata_invites i
     JOIN contacts c ON c.id = i.contact_id JOIN users u ON u.id = c.user_id
     WHERE i.token_hash = ? AND i.expires_at > ?`,
  ).bind(await sha256(secretToken(token)), Date.now()).first();
  return invite || fail(404, 'This invite link has expired or was already used. Ask for a new one.');
}
// Spends a khata invite. The insert only happens while the invite still exists.
const claimKhata = (env, contactId, userId) => [
  env.DB.prepare(
    `INSERT INTO khata_links (contact_id, peer_id) SELECT contact_id, ?2 FROM khata_invites
     WHERE contact_id = ?1 AND expires_at > ?3 ON CONFLICT(contact_id) DO NOTHING`,
  ).bind(contactId, userId, Date.now()),
  env.DB.prepare('DELETE FROM khata_invites WHERE contact_id = ?').bind(contactId),
];
// Spends the invite and links the person to the member entry in one transaction.
// The UPDATE only matches while the invite still exists, so a link works once.
const claimInvite = (env, invite, tokenHash, userId, name) => [
  env.DB.prepare(
    `UPDATE members SET user_id = ?1, name = ?2 WHERE id = ?3 AND user_id IS NULL
     AND EXISTS (SELECT 1 FROM invites WHERE member_id = ?3 AND token_hash = ?4)`,
  ).bind(userId, name, invite.member_id, tokenHash),
  env.DB.prepare('DELETE FROM invites WHERE member_id = ? AND token_hash = ?').bind(invite.member_id, tokenHash),
  log(env, invite.group_id, { name }, 'joined the group'),
];

function readExpense(members, body) {
  const kind = body.kind === 'settlement' ? 'settlement' : 'expense';
  const description = kind === 'settlement' ? 'Payment' : text(body.description, 'Description', 100);
  const { amount, paidBy, shares, date } = body;
  if (!Number.isSafeInteger(amount) || amount <= 0) fail(400, 'Enter an amount');
  if (amount > MAX_AMOUNT) fail(400, 'That amount is too large');
  if (!validDate(date)) fail(400, 'Enter a valid date');
  if (!Array.isArray(shares) || !shares.length || shares.length > 100) fail(400, 'Choose who is sharing this');

  // People who left can stay in old entries but cannot be added to new ones.
  if (body.isNew) for (const m of members) if (!m.active && (m.id === paidBy || shares.some((s) => s?.memberId === m.id))) fail(400, `${m.name} is no longer in this group`);
  const names = new Map(members.map((m) => [m.id, m.name]));
  if (!names.has(paidBy)) fail(400, 'Choose who paid');
  let sum = 0;
  const seen = new Set();
  for (const s of shares) {
    if (!s || !names.has(s.memberId) || seen.has(s.memberId)) fail(400, 'Choose who is sharing this');
    if (!Number.isSafeInteger(s.amount) || s.amount <= 0) fail(400, 'Each share must be more than zero');
    seen.add(s.memberId);
    sum += s.amount;
  }
  if (sum !== amount) fail(400, 'The shares do not add up to the total');
  if (kind === 'settlement' && (shares.length !== 1 || seen.has(paidBy))) fail(400, 'A payment needs two different people');
  return { kind, description, amount, paidBy, shares, date, names };
}
const describe = (e) => e.kind === 'settlement'
  ? `payment of ${rupees(e.amount)} from ${e.names.get(e.paidBy)} to ${e.names.get(e.shares[0].memberId)}`
  : `“${e.description}” (${rupees(e.amount)})`;
const insertShares = (env, id, shares) => shares.map((s) =>
  env.DB.prepare('INSERT INTO shares (expense_id, member_id, amount) VALUES (?, ?, ?)').bind(id, s.memberId, s.amount));

const findExpense = (env, id) => env.DB.prepare('SELECT * FROM expenses WHERE id = ?').bind(id);
function checkEditable(row, groupId, me) {
  if (!row || row.group_id !== groupId || row.deleted_at) fail(404, 'This entry no longer exists');
  if (row.created_by !== me.id && row.paid_by !== me.id && !me.is_admin) {
    fail(403, 'Only the person who added it, the payer or an admin can change this');
  }
  return row;
}

// ---------- routes that work without signing in ----------
const publicRoutes = {
  async 'POST /invite'({ env, req, body }) {
    await limit(env, `invite:${clientIp(req)}`, 60, 15 * MINUTE);
    const i = await findInvite(env, body.token);
    return i.contact_id ? { khata: true, from: i.owner } : { name: i.name, group: i.group_name };
  },

  // New accounts need an invite link; the very first one needs the setup code instead.
  async 'POST /register'({ env, req, body }) {
    await limit(env, `register:${clientIp(req)}`, 20, 60 * MINUTE);
    const name = text(body.name, 'Name', 40);
    const ident = identifier(body.identifier);
    const key = derivedKey(body.key);
    let invite = null, tokenHash = null;
    if (body.invite) {
      invite = await findInvite(env, body.invite);
      tokenHash = await sha256(body.invite);
    } else {
      if (!env.SETUP_CODE || typeof body.setupCode !== 'string' ||
          !sameString(await sha256(body.setupCode), await sha256(env.SETUP_CODE))) {
        fail(403, 'You need an invite link from a group member to create an account');
      }
      if (await env.DB.prepare('SELECT 1 FROM users LIMIT 1').first()) fail(403, 'Setup is already done. Ask for an invite link.');
    }
    if (await env.DB.prepare('SELECT 1 FROM users WHERE identifier = ?').bind(ident).first()) {
      fail(409, 'An account with this mobile number or email already exists. Log in instead.');
    }
    const id = crypto.randomUUID(), salt = randomHex(16), recovery = randomHex(12);
    const results = await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO users (id, name, identifier, key_salt, key_hash, recovery_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).bind(id, name, ident, salt, await hashKey(env, salt, key), await sha256(recovery), Date.now()),
      ...(!invite ? [] : invite.contact_id ? claimKhata(env, invite.contact_id, id) : claimInvite(env, invite, tokenHash, id, name)),
    ]);
    if (invite && !results[1].meta.changes) {
      await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(id).run();
      fail(409, 'This invite link was already used. Ask for a new one.');
    }
    return { data: { recovery, groupId: invite?.group_id, contactId: invite?.contact_id }, setCookie: await startSession(env, id) };
  },

  async 'POST /login'({ env, req, body }) {
    const ident = identifier(body.identifier), key = derivedKey(body.key);
    await limit(env, `login-ip:${clientIp(req)}`, 50, 15 * MINUTE);
    await limit(env, `login:${ident}`, 10, 15 * MINUTE);
    const user = await env.DB.prepare('SELECT id, key_salt, key_hash FROM users WHERE identifier = ?').bind(ident).first();
    const hash = await hashKey(env, user?.key_salt || 'none', key);
    if (!user || !sameString(hash, user.key_hash)) fail(401, 'Wrong mobile number, email or password');
    await env.DB.prepare('DELETE FROM rate_limits WHERE key = ?').bind(`login:${ident}`).run();
    return { data: {}, setCookie: await startSession(env, user.id) };
  },

  async 'POST /recover'({ env, req, body }) {
    const ident = identifier(body.identifier), key = derivedKey(body.key);
    await limit(env, `recover-ip:${clientIp(req)}`, 20, 60 * MINUTE);
    await limit(env, `recover:${ident}`, 10, 60 * MINUTE);
    const user = await env.DB.prepare('SELECT id, recovery_hash FROM users WHERE identifier = ?').bind(ident).first();
    const given = await sha256(recoveryCode(body.recovery));
    if (!user || !sameString(given, user.recovery_hash)) fail(401, 'Those details do not match');
    const recovery = await setPassword(env, user.id, key);
    return { data: { recovery }, setCookie: await startSession(env, user.id) };
  },

  async 'POST /logout'({ env, req }) {
    const token = readCookie(req);
    if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
    return { data: {}, setCookie: cookie('', 0) };
  },
};

// Changing the password signs out every device and replaces the recovery code.
async function setPassword(env, userId, key) {
  const salt = randomHex(16), recovery = randomHex(12);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET key_salt = ?, key_hash = ?, recovery_hash = ? WHERE id = ?')
      .bind(salt, await hashKey(env, salt, key), await sha256(recovery), userId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
  ]);
  return recovery;
}

// ---------- khata ----------
async function readContact(env, user, body, id = '') {
  const name = text(body.name, 'Name', 60);
  const phone = body.phone ? normalizeIdentifier(body.phone) : null;
  if (body.phone && phone?.[0] !== '+') fail(400, 'Enter a valid mobile number, or leave it empty');
  const same = phone && await env.DB.prepare('SELECT name FROM contacts WHERE user_id = ? AND phone = ? AND id <> ?').bind(user.id, phone, id).first();
  if (same) fail(409, `That number is already in your khata as ${same.name}`);
  return { name, phone };
}
// A khata belongs to whoever created it (the owner) and may be shared with the person it is
// about (the peer). Amounts are stored from the owner's side, so the peer sees them reversed.
async function khataAccess(env, user, id, entryId = '') {
  const [contact, entry] = await env.DB.batch([
    env.DB.prepare(
      `SELECT c.*, l.peer_id FROM contacts c LEFT JOIN khata_links l ON l.contact_id = c.id
       WHERE c.id = ?1 AND (c.user_id = ?2 OR l.peer_id = ?2)`,
    ).bind(id, user.id),
    env.DB.prepare(
      `SELECT k.contact_id, b.entry_id IS NOT NULL AS by_peer FROM khata k LEFT JOIN khata_by_peer b ON b.entry_id = k.id
       WHERE k.id = ?`,
    ).bind(entryId)]);
  const c = contact.results[0] || fail(404, 'This person is not in your khata');
  const mine = c.user_id === user.id, e = entry.results[0];
  return { ...c, mine, entry: e && { here: e.contact_id === id, byMe: !!e.by_peer === !mine } };
}
function ownKhata(c, shared) {
  if (!c.mine) fail(403, 'Only the person who started this khata can do this');
  if (!shared && c.peer_id) fail(409, 'This khata is already shared');
}
// People can change only what they added themselves.
function ownEntry(c) {
  if (!c.entry?.here) fail(404, 'This entry no longer exists');
  if (!c.entry.byMe) fail(403, 'Only the person who added this entry can change it');
}
// Applies changes, then reads the page as this person sees it, in the same trip.
async function contactView(env, user, id, writes = []) {
  const results = await env.DB.batch([...writes,
    env.DB.prepare(
      `SELECT c.id, c.user_id = ?2 AS mine, l.peer_id IS NOT NULL AS shared,
         CASE WHEN c.user_id = ?2 THEN c.name ELSE o.name END AS name,
         CASE WHEN c.user_id = ?2 THEN c.phone WHEN o.identifier LIKE '+%' THEN o.identifier END AS phone
       FROM contacts c JOIN users o ON o.id = c.user_id LEFT JOIN khata_links l ON l.contact_id = c.id
       WHERE c.id = ?1 AND (c.user_id = ?2 OR l.peer_id = ?2)`,
    ).bind(id, user.id),
    env.DB.prepare(
      `SELECT k.id, k.amount, k.note, k.date, b.entry_id IS NOT NULL AS by_peer
       FROM khata k LEFT JOIN khata_by_peer b ON b.entry_id = k.id WHERE k.contact_id = ? ORDER BY k.date DESC, k.created_at DESC`,
    ).bind(id)]);
  const contact = results.at(-2).results[0] || fail(404, 'This person is not in your khata');
  const mine = !!contact.mine;
  const entries = results.at(-1).results.map(({ by_peer: byPeer, amount, ...e }) => ({ ...e, amount: mine ? amount : -amount, byMe: !!byPeer === !mine }));
  return { ...contact, mine, shared: !!contact.shared, entries, net: entries.reduce((n, e) => n + e.amount, 0) };
}
async function acceptKhata(env, user, { contact_id: id, owner_id: ownerId }) {
  if (ownerId === user.id) fail(409, 'This is your own link. Send it to the other person.');
  const [already, own] = await env.DB.batch([
    env.DB.prepare(
      `SELECT 1 FROM khata_links l JOIN contacts c ON c.id = l.contact_id
       WHERE (c.user_id = ?1 AND l.peer_id = ?2) OR (c.user_id = ?2 AND l.peer_id = ?1)`,
    ).bind(ownerId, user.id),
    env.DB.prepare(
      `SELECT c.name FROM contacts c JOIN users o ON o.id = ?2 AND o.identifier = c.phone WHERE c.user_id = ?1`,
    ).bind(user.id, ownerId)]);
  if (already.results.length) fail(409, 'You two already share a khata');
  const results = await env.DB.batch(claimKhata(env, id, user.id));
  if (!results[0].meta.changes) fail(409, 'This invite was already used. Ask for a new one.');
  return { contactId: id, duplicate: own.results[0]?.name };
}

// ---------- routes that need a signed-in user ----------
const routes = {
  async 'GET /home'({ env, user }) {
    const [groups, contacts, requests] = await env.DB.batch([env.DB.prepare(
      `SELECT g.id, g.name, (${NET_SQL}) AS net,
         (SELECT COUNT(*) FROM members x WHERE x.group_id = g.id AND x.active = 1) AS members
       FROM members m JOIN groups g ON g.id = m.group_id
       WHERE m.user_id = ? AND m.active = 1
       ORDER BY COALESCE((SELECT MAX(created_at) FROM activity a WHERE a.group_id = g.id), g.created_at) DESC`,
    ).bind(user.id), env.DB.prepare(
      `SELECT c.id, CASE WHEN c.user_id = ?1 THEN c.name ELSE o.name END AS name, l.peer_id IS NOT NULL AS shared,
         COALESCE(SUM(k.amount), 0) * (CASE WHEN c.user_id = ?1 THEN 1 ELSE -1 END) AS net, MAX(k.date) AS last
       FROM contacts c JOIN users o ON o.id = c.user_id
       LEFT JOIN khata_links l ON l.contact_id = c.id LEFT JOIN khata k ON k.contact_id = c.id
       WHERE c.id IN (SELECT id FROM contacts WHERE user_id = ?1 UNION SELECT contact_id FROM khata_links WHERE peer_id = ?1)
       GROUP BY c.id ORDER BY MAX(COALESCE(k.created_at, c.created_at)) DESC`,
    ).bind(user.id), env.DB.prepare(
      `SELECT i.contact_id AS id, o.name FROM khata_invites i JOIN contacts c ON c.id = i.contact_id JOIN users o ON o.id = c.user_id
       WHERE i.for_user_id = ? AND i.expires_at > ?`,
    ).bind(user.id, Date.now())]);
    return { user: { name: user.name, identifier: user.identifier, upi: user.upi }, groups: groups.results, contacts: contacts.results.map((c) => ({ ...c, shared: !!c.shared })), requests: requests.results };
  },

  // Every entry this person can see, for searching across groups and khata on their device.
  async 'GET /entries'({ env, user }) {
    const [expenses, khata] = await env.DB.batch([env.DB.prepare(
      `SELECT e.id, e.group_id AS groupId, g.name AS groupName, e.kind, e.description, e.amount, e.date, e.created_at AS at,
         CASE WHEN p.id = m.id THEN 'You' ELSE p.name END AS payer,
         (SELECT GROUP_CONCAT(CASE WHEN x.id = m.id THEN 'You' ELSE x.name END, ', ')
          FROM shares s JOIN members x ON x.id = s.member_id WHERE s.expense_id = e.id) AS people
       FROM members m JOIN groups g ON g.id = m.group_id JOIN expenses e ON e.group_id = m.group_id JOIN members p ON p.id = e.paid_by
       WHERE m.user_id = ? AND m.active = 1 AND e.deleted_at IS NULL`,
    ).bind(user.id), env.DB.prepare(
      `SELECT k.id, k.contact_id AS contactId, CASE WHEN c.user_id = ?1 THEN c.name ELSE o.name END AS name,
         k.amount * (CASE WHEN c.user_id = ?1 THEN 1 ELSE -1 END) AS amount, k.note, k.date, k.created_at AS at
       FROM contacts c JOIN users o ON o.id = c.user_id JOIN khata k ON k.contact_id = c.id
       WHERE c.id IN (SELECT id FROM contacts WHERE user_id = ?1 UNION SELECT contact_id FROM khata_links WHERE peer_id = ?1)`,
    ).bind(user.id)]);
    return { expenses: expenses.results, khata: khata.results };
  },

  async 'POST /password'({ env, user, body }) {
    await limit(env, `password:${user.id}`, 10, 15 * MINUTE);
    const row = await env.DB.prepare('SELECT key_salt, key_hash FROM users WHERE id = ?').bind(user.id).first();
    if (!sameString(await hashKey(env, row.key_salt, derivedKey(body.oldKey)), row.key_hash)) fail(403, 'Your current password is wrong');
    const recovery = await setPassword(env, user.id, derivedKey(body.key));
    return { data: { recovery }, setCookie: await startSession(env, user.id) };
  },

  // Payments go wherever this points, so every change is shown in each group's activity.
  async 'POST /upi'({ env, user, body }) {
    const upi = body.upi === '' ? null : normalizeUpi(body.upi) || fail(400, 'Enter a valid UPI ID, such as name@okaxis');
    if (upi === user.upi) return { upi };
    await limit(env, `upi:${user.id}`, 10, 60 * MINUTE);
    await env.DB.batch([
      upi
        ? env.DB.prepare('INSERT INTO upi_ids (user_id, upi) VALUES (?1, ?2) ON CONFLICT(user_id) DO UPDATE SET upi = ?2').bind(user.id, upi)
        : env.DB.prepare('DELETE FROM upi_ids WHERE user_id = ?').bind(user.id),
      env.DB.prepare(
        'INSERT INTO activity (group_id, actor, text, created_at) SELECT group_id, name, ?, ? FROM members WHERE user_id = ? AND active = 1',
      ).bind(upi ? `set their UPI ID to ${upi}` : 'removed their UPI ID', Date.now(), user.id),
    ]);
    return { upi };
  },

  async 'POST /groups'({ env, user, body }) {
    const name = text(body.name, 'Group name', 50);
    const id = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO groups (id, name, created_at) VALUES (?, ?, ?)').bind(id, name, Date.now()),
      env.DB.prepare('INSERT INTO members (id, group_id, user_id, name, is_admin) VALUES (?, ?, ?, ?, 1)')
        .bind(crypto.randomUUID(), id, user.id, user.name),
      log(env, id, user, 'created the group'),
    ]);
    return { id };
  },

  async 'POST /join'({ env, user, body }) {
    const invite = await findInvite(env, body.token);
    if (invite.contact_id) return acceptKhata(env, user, invite);
    const existing = await env.DB.prepare('SELECT active FROM members WHERE group_id = ? AND user_id = ?')
      .bind(invite.group_id, user.id).first();
    if (existing?.active) fail(409, 'You are already in this group');
    if (existing) fail(409, 'You were in this group before. Ask an admin to add you back from the Members tab.');
    const results = await env.DB.batch(claimInvite(env, invite, await sha256(body.token), user.id, user.name));
    if (!results[0].meta.changes) fail(409, 'This invite link was already used. Ask for a new one.');
    return { id: invite.group_id };
  },

  // With ?since=<version> this answers "same" cheaply when nothing has changed.
  async 'GET /groups/:g'({ env, me, p, data, since }) {
    if (since === null) return groupView(p.g, me, data);
    if (data[0][0].version === since) return { same: true };
    return writeAndView(env, p.g, me, []);
  },

  async 'POST /groups/:g/members'({ env, me, p, body }) {
    const name = text(body.name, 'Name', 40);
    const { results } = await env.DB.prepare('SELECT name FROM members WHERE group_id = ? AND active = 1').bind(p.g).all();
    if (results.length >= 50) fail(400, 'A group can have up to 50 people');
    if (results.some((m) => m.name.toLowerCase() === name.toLowerCase())) fail(409, `${name} is already in this group`);
    const id = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO members (id, group_id, name) VALUES (?, ?, ?)').bind(id, p.g, name),
      log(env, p.g, me, `added ${name}`),
    ]);
    return { id, token: await newInvite(env, id) };
  },

  async 'POST /groups/:g/members/:m/invite'({ env, me, p }) {
    const m = await env.DB.prepare('SELECT id FROM members WHERE id = ? AND group_id = ? AND user_id IS NULL AND active = 1')
      .bind(p.m, p.g).first();
    if (!m) fail(404, 'This person has already joined');
    return { token: await newInvite(env, m.id) };
  },

  // Removing keeps the person's past entries; they simply lose access.
  async 'POST /groups/:g/members/:m/active'({ env, me, p, body }) {
    if (p.m !== me.id || body.active) requireAdmin(me);
    const m = await env.DB.prepare(`SELECT m.id, m.name, m.is_admin, (${NET_SQL}) AS net FROM members m WHERE m.id = ? AND m.group_id = ?`)
      .bind(p.m, p.g).first();
    if (!m) fail(404, 'Member not found');
    if (!body.active) {
      if (m.net !== 0) fail(409, `${m.name} still has a balance of ${rupees(Math.abs(m.net))}. Settle up first.`);
      if (m.is_admin) {
        const other = await env.DB.prepare('SELECT 1 FROM members WHERE group_id = ? AND id <> ? AND is_admin = 1 AND active = 1 LIMIT 1').bind(p.g, m.id).first();
        const anyone = await env.DB.prepare('SELECT 1 FROM members WHERE group_id = ? AND id <> ? AND active = 1 LIMIT 1').bind(p.g, m.id).first();
        if (!other && anyone) fail(409, 'Make someone else an admin first');
      }
    }
    await env.DB.batch([
      env.DB.prepare('UPDATE members SET active = ? WHERE id = ?').bind(body.active ? 1 : 0, m.id),
      env.DB.prepare('DELETE FROM invites WHERE member_id = ?').bind(m.id),
      log(env, p.g, me, body.active ? `added ${m.name} back` : m.id === me.id ? 'left the group' : `removed ${m.name}`),
    ]);
    return {};
  },

  async 'POST /groups/:g/members/:m/admin'({ env, me, p }) {
    requireAdmin(me);
    const m = await env.DB.prepare('SELECT id, name FROM members WHERE id = ? AND group_id = ? AND user_id IS NOT NULL AND active = 1').bind(p.m, p.g).first();
    if (!m) fail(404, 'They need to join first');
    await env.DB.batch([
      env.DB.prepare('UPDATE members SET is_admin = 1 WHERE id = ?').bind(m.id),
      log(env, p.g, me, `made ${m.name} an admin`),
    ]);
    return {};
  },

  // The app chooses the id, so retrying after a dropped connection cannot add it twice.
  async 'PUT /groups/:g/expenses/:e'({ env, me, p, body, data: [members, [existing]] }) {
    if (!UUID.test(p.e)) fail(400, 'Invalid entry');
    const e = readExpense(members, body);
    let writes = [];
    if (existing) {
      checkEditable(existing, p.g, me);
      // A new entry that is already here is a retry of our own request: nothing to write.
      if (!body.isNew) writes = [
        env.DB.prepare('UPDATE expenses SET kind = ?, description = ?, amount = ?, paid_by = ?, date = ? WHERE id = ?')
          .bind(e.kind, e.description, e.amount, e.paidBy, e.date, p.e),
        env.DB.prepare('DELETE FROM shares WHERE expense_id = ?').bind(p.e),
        ...insertShares(env, p.e, e.shares),
        log(env, p.g, me, `edited ${describe(e)}`),
      ];
    } else {
      if (!body.isNew) fail(404, 'This entry no longer exists');
      writes = [
        env.DB.prepare(
          `INSERT INTO expenses (id, group_id, kind, description, amount, paid_by, created_by, date, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(p.e, p.g, e.kind, e.description, e.amount, e.paidBy, me.id, e.date, Date.now()),
        ...insertShares(env, p.e, e.shares),
        log(env, p.g, me, `added ${describe(e)}`),
      ];
    }
    return { group: await writeAndView(env, p.g, me, writes) };
  },

  // ----- khata: a private record. Every statement is tied to the owner's user id. -----
  async 'POST /contacts'({ env, user, body }) {
    const c = await readContact(env, user, body);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM contacts WHERE user_id = ?').bind(user.id).first();
    if (count.n >= 500) fail(400, 'Your khata can have up to 500 people');
    const id = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO contacts (id, user_id, name, phone, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id, user.id, c.name, c.phone, Date.now()).run();
    return { id };
  },
  async 'GET /contacts/:c'({ env, user, p }) { return contactView(env, user, p.c); },
  async 'PUT /contacts/:c'({ env, user, p, body }) {
    const before = await khataAccess(env, user, p.c);
    ownKhata(before, true);
    const c = await readContact(env, user, body, p.c);
    return contactView(env, user, p.c, [
      env.DB.prepare('UPDATE contacts SET name = ?, phone = ? WHERE id = ? AND user_id = ?').bind(c.name, c.phone, p.c, user.id),
      // A corrected number must not leave the wrong person able to accept.
      ...(c.phone === before.phone ? [] : [env.DB.prepare('DELETE FROM khata_invites WHERE contact_id = ?').bind(p.c)])]);
  },
  async 'DELETE /contacts/:c'({ env, user, p }) {
    const c = await khataAccess(env, user, p.c);
    if (c.peer_id) fail(409, 'Stop sharing this khata first');
    await env.DB.prepare('DELETE FROM contacts WHERE id = ? AND user_id = ?').bind(p.c, user.id).run();
    return {};
  },
  async 'PUT /contacts/:c/entries/:e'({ env, user, p, body }) {
    if (!/^[0-9a-f-]{32,36}$/.test(p.e)) fail(400, 'Invalid entry');
    const { amount, date } = body;
    if (!Number.isSafeInteger(amount) || amount <= 0) fail(400, 'Enter an amount');
    if (amount > MAX_AMOUNT) fail(400, 'That amount is too large');
    if (!validDate(date)) fail(400, 'Enter a valid date');
    const note = body.note ? text(body.note, 'Note', 100) : '';
    const c = await khataAccess(env, user, p.c, p.e);
    const signed = !!body.gave === c.mine ? amount : -amount; // positive: the peer owes the owner
    if (c.entry || !body.isNew) ownEntry(c);
    if (c.entry && body.isNew) return contactView(env, user, p.c); // a retry, already saved
    return contactView(env, user, p.c, body.isNew ? [
      env.DB.prepare('INSERT INTO khata (id, contact_id, amount, note, date, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(p.e, p.c, signed, note, date, Date.now()),
      ...(c.mine ? [] : [env.DB.prepare('INSERT INTO khata_by_peer (entry_id) VALUES (?)').bind(p.e)]),
    ] : [env.DB.prepare('UPDATE khata SET amount = ?, note = ?, date = ? WHERE id = ?').bind(signed, note, date, p.e)]);
  },
  async 'DELETE /contacts/:c/entries/:e'({ env, user, p }) {
    ownEntry(await khataAccess(env, user, p.c, p.e));
    return contactView(env, user, p.c, [env.DB.prepare('DELETE FROM khata WHERE id = ?').bind(p.e)]);
  },

  // Sharing. A matching number is only a hint, because numbers are not verified: the owner sees
  // the account's name before sending a request, and the other person has to accept it.
  async 'POST /contacts/:c/match'({ env, user, p }) {
    await limit(env, `match:${user.id}`, 30, 60 * MINUTE);
    const c = await khataAccess(env, user, p.c);
    ownKhata(c);
    const found = c.phone && await env.DB.prepare('SELECT name FROM users WHERE identifier = ? AND id <> ?').bind(c.phone, user.id).first();
    return { name: found?.name || null };
  },
  async 'POST /contacts/:c/request'({ env, user, p }) {
    const c = await khataAccess(env, user, p.c);
    ownKhata(c);
    const found = c.phone && await env.DB.prepare('SELECT id FROM users WHERE identifier = ? AND id <> ?').bind(c.phone, user.id).first();
    if (!found) fail(404, 'Nobody on Hisaab uses this number yet. Send the invite link instead.');
    await env.DB.prepare(
      `INSERT INTO khata_invites (contact_id, token_hash, for_user_id, expires_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(contact_id) DO UPDATE SET for_user_id = ?3, expires_at = ?4`,
    ).bind(p.c, await sha256(randomHex(32)), found.id, Date.now() + INVITE_DAYS * DAY).run();
    return {};
  },
  async 'POST /contacts/:c/invite'({ env, user, p }) {
    ownKhata(await khataAccess(env, user, p.c));
    const token = randomHex(32);
    await env.DB.prepare(
      `INSERT INTO khata_invites (contact_id, token_hash, expires_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(contact_id) DO UPDATE SET token_hash = ?2, expires_at = ?3`,
    ).bind(p.c, await sha256(token), Date.now() + INVITE_DAYS * DAY).run();
    return { token };
  },
  async 'POST /requests/:c'({ env, user, p, body }) {
    const invite = await env.DB.prepare(
      `SELECT i.contact_id, c.user_id AS owner_id FROM khata_invites i JOIN contacts c ON c.id = i.contact_id
       WHERE i.contact_id = ? AND i.for_user_id = ? AND i.expires_at > ?`,
    ).bind(p.c, user.id, Date.now()).first();
    if (!invite) fail(404, 'This request is no longer open');
    if (body.accept) return acceptKhata(env, user, invite);
    await env.DB.prepare('DELETE FROM khata_invites WHERE contact_id = ?').bind(p.c).run();
    return {};
  },
  // Ends sharing. The owner keeps the khata and the other person gets a copy, so nobody loses records.
  async 'POST /contacts/:c/unshare'({ env, user, p }) {
    const c = await khataAccess(env, user, p.c);
    if (!c.peer_id) fail(409, 'This khata is not shared');
    const copy = crypto.randomUUID();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO contacts (id, user_id, name, phone, created_at)
         SELECT ?, ?, name, CASE WHEN identifier LIKE '+%' THEN identifier END, ? FROM users WHERE id = ?`,
      ).bind(copy, c.peer_id, Date.now(), c.user_id),
      env.DB.prepare(
        `INSERT INTO khata (id, contact_id, amount, note, date, created_at)
         SELECT lower(hex(randomblob(16))), ?, -amount, note, date, created_at FROM khata WHERE contact_id = ?`,
      ).bind(copy, p.c),
      env.DB.prepare('DELETE FROM khata_by_peer WHERE entry_id IN (SELECT id FROM khata WHERE contact_id = ?)').bind(p.c),
      env.DB.prepare('DELETE FROM khata_links WHERE contact_id = ?').bind(p.c),
    ]);
    return { id: c.mine ? p.c : copy };
  },

  async 'DELETE /groups/:g/expenses/:e'({ env, me, p, data: [[row]] }) {
    checkEditable(row, p.g, me);
    return { group: await writeAndView(env, p.g, me, [
      env.DB.prepare('UPDATE expenses SET deleted_at = ? WHERE id = ?').bind(Date.now(), p.e),
      log(env, p.g, me, `deleted “${row.description}” (${rupees(row.amount)})`),
    ]) };
  },
};

// What a route needs to read, fetched together with the permission checks.
const routeReads = {
  'GET /groups/:g': (env, p, since) => (since === null ? groupReads(env, p.g)
    : [env.DB.prepare('SELECT COALESCE(MAX(id), 0) AS version FROM activity WHERE group_id = ?').bind(p.g)]),
  'PUT /groups/:g/expenses/:e': (env, p) => [
    env.DB.prepare('SELECT id, name, active FROM members WHERE group_id = ?').bind(p.g), findExpense(env, p.e)],
  'DELETE /groups/:g/expenses/:e': (env, p) => [findExpense(env, p.e)],
};

function matchRoute(method, path) {
  const parts = path.split('/');
  for (const [pattern, handler] of Object.entries(routes)) {
    const [m, route] = pattern.split(' ');
    const want = route.split('/');
    if (m !== method || want.length !== parts.length) continue;
    const p = {};
    if (want.every((w, i) => (w[0] === ':' ? (p[w.slice(1)] = parts[i]) : w === parts[i]))) return { handler, p, reads: routeReads[pattern] };
  }
  return null;
}

function json(status, data, setCookie) {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  if (setCookie) headers['Set-Cookie'] = setCookie;
  return new Response(JSON.stringify(data), { status, headers });
}

async function handle(req, env) {
  const url = new URL(req.url);
  if (!env.PEPPER) fail(500, 'The server is not set up yet: the PEPPER secret is missing');
  const path = url.pathname.slice('/api'.length);
  let body = {};
  if (req.method !== 'GET') {
    // Together with the SameSite cookie this blocks requests forged by other sites.
    if (req.headers.get('Origin') !== url.origin) fail(403, 'Request blocked');
    if (!(req.headers.get('Content-Type') || '').startsWith('application/json')) fail(415, 'Expected JSON');
    const raw = await req.text();
    if (raw.length > 20_000) fail(413, 'Request is too large');
    try { body = JSON.parse(raw || '{}'); } catch { fail(400, 'Invalid JSON'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Invalid JSON');
  }
  const open = Object.hasOwn(publicRoutes, `${req.method} ${path}`) && publicRoutes[`${req.method} ${path}`];
  let result;
  if (open) {
    result = await open({ env, req, body });
  } else {
    const match = matchRoute(req.method, path);
    const since = /^\d+$/.test(url.searchParams.get('since') || '') ? Number(url.searchParams.get('since')) : null;
    const { user, me, data } = await authorize(env, req, match?.p.g, match?.reads?.(env, match.p, since));
    if (!match) fail(404, 'Not found');
    result = await match.handler({ env, req, body, user, me, data, since, p: match.p });
  }
  return result.setCookie ? json(200, result.data, result.setCookie) : json(200, result);
}

// The first request after upgrading an older database creates the new tables and tries again.
// Nothing was saved by the failed attempt: every batch is all or nothing.
async function handleAndUpgrade(req, env) {
  const again = req.clone();
  try {
    return await handle(req, env);
  } catch (e) {
    if (!/no such table: (upi_ids|contacts|khata|khata_links|khata_invites|khata_by_peer)\b/.test(e.message)) throw e;
    await env.DB.batch(UPGRADES.map((sql) => env.DB.prepare(sql)));
    return handle(again, env);
  }
}

export default {
  async fetch(req, env) {
    if (!new URL(req.url).pathname.startsWith('/api/')) return env.ASSETS.fetch(req);
    try {
      return await handleAndUpgrade(req, env);
    } catch (e) {
      if (e instanceof HttpError) return json(e.status, { error: e.message });
      console.error(e);
      return json(500, { error: 'Something went wrong. Please try again.' });
    }
  },
};

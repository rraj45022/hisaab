// Starts a throwaway copy of the server with an empty database and checks the
// rules that keep people's data apart. Run with: npm run test:api
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';

const PORT = 8799, ORIGIN = `http://localhost:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), 'hisaab-'));
const wrangler = join('node_modules', 'wrangler', 'bin', 'wrangler.js');
const vars = ['--var', 'PEPPER:test-pepper', '--var', 'SETUP_CODE:first-user'];
execFileSync('node', [wrangler, 'd1', 'migrations', 'apply', 'hisaab-db', '--local', '--persist-to', dir], { stdio: 'ignore' });
const server = spawn('node', [wrangler, 'dev', '--port', PORT, '--persist-to', dir, '--show-interactive-dev-session=false', ...vars], { stdio: 'ignore' });

const key = (s) => createHash('sha256').update(s).digest('hex');
let checks = 0;
class Person {
  async call(method, path, body, headers = {}) {
    const r = await fetch(`${ORIGIN}/api${path}`, {
      method,
      headers: { ...(method !== 'GET' && { 'Content-Type': 'application/json', Origin: ORIGIN }), Cookie: this.cookie || '', ...headers },
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
    const set = r.headers.get('set-cookie');
    if (set) { this.setCookie = set; this.cookie = set.split(';')[0]; }
    return { status: r.status, ...(await r.json()) };
  }
  async ok(...a) { const r = await this.call(...a); assert.equal(r.status, 200, `${a[0]} ${a[1]}: ${r.error}`); checks++; return r; }
  async no(status, ...a) { const r = await this.call(...a); assert.equal(r.status, status, `${a[0]} ${a[1]}: ${r.status} ${r.error}`); checks++; return r; }
}
const expense = (paidBy, shares, extra = {}) => ({
  isNew: true, kind: 'expense', description: 'Zomato', date: '2026-01-02', paidBy,
  amount: shares.reduce((n, s) => n + s[1], 0), shares: shares.map(([memberId, amount]) => ({ memberId, amount })), ...extra,
});

try {
  for (let i = 0; ; i++) {
    try { await fetch(`${ORIGIN}/api/home`); break; } catch (e) { if (i > 100) throw e; await new Promise((r) => setTimeout(r, 200)); }
  }
  const [a, b, c, anon] = [new Person(), new Person(), new Person(), new Person()];
  const account = (name, identifier, extra) => ({ name, identifier, key: key(name), ...extra });

  // Accounts
  await anon.no(401, 'GET', '/home');
  await anon.no(403, 'POST', '/register', account('Eve', 'eve@x.com'));
  await anon.no(403, 'POST', '/register', account('Eve', 'eve@x.com', { setupCode: 'wrong' }));
  const first = await a.ok('POST', '/register', account('Asha', '98765 43210', { setupCode: 'first-user' }));
  assert.match(a.setCookie, /HttpOnly; Secure; SameSite=Strict/);
  await anon.no(403, 'POST', '/register', account('Eve', 'eve@x.com', { setupCode: 'first-user' }));
  await anon.no(401, 'POST', '/login', { identifier: '9876543210', key: key('wrong') });
  await anon.no(403, 'POST', '/login', { identifier: '9876543210', key: key('Asha') }, { Origin: 'https://evil.example' });

  // Invites
  const g = (await a.ok('POST', '/groups', { name: 'Flat' })).id;
  const bm = await a.ok('POST', `/groups/${g}/members`, { name: 'Bala' });
  await a.no(409, 'POST', `/groups/${g}/members`, { name: 'bala' });
  const reissued = (await a.ok('POST', `/groups/${g}/members/${bm.id}/invite`)).token;
  await anon.no(404, 'POST', '/invite', { token: bm.token });
  await b.ok('POST', '/register', account('Bala', 'Bala@X.com', { invite: reissued }));
  await anon.no(404, 'POST', '/register', account('Eve', 'eve@x.com', { invite: reissued }));
  const g2 = (await b.ok('POST', '/groups', { name: 'Other' })).id;
  const cm = await b.ok('POST', `/groups/${g2}/members`, { name: 'Chitra' });
  await b.no(409, 'POST', '/join', { token: cm.token });
  await anon.no(409, 'POST', '/register', account('Dup', 'bala@x.com', { invite: cm.token }));
  await c.ok('POST', '/register', account('Chitra', 'c@x.com', { invite: cm.token }));

  // Expenses and balances
  const am = (await a.ok('GET', `/groups/${g}`)).me;
  const id = randomUUID(), path = `/groups/${g}/expenses/${id}`;
  const e = expense(am, [[am, 17900], [bm.id, 17900]]);
  assert.equal((await a.ok('PUT', path, e)).group.expenses[0].id, id);
  await a.ok('PUT', path, e); // a retry must not add it twice
  let view = await b.ok('GET', `/groups/${g}`);
  assert.equal(view.expenses.length, 1);
  assert.deepEqual(Object.fromEntries(view.members.map((m) => [m.name, m.net])), { Asha: 17900, Bala: -17900 });
  assert.deepEqual(Object.fromEntries(view.members.map((m) => [m.name, m.contact])), { Asha: '+919876543210', Bala: 'bala@x.com' });
  // UPI IDs: only your own, visible to your groups, and every change is on record
  await anon.no(401, 'POST', '/upi', { upi: 'eve@ybl' });
  await b.no(400, 'POST', '/upi', { upi: 'not a upi' });
  await b.no(400, 'POST', '/upi', { upi: 'a@b.com&am=1' });
  await b.ok('POST', '/upi', { upi: ' Bala@OkAxis ' });
  const seen = await a.ok('GET', `/groups/${g}?since=${view.version}`);
  assert.deepEqual(Object.fromEntries(seen.members.map((m) => [m.name, m.upi])), { Asha: null, Bala: 'bala@okaxis' });
  assert.match(seen.activity[0].text, /set their UPI ID to bala@okaxis/);
  await b.ok('POST', '/upi', { upi: '' });
  view = await b.ok('GET', `/groups/${g}`);
  assert.ok(view.members.every((m) => m.upi === null));
  // Background checks: cheap when nothing changed, complete when something did, closed to outsiders
  assert.deepEqual(await b.ok('GET', `/groups/${g}?since=${view.version}`), { status: 200, same: true });
  assert.equal((await b.ok('GET', `/groups/${g}?since=${view.version - 1}`)).expenses.length, 1);
  await c.no(404, 'GET', `/groups/${g}?since=${view.version}`);
  await anon.no(401, 'GET', `/groups/${g}?since=${view.version}`);
  await a.no(400, 'PUT', `/groups/${g}/expenses/${randomUUID()}`, { ...e, amount: 1 });
  await a.no(400, 'PUT', `/groups/${g}/expenses/${randomUUID()}`, expense(am, [[cm.id, 100]]));
  await a.no(400, 'PUT', `/groups/${g}/expenses/${randomUUID()}`, expense(am, [[am, 200], [bm.id, -100]]));
  await a.no(400, 'PUT', `/groups/${g}/expenses/${randomUUID()}`, expense(am, [[am, 0.5], [bm.id, 0.5]]));

  // Search lists only what each person can see
  await anon.no(401, 'GET', '/entries');
  const found = (await b.ok('GET', '/entries')).expenses;
  assert.deepEqual(found.map((x) => [x.id, x.groupName, x.payer, x.people.split(', ').sort().join()]), [[id, 'Flat', 'Asha', 'Asha,You']]);
  assert.deepEqual((await c.ok('GET', '/entries')).expenses, []);

  // Someone outside the group sees and changes nothing
  await c.no(404, 'GET', `/groups/${g}`);
  await c.no(404, 'PUT', path, { ...e, isNew: false });
  await c.no(404, 'DELETE', path);
  await c.no(404, 'POST', `/groups/${g}/members`, { name: 'Me' });
  await c.no(404, 'DELETE', `/groups/${g2}/expenses/${id}`);
  await c.no(404, 'PUT', `/groups/${g2}/expenses/${id}`, expense(cm.id, [[cm.id, 100]], { isNew: false }));
  assert.deepEqual((await c.ok('GET', '/home')).groups.map((x) => x.name), ['Other']);

  // Members cannot change what is not theirs, or act as admin
  await b.no(403, 'DELETE', path);
  await b.no(403, 'POST', `/groups/${g}/members/${bm.id}/admin`);
  await b.no(403, 'POST', `/groups/${g}/members/${am}/active`, { active: false });
  await b.no(409, 'POST', `/groups/${g}/members/${bm.id}/active`, { active: false }); // still owes money
  await b.ok('PUT', `/groups/${g}/expenses/${randomUUID()}`, expense(bm.id, [[am, 17900]], { kind: 'settlement' }));
  view = await a.ok('GET', `/groups/${g}`);
  assert.ok(view.members.every((m) => m.net === 0));
  await a.no(409, 'POST', `/groups/${g}/members/${am}/active`, { active: false }); // last admin
  await a.ok('POST', `/groups/${g}/members/${bm.id}/active`, { active: false });
  await b.no(404, 'GET', `/groups/${g}`);
  assert.deepEqual((await b.ok('GET', '/entries')).expenses, []); // nor by searching, after leaving
  assert.equal((await a.ok('GET', `/groups/${g}`)).members.find((m) => m.name === 'Bala').contact, null);
  await a.no(400, 'PUT', `/groups/${g}/expenses/${randomUUID()}`, expense(am, [[bm.id, 100]]));
  assert.equal((await a.ok('DELETE', path)).group.expenses.length, 1);
  await a.no(404, 'DELETE', path);
  assert.ok(!(await a.ok('GET', '/entries')).expenses.some((x) => x.id === id));
  assert.equal((await a.ok('GET', `/groups/${g}`)).expenses.length, 1);

  // Khata is private to its owner
  const k = (await a.ok('POST', '/contacts', { name: 'Ramesh', phone: '98765 00000' })).id;
  await a.no(409, 'POST', '/contacts', { name: 'Ramesh again', phone: '+919876500000' });
  await a.no(400, 'POST', '/contacts', { name: 'X', phone: '123' });
  const ke = randomUUID(), kp = `/contacts/${k}/entries/${ke}`, gave = { isNew: true, gave: true, amount: 50000, note: 'Loan', date: '2026-01-02' };
  await a.ok('PUT', kp, gave);
  assert.equal((await a.ok('PUT', kp, gave)).net, 50000); // a retry must not add it twice
  assert.equal((await a.ok('PUT', `/contacts/${k}/entries/${randomUUID()}`, { ...gave, gave: false, amount: 20000, note: '' })).net, 30000);
  await a.no(400, 'PUT', `/contacts/${k}/entries/${randomUUID()}`, { ...gave, amount: -5 });
  await c.no(404, 'GET', `/contacts/${k}`);
  await c.no(404, 'PUT', `/contacts/${k}`, { name: 'Hacked' });
  await c.no(404, 'DELETE', `/contacts/${k}`);
  await c.no(404, 'PUT', kp, { ...gave, isNew: false, amount: 1 });
  await c.no(404, 'PUT', `/contacts/${k}/entries/${randomUUID()}`, gave);
  await c.no(404, 'DELETE', kp);
  const ck = (await c.ok('POST', '/contacts', { name: 'Ramesh' })).id;
  for (const isNew of [true, false]) await c.no(404, 'PUT', `/contacts/${ck}/entries/${ke}`, { ...gave, isNew, amount: 1 });
  await c.no(404, 'DELETE', `/contacts/${ck}/entries/${ke}`);
  assert.equal((await c.ok('GET', `/contacts/${ck}`)).entries.length, 0);
  assert.equal((await a.ok('GET', `/contacts/${k}`)).name, 'Ramesh');
  assert.deepEqual((await a.ok('GET', '/home')).contacts.map((x) => [x.name, x.net]), [['Ramesh', 30000]]);
  assert.equal((await a.ok('DELETE', kp)).net, -20000);
  await a.ok('DELETE', `/contacts/${k}`);
  await a.no(404, 'GET', `/contacts/${k}`);

  // Sharing a khata, by request to a matching number and by link
  const sk = (await c.ok('POST', '/contacts', { name: 'Asha secret nickname', phone: '9876543210' })).id, e1 = randomUUID(), e2 = randomUUID();
  await c.ok('PUT', `/contacts/${sk}/entries/${e1}`, { ...gave, amount: 1000 });
  assert.equal((await c.ok('POST', `/contacts/${sk}/match`)).name, 'Asha');
  await a.no(404, 'POST', `/contacts/${sk}/match`);
  await a.no(404, 'POST', `/requests/${sk}`, { accept: true });
  await c.ok('POST', `/contacts/${sk}/request`);
  await c.ok('PUT', `/contacts/${sk}`, { name: 'Asha secret nickname', phone: '9000000001' });
  await a.no(404, 'POST', `/requests/${sk}`, { accept: true }); // correcting the number cancels the request
  await c.ok('PUT', `/contacts/${sk}`, { name: 'Asha secret nickname', phone: '9876543210' });
  await c.ok('POST', `/contacts/${sk}/request`);
  await a.no(404, 'GET', `/contacts/${sk}`); // a request alone shows nothing
  await b.no(404, 'POST', `/requests/${sk}`, { accept: true });
  assert.deepEqual((await a.ok('GET', '/home')).requests.map((r) => r.name), ['Chitra']);
  await a.ok('POST', `/requests/${sk}`, { accept: true });
  let side = await a.ok('GET', `/contacts/${sk}`);
  assert.deepEqual([side.name, side.net, side.mine, side.entries[0].byMe], ['Chitra', -1000, false, false]);
  assert.ok(!JSON.stringify(side).includes('nickname'));
  await a.no(403, 'PUT', `/contacts/${sk}/entries/${e1}`, { ...gave, isNew: false, amount: 1 });
  await a.no(403, 'DELETE', `/contacts/${sk}/entries/${e1}`);
  await a.no(403, 'PUT', `/contacts/${sk}`, { name: 'X' });
  await a.no(409, 'DELETE', `/contacts/${sk}`);
  await a.ok('PUT', `/contacts/${sk}/entries/${e2}`, { ...gave, amount: 400 });
  assert.equal((await a.ok('PUT', `/contacts/${sk}/entries/${e2}`, { ...gave, amount: 400 })).net, -600);
  side = await c.ok('GET', `/contacts/${sk}`);
  assert.deepEqual([side.net, side.entries.find((x) => x.id === e2).byMe], [600, false]);
  const khataOf = async (who) => (await who.ok('GET', '/entries')).khata.filter((x) => x.contactId === sk).map((x) => [x.name, x.amount]).sort((x, y) => x[1] - y[1]);
  assert.deepEqual(await khataOf(a), [['Chitra', -1000], ['Chitra', 400]]);
  assert.deepEqual(await khataOf(c), [['Asha secret nickname', -400], ['Asha secret nickname', 1000]]);
  assert.deepEqual((await b.ok('GET', '/entries')).khata, []);
  await c.no(403, 'DELETE', `/contacts/${sk}/entries/${e2}`);
  await b.no(404, 'GET', `/contacts/${sk}`);
  await b.no(404, 'POST', `/contacts/${sk}/unshare`);
  assert.deepEqual((await a.ok('GET', '/home')).contacts.filter((x) => x.shared).map((x) => x.net), [-600]);
  const again = (await a.ok('POST', '/contacts', { name: 'C' })).id;
  await c.no(409, 'POST', '/join', { token: (await a.ok('POST', `/contacts/${again}/invite`)).token }); // one shared khata per pair
  const copy = (await a.ok('POST', `/contacts/${sk}/unshare`)).id;
  await a.no(404, 'GET', `/contacts/${sk}`);
  side = await a.ok('GET', `/contacts/${copy}`);
  assert.deepEqual([side.net, side.shared, side.entries.length], [-600, false, 2]);
  assert.equal((await a.ok('DELETE', `/contacts/${copy}/entries/${side.entries[0].id}`)).entries.length, 1);
  side = await c.ok('GET', `/contacts/${sk}`);
  assert.deepEqual([side.net, side.shared, side.entries.every((x) => x.byMe)], [600, false, true]);
  const kt = (await c.ok('POST', `/contacts/${sk}/invite`)).token, d = new Person();
  await c.no(409, 'POST', '/join', { token: kt });
  assert.deepEqual(await anon.ok('POST', '/invite', { token: kt }), { status: 200, khata: true, from: 'Chitra' });
  assert.equal((await d.ok('POST', '/register', account('Dev', 'dev@x.com', { invite: kt }))).contactId, sk);
  assert.equal((await d.ok('GET', `/contacts/${sk}`)).net, -600);
  await b.no(404, 'POST', '/join', { token: kt });

  // Passwords and sessions
  const oldCookie = a.cookie;
  await anon.no(401, 'POST', '/recover', { identifier: '9876543210', recovery: 'nope', key: key('new') });
  await anon.ok('POST', '/recover', { identifier: '9876543210', recovery: first.recovery.toUpperCase().replace(/.{4}/g, '$&-'), key: key('new') });
  await a.no(401, 'GET', '/home'); // reset signs out other devices
  await new Person().no(401, 'POST', '/recover', { identifier: '9876543210', recovery: first.recovery, key: key('x') });
  a.cookie = undefined;
  await a.ok('POST', '/login', { identifier: '+919876543210', key: key('new') });
  await a.no(403, 'POST', '/password', { oldKey: key('bad'), key: key('n2') });
  await a.ok('POST', '/password', { oldKey: key('new'), key: key('n2') });
  const live = a.cookie;
  await a.ok('POST', '/logout');
  a.cookie = live;
  await a.no(401, 'GET', '/home');
  assert.notEqual(oldCookie, live);
  for (let i = 0; i < 10; i++) await anon.no(401, 'POST', '/login', { identifier: 'c@x.com', key: key(`g${i}`) });
  await anon.no(429, 'POST', '/login', { identifier: 'c@x.com', key: key('Chitra') });

  // Security headers on the pages
  const page = await fetch(ORIGIN);
  assert.match(page.headers.get('content-security-policy') || '', /default-src 'none'/);
  console.log(`All ${checks} API checks passed`);
} finally {
  server.kill();
  await new Promise((r) => server.on('exit', r));
  rmSync(dir, { recursive: true, force: true });
}

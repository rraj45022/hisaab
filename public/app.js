import { normalizeIdentifier, deriveKey } from './identity.js';
import { toPaise, toInput, calculate, isSum, rupees, splitEqually, suggestPayments } from './money.js';
import { billMessage, whatsappLink, emailLink } from './message.js';
import { upiLink } from './upi.js';
import { parseExpense, parseKhata } from './parse.js';
import { listen, voiceSupported } from './voice.js';
import { matcher, searchable } from './search.js';
import { PERIODS, inPeriod, byMonth, byLabel, groupSummary } from './summary.js';
import { OTHER, byCategory } from './categories.js';

const app = document.getElementById('app');
const state = { home: null, homeTab: 'groups', group: null, contact: null, tab: 'expenses', invite: null, setup: null };

// ---------- helpers ----------
// Builds elements from plain values. Text is always inserted as text, never as HTML.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(9).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
function micIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'aria-hidden': 'true' })) svg.setAttribute(k, v);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21');
  svg.append(path);
  return svg;
}
let toastTimer;
function toast(message) {
  const el = document.getElementById('toast');
  // A modal dialog sits above the page, so the toast has to live inside it.
  (document.querySelector('dialog[open]') || document.body).append(el);
  el.textContent = message;
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 3500);
}
async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body),
    });
  } catch { throw new Error('No connection. Check your internet and try again.'); }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (res.status === 401 && state.home) { signedOut(); }
  throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: res.status });
}
const post = (path, body = {}) => api('POST', path, body);

// Runs an action once at a time, showing any error where the person is looking.
function busy(button, fn, errorEl) {
  return async (e) => {
    e?.preventDefault();
    if (button().disabled) return;
    button().disabled = true;
    if (errorEl) errorEl.hidden = true;
    try { await fn(e); } catch (err) {
      if (errorEl) { errorEl.textContent = err.message; errorEl.hidden = false; } else toast(err.message);
    } finally { button().disabled = false; }
  };
}
function form({ fields, submit, label }) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const button = h('button', { class: 'btn main wide', type: 'submit' }, label);
  const el = h('form', { novalidate: true }, fields, error, button);
  el.addEventListener('submit', busy(() => button, () => submit(Object.fromEntries(new FormData(el))), error));
  return el;
}
const field = (label, props, hint) => h('label', {}, label, h('input', { type: 'text', ...props }), hint && h('span', { class: 'hint' }, h('br'), hint));
const button = (label, onclick, cls = 'btn') => {
  const b = h('button', { type: 'button', class: cls }, label);
  b.addEventListener('click', busy(() => b, async (e) => onclick(e)));
  return b;
};

// iPads call themselves Macs, but no Mac has a touch screen.
const isApple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const installed = window.HisaabAndroid || navigator.standalone || matchMedia('(display-mode: standalone)').matches;
// Offered in browsers only: pointless once the app is installed.
const downloadApp = () => !installed && h('div', { class: 'get-app' }, isApple
  ? h('button', { class: 'btn wide', type: 'button', onclick: iphoneSheet }, 'Get the iPhone app')
  : [h('a', { class: 'btn', href: '/hisaab.apk', download: 'Hisaab.apk' }, 'Download the Android app'),
    h('p', { class: 'hint' }, 'If your phone blocks it, allow installs from your browser, then log in with the same account.')]);
function iphoneSheet() {
  openSheet('Add Hisaab to your iPhone',
    h('ol', { class: 'steps' },
      h('li', {}, 'Open this page in Safari.'),
      h('li', {}, 'Tap the Share button, the square with an arrow pointing up. If you do not see it, tap ••• first.'),
      h('li', {}, 'Scroll down and tap “Add to Home Screen”, then “Add”.'),
      h('li', {}, 'Open Hisaab from your Home Screen and log in once.')),
    h('p', { class: 'hint' }, 'New here? Create your account from your invite link first. Later invite links go in “Join with link”.'));
}

function openSheet(title, ...content) {
  const dialog = h('dialog', { 'aria-label': title });
  const close = () => dialog.close();
  dialog.append(h('div', { class: 'sheet' },
    h('div', { class: 'sheet-head' }, h('h2', {}, title), h('button', { type: 'button', onclick: close }, 'Close')), content));
  dialog.addEventListener('close', () => { document.body.append(document.getElementById('toast')); dialog.remove(); });
  document.body.append(dialog);
  dialog.showModal();
  return Object.assign(dialog, { dismiss: close });
}
const confirmSheet = (title, message, label, action, cancel = 'Cancel') => {
  const s = openSheet(title, h('p', { class: 'heard' }, message), h('div', { class: 'row-btns' },
    button(cancel, () => s.dismiss()), button(label, async () => { await action(); s.dismiss(); }, 'btn main')));
};
// The Android back button calls this first.
window.hisaabBack = () => {
  const open = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (open) { open.close(); return true; }
  if (state.group || state.contact) { location.hash = ''; return true; }
  return false;
};

async function copy(value) {
  if (window.HisaabAndroid) window.HisaabAndroid.copy(value);
  else await navigator.clipboard.writeText(value);
  toast('Copied');
}
async function share(message) {
  if (window.HisaabAndroid) window.HisaabAndroid.share(message);
  else if (navigator.share) await navigator.share({ text: message }).catch(() => {});
  else await copy(message);
}
const today = (daysAgo = 0) => {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
function dayLabel(date) {
  if (date === today()) return 'Today';
  if (date === today(1)) return 'Yesterday';
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: y === new Date().getFullYear() ? undefined : 'numeric' });
}
const inviteToken = (s) => String(s || '').match(/#invite=([0-9a-f]{64})/)?.[1] || null;
const inviteLink = (token) => `${location.origin}/#invite=${token}`;

// ---------- signing in ----------
function checkedIdentifier(value) {
  return normalizeIdentifier(value) || (() => { throw new Error('Enter a valid mobile number or email'); })();
}
function checkedPassword(value) {
  if ((value || '').length < 10) throw new Error('Use at least 10 characters for your password');
  return value;
}
const identifierField = () => field('Mobile number or email', { name: 'identifier', autocomplete: 'username', autocapitalize: 'none', required: true });
const newPasswordField = (label = 'Password') =>
  field(label, { name: 'password', type: 'password', autocomplete: 'new-password' }, 'At least 10 characters. A few random words work well.');

function authPage(title, intro, ...content) {
  document.title = 'Hisaab';
  app.replaceChildren(
    h('header', { class: 'cover intro' }, h('div', { class: 'wrap' }, h('h1', {}, 'Hisaab'), h('p', {}, 'Shared expenses, settled fairly'))),
    h('div', { class: 'auth' }, h('h2', {}, title), intro && h('p', { class: 'muted' }, intro), content));
}
function showRecovery(code, next) {
  const pretty = code.match(/.{4}/g).join('-').toUpperCase();
  authPage('Save your recovery code', 'If you forget your password, this code is the only way back in. Keep it somewhere safe. It is shown only once.',
    h('div', { class: 'code' }, pretty),
    h('div', { class: 'row-btns' }, button('Copy code', () => copy(pretty)), button('I have saved it', next, 'btn main')));
}
async function login(values) {
  const identifier = checkedIdentifier(values.identifier);
  await post('/login', { identifier, key: await deriveKey(identifier, values.password || '') });
}
function loginPage() {
  authPage('Log in', state.invite && 'Log in to accept your invite.',
    form({
      fields: [identifierField(), field('Password', { name: 'password', type: 'password', autocomplete: 'current-password' })],
      label: 'Log in',
      submit: async (v) => { await login(v); await start(); },
    }),
    h('button', { class: 'link', type: 'button', onclick: recoverPage }, 'Forgot password'), h('br'),
    state.invite
      ? h('button', { class: 'link', type: 'button', onclick: registerPage }, 'Create an account instead')
      : form({
        fields: [h('h3', { class: 'section' }, 'New here?'), field('Paste your invite link', { name: 'link', autocomplete: 'off' }, 'Someone in your group can send you one.')],
        label: 'Continue',
        submit: async (v) => {
          state.invite = inviteToken(v.link);
          if (!state.invite) throw new Error('That is not an invite link');
          await registerPage();
        },
      }),
    downloadApp());
}
async function registerPage() {
  let info = null;
  if (state.invite) {
    try { info = await post('/invite', { token: state.invite }); } catch (e) {
      state.invite = null;
      loginPage();
      toast(e.message);
      return;
    }
  }
  authPage(info?.khata ? `${info.from} shared a khata with you` : info ? `Join ${info.group}` : 'Set up Hisaab', info?.khata ? 'Create your account to see it. You will both see the same entries.' : info ? 'Create your account to see the shared expenses.' : 'Create the first account. You can invite everyone else after this.',
    form({
      fields: [field('Your name', { name: 'name', value: info?.name || '', autocomplete: 'name', maxlength: 40 }), identifierField(), newPasswordField()],
      label: 'Create account',
      submit: async (v) => {
        const identifier = checkedIdentifier(v.identifier);
        if (!v.name.trim()) throw new Error('Enter your name');
        const key = await deriveKey(identifier, checkedPassword(v.password));
        const r = await post('/register', { name: v.name, identifier, key, invite: state.invite || undefined, setupCode: state.setup || undefined });
        state.invite = state.setup = null;
        showRecovery(r.recovery, () => { history.replaceState(null, '', r.groupId ? `#g=${r.groupId}` : r.contactId ? `#k=${r.contactId}` : '/'); return start(); });
      },
    }),
    h('button', { class: 'link', type: 'button', onclick: loginPage }, 'I already have an account'),
    downloadApp());
}
function recoverPage() {
  authPage('Reset your password', 'Use the recovery code you saved when you created your account.',
    form({
      fields: [identifierField(), field('Recovery code', { name: 'recovery', autocomplete: 'off', autocapitalize: 'characters' }), newPasswordField('New password')],
      label: 'Reset password',
      submit: async (v) => {
        const identifier = checkedIdentifier(v.identifier);
        const r = await post('/recover', { identifier, recovery: v.recovery, key: await deriveKey(identifier, checkedPassword(v.password)) });
        showRecovery(r.recovery, start);
      },
    }),
    h('button', { class: 'link', type: 'button', onclick: loginPage }, 'Back to log in'));
}
function signedOut() {
  document.querySelectorAll('dialog').forEach((d) => d.close());
  state.home = state.group = state.contact = null;
  state.homeTab = 'groups';
  lastSearch = {};
  history.replaceState(null, '', '/');
  loginPage();
}

// ---------- home ----------
const summary = (net) => (net === 0 ? 'You are all settled up' : net > 0 ? 'You get back' : 'You owe');

// The amount with its meaning underneath, for the right-hand side of a list row.
const balanceCell = (net) => (net
  ? h('span', { class: `end ${net > 0 ? 'get' : 'owe'}` }, h('span', { class: 'num' }, rupees(net)), h('br'), h('span', { class: 'small' }, net > 0 ? 'You get back' : 'You owe'))
  : h('span', { class: 'end small muted' }, 'Settled up'));
const homeRow = ({ name, net }, detail, hash) => h('li', {}, h('button', { class: 'item', type: 'button', onclick: () => { location.hash = hash; } },
  h('span', { class: 'avatar', 'aria-hidden': 'true' }, [...name][0].toUpperCase()),
  h('span', { class: 'grow' }, h('strong', {}, name), h('span', { class: 'small muted' }, detail)), balanceCell(net)));

function renderHome() {
  document.title = 'Hisaab';
  const khata = state.homeTab === 'khata', items = khata ? state.home.contacts : state.home.groups;
  const sum = (sign) => items.reduce((n, x) => n + Math.max(0, sign * x.net), 0);
  const figure = (label, amount) => h('div', {}, h('p', {}, label), h('div', { class: 'figure' }, rupees(amount)));
  const tab = (id, label) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(khata === (id === 'khata')), onclick: () => { state.homeTab = id; window.scrollTo(0, 0); renderHome(); } }, label);
  const empty = (title, text) => h('div', { class: 'empty' }, h('h2', {}, title), h('p', { class: 'muted' }, text));
  app.replaceChildren(
    h('header', { class: 'cover' }, h('div', { class: 'wrap' },
      h('div', { class: 'bar' }, h('h1', { class: 'brand' }, 'Hisaab'), h('div', { class: 'bar-end' }, searchButton(searchAll), h('button', { type: 'button', onclick: accountSheet }, 'Account'))),
      h('div', { class: 'figures' }, figure('You get back', sum(1)), figure('You owe', sum(-1))))),
    h('nav', { class: 'tabs' }, h('div', { class: 'wrap', role: 'tablist' }, tab('groups', 'Groups'), tab('khata', state.home.requests.length ? `My khata (${state.home.requests.length})` : 'My khata'))),
    h('main', { class: 'has-dock' }, h('div', { class: 'wrap home' },
      khata && state.home.requests.length > 0 && h('ul', { class: 'list requests' }, state.home.requests.map(requestRow)),
      items.length > 0 && h('ul', { class: 'list' }, items.map((x) => (khata
        ? homeRow(x, (x.shared ? 'Shared. ' : '') + (x.last ? `Last entry ${dayLabel(x.last).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())}` : 'No entries yet'), `k=${x.id}`)
        : homeRow(x, x.members === 1 ? 'Only you' : `${x.members} people`, `g=${x.id}`)))),
      !items.length && (khata
        ? empty('Your private khata', 'Note down money you gave to or took from anyone. They do not need the app.')
        : empty('Start with a group', 'Make one for your flat, a trip or your friends, then invite them.')),
      khata && h('p', { class: 'hint private' }, 'Only you can see your khata, unless you share it with someone.'),
      !khata && downloadApp())),
    h('div', { class: 'dock' }, h('div', { class: 'wrap' }, khata
      ? [button('Add a person', () => contactSheet()), button([micIcon(), 'Say an entry'], () => khataVoiceSheet(), 'btn main')]
      : [button('Join with link', () => joinSheet()), button('New group', newGroupSheet, 'btn main')])));
}

// ---------- khata: money given to or taken from anyone, kept only for me ----------
const SHARED = 'You will both see every entry and note in it, and both can add entries. Each person can change only their own entries.';
function khataAccepted({ contactId, duplicate }) {
  location.hash = `k=${contactId}`;
  if (duplicate) {
    setTimeout(() => openSheet('Check for a second record', h('p', { class: 'heard' },
      `You already had ${duplicate} in your khata. It is still there, separate from this shared one. If both hold the same money, delete your old one so it is not counted twice.`)), 400);
  }
}
const requestRow = (r) => h('li', { class: 'item' },
  h('span', { class: 'grow' }, h('strong', {}, r.name), h('span', { class: 'small muted' }, 'Wants to share a khata with you')),
  h('button', { class: 'mini', type: 'button', onclick: () => {
    const s = openSheet(`Share a khata with ${r.name}?`, h('p', { class: 'heard' }, SHARED), h('div', { class: 'row-btns' },
      button('Decline', async () => { await post(`/requests/${r.id}`, { accept: false }); s.dismiss(); await refresh(); }),
      button('Accept', async () => { const done = await post(`/requests/${r.id}`, { accept: true }); s.dismiss(); khataAccepted(done); }, 'btn main')));
  } }, 'Open'));
async function shareKhataSheet(c) {
  const { name } = await post(`/contacts/${c.id}/match`);
  const s = openSheet(`Share with ${c.name}`, h('p', { class: 'heard' }, SHARED),
    name && [h('h3', { class: 'section' }, 'Already on Hisaab'),
      h('p', {}, `${c.phone} is used by “${name}”. Send a request only if that is the right person.`),
      h('div', { class: 'row-btns' }, button('Send request', async () => {
        await post(`/contacts/${c.id}/request`);
        s.dismiss();
        toast(`${name} will see your request in My khata`);
      }, 'btn main'))],
    h('h3', { class: 'section' }, name ? 'Or send a link' : 'Invite them'),
    h('p', { class: 'muted' }, `The link works once, for 7 days. It lets ${c.name} log in or create an account, then opens this khata. Send it only to them.`),
    h('div', { class: 'row-btns' }, button('Create invite link', async () => {
      const { token } = await post(`/contacts/${c.id}/invite`);
      s.dismiss();
      const link = inviteLink(token), message = `Hi ${c.name}, let us keep our khata together on Hisaab. Open this link to see it: ${link}`;
      openSheet(`Invite ${c.name}`, h('p', { class: 'heard' }, 'Your invite link is ready.'), h('div', { class: 'row-btns' },
        button('Copy link', () => copy(link)),
        h('a', { class: 'btn main', href: whatsappLink(c.phone, message), target: '_blank', rel: 'noopener' }, 'Send on WhatsApp')));
    }, name ? 'btn' : 'btn main')));
}
function stopSharing(c) {
  confirmSheet('Stop sharing?', `You and ${c.name} will each keep a separate copy of the entries so far. New entries will no longer be shared.`, 'Stop sharing', async () => {
    const { id } = await post(`/contacts/${c.id}/unshare`);
    if (id === c.id) await refresh(); else location.hash = `k=${id}`;
  });
}
// Opens the phone's own contact picker, which hands over only the person chosen.
const canPickNative = () => window.HisaabAndroid?.version?.() >= 6;
const canPick = () => canPickNative() || (!window.HisaabAndroid && !!navigator.contacts?.select);
async function pickContact() {
  if (canPickNative()) {
    return new Promise((resolve) => {
      window.hisaabContact = (name, phone) => resolve(name ? { name, phone } : null);
      window.HisaabAndroid.pickContact();
    });
  }
  const [c] = await navigator.contacts.select(['name', 'tel']);
  return c ? { name: c.name?.[0] || '', phone: c.tel?.[0] || '' } : null;
}
function contactSheet(existing) {
  const el = form({
    fields: [
      field('Name', { name: 'name', maxlength: 60, autocomplete: 'off', value: existing?.name || '' }),
      field('Mobile number (optional)', { name: 'phone', type: 'tel', autocomplete: 'off', value: existing?.phone || '' }, 'Only used to send them a reminder on WhatsApp.'),
    ],
    label: existing ? 'Save changes' : 'Add to khata',
    submit: async (v) => {
      const r = await api(existing ? 'PUT' : 'POST', existing ? `/contacts/${existing.id}` : '/contacts', v);
      s.dismiss();
      if (existing) showContact(r); else location.hash = `k=${r.id}`;
    },
  });
  const pick = canPick() && h('div', { class: 'row-btns' }, button('Pick from phone contacts', async () => {
    const c = await pickContact();
    if (!c) return;
    const phone = normalizeIdentifier(c.phone);
    el.elements.name.value = c.name.slice(0, 60);
    el.elements.phone.value = phone?.[0] === '+' ? phone : '';
    if (!phone) toast('That contact has no usable mobile number');
  }));
  const s = openSheet(existing ? 'Edit person' : 'Add to khata', pick, el,
    existing && !existing.shared && h('div', { class: 'row-btns' }, button('Delete from khata', () => {
      s.dismiss();
      confirmSheet(`Delete ${existing.name}?`, 'This also deletes every entry with them. It cannot be undone.', 'Delete', async () => {
        await api('DELETE', `/contacts/${existing.id}`, {});
        location.hash = '';
      });
    }, 'btn danger')));
}
function renderContact() {
  const c = state.contact;
  document.title = `${c.name} · Hisaab`;
  app.replaceChildren(
    h('header', { class: 'cover' }, h('div', { class: 'wrap' },
      h('div', { class: 'bar' }, h('button', { type: 'button', onclick: () => { location.hash = ''; } }, '‹ My khata'),
        h('div', { class: 'bar-end' }, c.entries.length > 0 && searchButton(searchContact), c.mine && h('button', { type: 'button', onclick: () => contactSheet(c) }, 'Edit'))),
      h('h1', {}, c.name), h('div', { class: 'total' }, rupees(c.net)), coverLine(c.net, c.entries.length > 0 && contactSummary))),
    h('main', { class: 'has-dock' }, h('div', { class: 'wrap' },
      (c.net > 0 || !c.shared) && h('div', { class: 'row-btns' },
        c.net > 0 && h('a', { class: 'btn', href: whatsappLink(c.phone, reminder(c)), target: '_blank', rel: 'noopener' }, c.shared ? 'Remind on WhatsApp' : 'Remind'),
        !c.shared && button('Share khata', () => shareKhataSheet(c))),
      c.shared && h('p', { class: 'hint' }, `Shared: you and ${c.name} both see this. `, h('button', { class: 'link small', type: 'button', onclick: () => stopSharing(c) }, 'Stop sharing')),
      c.entries.length
        ? [h('h2', { class: 'section' }, 'Entries'), h('ul', { class: 'list' }, c.entries.map((e) => h('li', {}, h('button', { class: 'item', type: 'button', onclick: () => openEntry(e) },
          h('span', { class: 'grow' }, h('strong', {}, e.amount > 0 ? 'You gave' : 'You got'), h('span', { class: 'small muted' }, [dayLabel(e.date), e.note, c.shared && !e.byMe && `added by ${c.name}`].filter(Boolean).join(', '))),
          h('span', { class: 'end num' }, rupees(e.amount))))))]
        : h('div', { class: 'empty' }, h('h2', {}, 'No entries yet'), h('p', { class: 'muted' }, `Note down what you gave ${c.name} or got from them.`)))),
    h('div', { class: 'dock' }, h('div', { class: 'wrap' }, h('button', { class: 'btn mic-btn', type: 'button', 'aria-label': 'Say an entry', onclick: () => khataVoiceSheet(c) }, micIcon()),
      button('You got', () => entrySheet(false)), button('You gave', () => entrySheet(true), 'btn main'))));
}
const openEntry = (e) => (e.byMe ? entrySheet(e.amount > 0, e) : theirEntry(e));
function theirEntry(e) {
  const { name } = state.contact;
  openSheet(e.amount > 0 ? `You gave ${name}` : `You got from ${name}`, h('div', { class: 'code num' }, rupees(e.amount)),
    h('p', {}, [dayLabel(e.date), e.note].filter(Boolean).join(', ')), h('p', { class: 'hint' }, `${name} added this, so only they can change it. Ask them if it looks wrong.`));
}
function reminder(c) {
  const upi = state.home.user.upi;
  return `Hi ${c.name}, a reminder that ${rupees(c.net)} is pending from you to me, as per my khata.${upi ? `\nYou can pay by UPI: ${upi}` : ''}`;
}
function entrySheet(gave, existing) {
  const c = state.contact, id = existing?.id || crypto.randomUUID(), path = `/contacts/${c.id}/entries/${id}`;
  const s = openSheet(gave ? `You gave ${c.name}` : `You got from ${c.name}`,
    form({
      fields: [
        sumField(Math.abs(existing?.amount || 0)).parts,
        field('Note (optional)', { name: 'note', maxlength: 100, autocomplete: 'off', value: existing?.note || '' }),
        field('Date', { name: 'date', type: 'date', value: existing?.date || today() }),
      ],
      label: existing ? 'Save changes' : 'Save entry',
      submit: async (v) => {
        const saved = await api('PUT', path, { isNew: !existing, gave, amount: sumValue(v.amount), note: v.note, date: v.date });
        s.dismiss();
        showContact(saved);
        toast('Saved');
      },
    }),
    existing && h('div', { class: 'row-btns' }, button('Delete entry', async () => {
      const saved = await api('DELETE', path, {});
      s.dismiss();
      showContact(saved);
      toast('Deleted');
    }, 'btn danger')));
  if (!existing) s.querySelector('[name=amount]').focus();
}

// The open person may be newer than the home list, so make sure they are included.
const khataPeople = (person) => [...(person ? [person] : []), ...state.home.contacts.filter((c) => c.id !== person?.id)];
// Shows what was understood from speech. Nothing is saved until the person agrees.
function heardEntrySheet(draft, heard, person, people) {
  const id = crypto.randomUUID();
  let gave = draft.gave, added = null;
  const ways = h('div', { class: 'seg', role: 'group', 'aria-label': 'Did you give or get this money?' }, [[true, 'You gave'], [false, 'You got']].map(([value, label]) =>
    h('button', { type: 'button', onclick: () => { gave = value; draw(); } }, label)));
  const draw = () => [...ways.children].forEach((b, i) => b.setAttribute('aria-pressed', String(gave === (i === 0))));
  const newName = field('Name of new person', { name: 'newName', maxlength: 60, autocomplete: 'off', value: draft.newName });
  const choice = draft.personId || (draft.newName && !draft.similar ? 'new' : '');
  const who = h('select', { name: 'person', onchange: () => { newName.hidden = who.value !== 'new'; } },
    h('option', { value: '', selected: !choice }, 'Choose a person'),
    people.map((p) => h('option', { value: p.id, selected: p.id === choice }, p.name)),
    h('option', { value: 'new', selected: choice === 'new' }, 'New person'));
  newName.hidden = choice !== 'new';
  draw();
  const s = openSheet('Check this entry',
    h('p', { class: 'heard' }, h('span', { class: 'muted' }, 'Heard: '), `“${heard}”`),
    h('button', { class: 'link', type: 'button', onclick: () => { s.dismiss(); khataVoiceSheet(person); } }, 'Not right? Say it again'),
    draft.warnings.length ? h('ul', { class: 'warn', role: 'alert' }, draft.warnings.map((w) => h('li', {}, w))) : null,
    form({
      fields: [
        sumField(draft.amount || 0).parts,
        h('div', { class: 'field' }, ways),
        h('label', {}, 'Person', who), newName,
        field('Note (optional)', { name: 'note', maxlength: 100, autocomplete: 'off', value: draft.note }),
        field('Date', { name: 'date', type: 'date', value: today(draft.daysAgo) }),
      ],
      label: 'Save entry',
      submit: async (v) => {
        const amount = sumValue(v.amount);
        if (gave === null) throw new Error('Choose You gave or You got');
        if (!v.person) throw new Error('Choose the person');
        if (v.person === 'new' && !v.newName.trim()) throw new Error('Enter the name of the new person');
        // If saving the entry fails after adding the person, trying again must not add them twice.
        if (v.person === 'new') added ||= (await post('/contacts', { name: v.newName })).id;
        const to = v.person === 'new' ? added : v.person;
        const saved = await api('PUT', `/contacts/${to}/entries/${id}`, { isNew: true, gave, amount, note: v.note, date: v.date });
        s.dismiss();
        if (openContact() === to) showContact(saved); else location.hash = `k=${to}`;
        toast(gave ? `You gave ${saved.name} ${rupees(amount)}` : `You got ${rupees(amount)} from ${saved.name}`);
      },
    }));
}

function newGroupSheet() {
  const s = openSheet('New group', form({
    fields: [field('Group name', { name: 'name', maxlength: 50, autocomplete: 'off', placeholder: 'Flat 302' })],
    label: 'Create group',
    submit: async (v) => { const g = await post('/groups', v); s.dismiss(); state.tab = 'members'; location.hash = `g=${g.id}`; },
  }));
}
function joinSheet() {
  const s = openSheet('Join a group', form({
    fields: [field('Paste your invite link', { name: 'link', autocomplete: 'off' })],
    label: 'Continue',
    submit: async (v) => {
      const token = inviteToken(v.link);
      if (!token) throw new Error('That is not an invite link');
      await acceptInvite(token, () => s.dismiss());
    },
  }));
}
async function acceptInvite(token, before) {
  const info = await post('/invite', { token });
  before?.();
  if (info.khata) {
    confirmSheet(`Share a khata with ${info.from}?`, SHARED, 'Accept', async () => khataAccepted(await post('/join', { token })), 'Not now');
    return;
  }
  confirmSheet(`Join ${info.group}?`, `You were added as ${info.name}. You will see every expense in this group.`, 'Join group', async () => {
    const g = await post('/join', { token });
    location.hash = `g=${g.id}`;
  });
}
const latestVersion = () => fetch('/version.json', { cache: 'no-store' }).then((r) => r.json());
const isOutdated = (latest) => !(window.HisaabAndroid.version?.() >= latest.code);
function offerUpdate(latest) {
  const app = window.HisaabAndroid;
  if (app.version) {
    confirmSheet('Update available', `Version ${latest.name} will download in your browser. Open the file when it finishes and tap Update. Your account and expenses stay as they are.`, 'Download', async () => app.update(), 'Not now');
  } else { // versions before 1.2 cannot download for themselves
    openSheet('Update available', h('p', { class: 'heard' }, `Version ${latest.name} is ready. This older app cannot download it, so just this once open the address below in Chrome and tap “Download the Android app”.`),
      h('div', { class: 'code small' }, location.host), h('div', { class: 'row-btns' }, button('Copy address', () => copy(location.origin), 'btn main')));
  }
}
async function checkForUpdates() {
  const latest = await latestVersion().catch(() => { throw new Error('Could not check. Look at your internet connection and try again.'); });
  if (isOutdated(latest)) offerUpdate(latest); else toast(`You have the latest version (${latest.name})`);
}
// Runs when the app is opened or returned to. Asks at most once a day, and never over a form.
// The reminder is a cookie because the Android app keeps cookies but not local storage.
let lastCheck = 0;
async function remindToUpdate() {
  if (!window.HisaabAndroid || !state.home || document.hidden || Date.now() - lastCheck < 3_600_000) return;
  if (/(^|; )update_asked=1/.test(document.cookie)) return;
  const latest = await latestVersion().catch(() => null);
  if (!latest) return;
  if (isOutdated(latest)) {
    if (document.querySelector('dialog[open]')) return;
    document.cookie = 'update_asked=1; Max-Age=86400; Path=/; Secure; SameSite=Strict';
    offerUpdate(latest);
  }
  lastCheck = Date.now();
}
function upiSheet(current, after) {
  const s = openSheet('Your UPI ID', form({
    fields: [
      field('UPI ID', { name: 'upi', value: current || '', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', inputmode: 'email', placeholder: 'name@okaxis' },
        'Find it in your UPI app’s profile. People in your groups can see it and pay you there. Check it carefully.'),
    ],
    label: 'Save',
    submit: async (v) => {
      const { upi } = await post('/upi', { upi: v.upi.trim() });
      state.home.user.upi = upi;
      s.dismiss();
      await after?.();
      toast(upi ? 'UPI ID saved' : 'UPI ID removed');
    },
  }));
}
function accountSheet() {
  const { user } = state.home;
  const s = openSheet(user.name, h('p', { class: 'muted' }, user.identifier),
    h('h3', { class: 'section' }, 'Get paid by UPI'),
    h('p', { class: user.upi ? '' : 'muted' }, user.upi || 'Add your UPI ID so people can pay you from Hisaab.'),
    h('div', { class: 'row-btns' }, button(user.upi ? 'Change UPI ID' : 'Add UPI ID', () => { s.dismiss(); upiSheet(user.upi, accountSheet); })),
    h('h3', { class: 'section' }, 'Change password'),
    form({
      fields: [
        field('Current password', { name: 'old', type: 'password', autocomplete: 'current-password' }),
        newPasswordField('New password'),
      ],
      label: 'Change password',
      submit: async (v) => {
        checkedPassword(v.password);
        const [oldKey, key] = [await deriveKey(user.identifier, v.old), await deriveKey(user.identifier, v.password)];
        const r = await post('/password', { oldKey, key });
        s.dismiss();
        showRecovery(r.recovery, start);
      },
    }),
    h('p', { class: 'hint' }, 'This also signs you out on every other device.'),
    window.HisaabAndroid && h('div', {}, h('h3', { class: 'section' }, 'App'), button('Check for updates', checkForUpdates, 'btn wide')),
    h('div', { class: 'row-btns' }, button('Log out', async () => { await post('/logout'); signedOut(); }, 'btn danger')));
}

// ---------- search ----------
const MAX_RESULTS = 50;
// lastSearch keeps the words after a result is opened, so the next result is one tap away.
// foundEntry is the result to open once its group or khata has loaded.
let lastSearch = {}, foundEntry = null;
const searchButton = (onclick) => h('button', { type: 'button', onclick }, 'Search');

const expenseResult = (e, place) => ({
  title: e.kind === 'settlement' ? `${e.payer} paid ${e.people === 'You' ? 'you' : e.people}` : e.description,
  detail: [place, e.kind === 'settlement' ? 'Settled up' : `${e.payer} paid`, dayLabel(e.date)],
  words: [e.kind === 'settlement' ? 'payment' : e.description, e.people], amount: e.amount, date: e.date,
});
const khataResult = (e, name, place) => ({
  title: e.amount > 0 ? `You gave ${name}` : `You got from ${name}`,
  detail: [place, e.note, dayLabel(e.date)], words: [], amount: e.amount, date: e.date,
});
// load returns { places, entries }; each has a title, detail and open().
function searchSheet({ title, scope, load }) {
  let data = null;
  const input = h('input', { type: 'search', 'aria-label': 'Search', placeholder: 'Name, note, amount or date', value: lastSearch[scope] || '', autocomplete: 'off', autocapitalize: 'none', enterkeyhint: 'search', maxlength: 100, oninput: () => draw() });
  const status = h('p', { class: 'hint', role: 'status' }), results = h('div');
  const s = openSheet(title, h('form', { role: 'search', onsubmit: (e) => { e.preventDefault(); input.blur(); } }, input), status, results);
  s.classList.add('search');
  const row = (x) => h('li', {}, h('button', { class: 'item', type: 'button', onclick: () => { lastSearch[scope] = input.value; s.dismiss(); x.open(); } },
    h('span', { class: 'grow' }, h('strong', {}, x.title), h('span', { class: 'small muted' }, x.detail.filter(Boolean).join(', '))),
    x.amount !== undefined && h('span', { class: 'end num' }, rupees(x.amount))));
  const section = (label, items) => items.length > 0 && [h('h3', { class: 'section' }, label), h('ul', { class: 'list' }, items.map(row))];
  function draw() {
    const test = matcher(input.value);
    results.replaceChildren();
    if (!test) { status.textContent = 'Try “Zomato”, “500” or “12 Jan”. Use more words to narrow it down, like “Zomato Jan”.'; return; }
    if (!data) { status.textContent = 'Loading…'; return; }
    const [places, entries] = [data.places, data.entries].map((list) => list.filter((x) => test(x.index)));
    status.textContent = !places.length && !entries.length ? 'Nothing found. Check the spelling or try fewer words.'
      : entries.length > MAX_RESULTS ? `Showing the latest ${MAX_RESULTS} of ${entries.length} transactions. Add a word to narrow it down.`
        : entries.length ? `${entries.length} transaction${entries.length === 1 ? '' : 's'} found` : 'No transactions found';
    results.append(...[section('Groups and people', places), section('Transactions', entries.slice(0, MAX_RESULTS))].flat(2).filter(Boolean));
  }
  const ready = (found) => {
    const index = (x) => ({ ...x, index: searchable({ ...x, words: [x.title, ...x.detail, ...(x.words || [])] }) });
    data = { places: found.places.map(index), entries: found.entries.map(index) };
    draw();
  };
  draw();
  input.focus();
  input.select();
  Promise.resolve(load()).then(ready).catch((e) => { status.textContent = e.message; status.classList.add('error'); input.disabled = true; });
}
function searchAll() {
  const { groups, contacts } = state.home;
  const go = (hash, entry) => () => { foundEntry = entry || null; location.hash = hash; };
  searchSheet({
    title: 'Search', scope: 'home',
    load: async () => {
      const { expenses, khata } = await api('GET', '/entries');
      return {
        places: [...groups.map((g) => ({ title: g.name, detail: ['Group'], open: go(`g=${g.id}`) })), ...contacts.map((c) => ({ title: c.name, detail: ['My khata'], open: go(`k=${c.id}`) }))],
        entries: [
          ...expenses.map((e) => ({ ...expenseResult(e, e.groupName), at: e.at, open: go(`g=${e.groupId}`, e.id) })),
          ...khata.map((e) => ({ ...khataResult(e, e.name, 'My khata'), at: e.at, open: go(`k=${e.contactId}`, e.id) })),
        ].sort((a, b) => (a.date === b.date ? b.at - a.at : a.date < b.date ? 1 : -1)),
      };
    },
  });
}
function searchGroup() {
  const g = state.group;
  searchSheet({
    title: `Search ${g.name}`, scope: g.id,
    load: () => ({ places: [], entries: g.expenses.map((e) => ({
      ...expenseResult({ ...e, payer: nameOf(e.paidBy), people: e.shares.map((x) => nameOf(x.memberId)).join(', ') }), open: () => detailSheet(e),
    })) }),
  });
}
function searchContact() {
  const c = state.contact;
  searchSheet({ title: `Search ${c.name}`, scope: c.id, load: () => ({ places: [], entries: c.entries.map((e) => ({ ...khataResult(e, c.name), open: () => openEntry(e) })) }) });
}
function openFound(id) {
  const expense = state.group?.expenses.find((e) => e.id === id), entry = state.contact?.entries.find((e) => e.id === id);
  if (expense) detailSheet(expense); else if (entry) openEntry(entry);
}

// ---------- summary ----------
const coverLine = (net, open) => h('div', { class: 'cover-line' }, h('p', {}, summary(net)), open && h('button', { type: 'button', onclick: open }, 'Summary'));
const monthName = (month) => new Date(`${month}-01T12:00`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric' });
// Rows with a bar each. All bars in a list share one scale, and every amount is written out.
function barList(title, rows, max = Math.max(...rows.map((r) => r.amount))) {
  return rows.length > 0 && [h('h3', { class: 'section' }, title), h('ul', { class: 'list bars' }, rows.map((r) => {
    const bar = h('div', { class: 'meter', 'aria-hidden': 'true' });
    bar.style.width = `${max ? (r.amount / max) * 100 : 0}%`; // set here because the content policy blocks style attributes
    return h('li', {}, h(r.open ? 'button' : 'div', r.open ? { class: 'bar-row', type: 'button', onclick: r.open } : { class: 'bar-row' },
      h('div', { class: 'bar-text' }, h('span', { class: 'grow' }, r.label), h('span', { class: 'num' }, rupees(r.amount))),
      bar, r.detail && h('span', { class: 'small muted' }, r.detail)));
  }))];
}
const times = (n) => `${n} ${n === 1 ? 'entry' : 'entries'}`;
function labelRows(entries) {
  const { top, rest } = byLabel(entries);
  return [...top.map((g) => ({ ...g, detail: g.count > 1 && times(g.count) })), ...(rest ? [{ label: 'Everything else', amount: rest.amount, detail: times(rest.count) }] : [])];
}
// Left out when nothing could be sorted, because one bar called Other says nothing.
function categoryRows(entries) {
  const groups = byCategory(entries);
  return groups.every((g) => g.category === OTHER) ? [] : groups.map((g) => ({
    label: g.category, amount: g.amount, detail: `${times(g.entries.length)} ›`, open: () => categorySheet(g),
  }));
}
function categorySheet({ category, amount, entries }) {
  openSheet(category, h('div', { class: 'code num' }, rupees(amount)),
    h('ul', { class: 'list' }, entries.map((e) => h('li', { class: 'item' },
      h('span', { class: 'grow' }, h('strong', {}, e.label), h('span', { class: 'small muted' }, dayLabel(e.date))), h('span', { class: 'end num' }, rupees(e.amount))))),
    h('p', { class: 'hint' }, category === OTHER ? 'Hisaab could not tell what these were for. Adding a word like “dinner”, “cab” or “electricity” to an entry moves it to a category.'
      : 'Hisaab picks the category from the words in each entry. To move one, edit its words.'));
}
function monthRows(entries) {
  const months = byMonth(entries);
  return months.length > 1 ? months.map((m) => ({ label: monthName(m.month), amount: m.amount })) : [];
}
const monthsTitle = (title, rows) => (rows.length === 12 ? `${title}, latest 12` : title);
const tile = (label, amount) => h('div', {}, h('p', { class: 'muted' }, label), h('div', { class: 'figure' }, rupees(amount)));
// Filters on top, and everything below them follows the filters.
function summarySheet(title, filters, content) {
  const body = h('div', { 'aria-live': 'polite' });
  const period = h('select', { onchange: () => draw() }, Object.entries(PERIODS).map(([id, label]) => h('option', { value: id }, label)));
  const draw = () => body.replaceChildren(...[content(inPeriod(period.value, today()))].flat(9).filter(Boolean));
  const s = openSheet(title, h('div', { class: filters.length ? 'two' : '' }, h('label', { class: 'field' }, 'Period', period), filters.map(([label, select]) => {
    select.addEventListener('change', draw);
    return h('label', { class: 'field' }, label, select);
  })), body);
  s.classList.add('tall');
  draw();
}
const nothing = () => h('div', { class: 'empty' }, h('h2', {}, 'Nothing in this period'), h('p', { class: 'muted' }, 'Choose a longer period to see more.'));
function groupSummarySheet() {
  const g = state.group;
  const involved = new Set(g.expenses.flatMap((e) => [e.paidBy, ...e.shares.map((s) => s.memberId)]));
  const who = h('select', {}, h('option', { value: '' }, 'Everyone'), g.members.filter((m) => m.active || involved.has(m.id)).map((m) => h('option', { value: m.id }, nameOf(m.id))));
  summarySheet(`${g.name} summary`, [['Person', who]], (test) => {
    const id = who.value, { total, entries, people } = groupSummary(g.expenses.filter(test), id);
    const of = (personId) => people.find((p) => p.id === personId) || { share: 0, paid: 0 };
    if (!total && !of(id).paid) return nothing();
    const owner = id === g.me ? 'Your' : `${id && nameOf(id)}’s`, months = monthRows(entries);
    return [
      h('div', { class: 'figures' }, id
        ? [tile(`${owner} share`, total), tile(`${nameOf(id)} paid`, of(id).paid)]
        : [tile('Total spent', total), tile('Your share', of(g.me).share)]),
      barList(monthsTitle('By month', months), months),
      !id && barList('Each person’s share', people.map((p) => ({ label: nameOf(p.id), amount: p.share, detail: `Paid ${rupees(p.paid)}` }))),
      barList('By category', categoryRows(entries)),
      barList('Biggest items', labelRows(entries)),
      h('p', { class: 'hint' }, id ? `Months and items count only ${owner === 'Your' ? 'your' : owner} share. Payments to settle up are not included.` : 'Payments to settle up are not included.'),
    ];
  });
}
function contactSummary() {
  const c = state.contact;
  summarySheet(`${c.name} summary`, [], (test) => {
    const all = c.entries.filter(test);
    if (!all.length) return nothing();
    const side = (sign) => all.filter((e) => e.amount * sign > 0).map((e) => ({ date: e.date, amount: Math.abs(e.amount), label: e.note || 'No note' }));
    const sum = (list) => list.reduce((n, e) => n + e.amount, 0);
    const [gave, got] = [side(1), side(-1)], net = sum(gave) - sum(got);
    const [gaveMonths, gotMonths] = [monthRows(gave), monthRows(got)], max = Math.max(...[...gaveMonths, ...gotMonths].map((r) => r.amount));
    return [
      h('div', { class: 'figures' }, tile('You gave', sum(gave)), tile('You got', sum(got))),
      h('p', { class: 'spaced' }, net === 0 ? 'You gave and got the same amount.' : net > 0 ? `You gave ${rupees(net)} more than you got.` : `You got ${rupees(net)} more than you gave.`),
      barList(monthsTitle('You gave, by month', gaveMonths), gaveMonths, max), barList(monthsTitle('You got, by month', gotMonths), gotMonths, max),
      barList('You gave, by category', categoryRows(gave)), barList('What you gave for', labelRows(gave)),
      barList('You got, by category', categoryRows(got)), barList('What you got for', labelRows(got)),
    ];
  });
}

// ---------- group ----------
const member = (id) => state.group.members.find((m) => m.id === id);
const nameOf = (id) => (id === state.group.me ? 'You' : member(id)?.name || 'Someone');
const activeMembers = () => state.group.members.filter((m) => m.active);

const TABS = { expenses: 'Expenses', balances: 'Balances', members: 'Members', activity: 'Activity' };
function renderGroup() {
  const g = state.group, net = member(g.me).net;
  document.title = `${g.name} · Hisaab`;
  app.replaceChildren(
    h('header', { class: 'cover' }, h('div', { class: 'wrap' },
      h('div', { class: 'bar' }, h('button', { type: 'button', onclick: () => { location.hash = ''; } }, '‹ Groups'), g.expenses.length > 0 && searchButton(searchGroup)),
      h('h1', {}, g.name), h('div', { class: 'total' }, rupees(net)), coverLine(net, g.expenses.some((e) => e.kind === 'expense') && groupSummarySheet))),
    h('nav', { class: 'tabs' }, h('div', { class: 'wrap', role: 'tablist' }, Object.entries(TABS).map(([id, label]) =>
      h('button', { type: 'button', role: 'tab', 'aria-selected': String(state.tab === id), onclick: () => { state.tab = id; renderGroup(); } }, label)))),
    h('main', { class: 'has-dock' }, h('div', { class: 'wrap' }, { expenses: expensesTab, balances: balancesTab, members: membersTab, activity: activityTab }[state.tab]())),
    h('div', { class: 'dock' }, h('div', { class: 'wrap' },
      state.tab === 'members'
        ? button('Add a person', addMemberSheet, 'btn main')
        : [button('Type it in', () => expenseSheet()), button([micIcon(), 'Say an expense'], voiceSheet, 'btn main')])));
}
function expensesTab() {
  const g = state.group;
  if (!g.expenses.length) {
    return h('div', { class: 'empty' }, h('h2', {}, 'No expenses yet'),
      h('p', { class: 'muted' }, activeMembers().length > 1 ? 'Tap the mic and say “358 split for Zomato order”.' : 'Add people from the Members tab, then add your first expense.'));
  }
  const days = Map.groupBy ? Map.groupBy(g.expenses, (e) => e.date) : g.expenses.reduce((m, e) => m.set(e.date, [...(m.get(e.date) || []), e]), new Map());
  return [...days].map(([date, items]) => [h('h2', { class: 'date' }, dayLabel(date)), h('ul', { class: 'list' }, items.map(expenseRow))]);
}
function expenseRow(e) {
  const me = state.group.me, mine = e.shares.find((s) => s.memberId === me)?.amount || 0;
  const effect = (e.paidBy === me ? e.amount : 0) - mine;
  const payment = e.kind === 'settlement';
  return h('li', {}, h('button', { class: 'item', type: 'button', onclick: () => detailSheet(e) },
    h('span', { class: 'grow' },
      h('strong', {}, payment ? `${nameOf(e.paidBy)} paid ${e.shares[0].memberId === me ? 'you' : nameOf(e.shares[0].memberId)}` : e.description),
      h('span', { class: 'small muted' }, payment ? 'Settled up' : `${nameOf(e.paidBy)} paid, split ${e.shares.length === 1 ? 'for 1 person' : `${e.shares.length} ways`}`)),
    h('span', { class: 'end' }, h('span', { class: 'num' }, rupees(e.amount)), h('br'),
      payment ? null : !mine && e.paidBy !== me
        ? h('span', { class: 'small muted' }, 'Not involved')
        : h('span', { class: `small ${effect > 0 ? 'get' : effect < 0 ? 'owe' : 'muted'}` }, effect > 0 ? `You lent ${rupees(effect)}` : effect < 0 ? `Your share ${rupees(effect)}` : 'Only you'))));
}
function detailSheet(e) {
  const g = state.group, payment = e.kind === 'settlement';
  const canEdit = g.isAdmin || e.createdBy === g.me || e.paidBy === g.me;
  const s = openSheet(payment ? 'Payment' : e.description,
    h('div', { class: 'amount num' }, rupees(e.amount)),
    h('p', { class: 'muted' }, `Paid by ${e.paidBy === g.me ? 'you' : nameOf(e.paidBy)}, ${dayLabel(e.date).replace(/^(Today|Yesterday)$/, (d) => d.toLowerCase())}. Added by ${e.createdBy === g.me ? 'you' : nameOf(e.createdBy)}.`),
    h('h3', { class: 'section' }, payment ? 'Paid to' : 'Split'),
    h('ul', { class: 'list' }, e.shares.map((x) => h('li', { class: 'item' }, h('span', { class: 'grow' }, nameOf(x.memberId)), h('span', { class: 'num' }, rupees(x.amount))))),
    canEdit
      ? h('div', { class: 'row-btns' },
        button('Delete', () => {
          s.dismiss();
          confirmSheet('Delete this entry?', 'Everyone’s balances will be updated. The deletion shows in Activity.', 'Delete', async () => {
            showGroup((await api('DELETE', `/groups/${g.id}/expenses/${e.id}`, {})).group);
            toast('Deleted');
          });
        }, 'btn danger'),
        !payment && button('Edit', () => { s.dismiss(); expenseSheet(e); }, 'btn main'))
      : h('p', { class: 'hint' }, 'Only the person who added this, the payer or an admin can change it.'),
    othersIn(e).length > 0 && h('div', { class: 'row-btns' }, button('Send by WhatsApp or email', () => { s.dismiss(); sendSheet(e, 'Send to'); })));
  s.querySelector('.amount').classList.replace('amount', 'code');
}
// Everyone in an entry except me.
const othersIn = (e) => [...new Set([e.paidBy, ...e.shares.map((s) => s.memberId)])].filter((id) => id !== state.group.me).map(member);
function sendSheet(e, title) {
  const g = state.group, payment = e.kind === 'settlement';
  const message = (personId) => billMessage({
    entry: e, groupName: g.name, nameOf: (id) => member(id).name, personId, link: `${location.origin}/#g=${g.id}`,
    date: new Date(`${e.date}T12:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'long' }),
  });
  const subject = `${payment ? 'Payment' : e.description}: ${rupees(e.amount)}`;
  const open = (label, href, cls) => h('a', { class: cls, href, ...(href.startsWith('https') && { target: '_blank', rel: 'noopener' }) }, label);
  // App versions before 1.3 cannot open an email draft, so they get the phone's share menu.
  const app = window.HisaabAndroid, oldApp = app && !(app.version?.() >= 4);
  const action = (m) => !m.contact ? null
    : m.contact[0] === '+' ? open('WhatsApp', whatsappLink(m.contact, message(m.id)), 'mini')
      : oldApp ? h('button', { class: 'mini', type: 'button', onclick: () => share(message(m.id)) }, 'Share')
        : open('Email', emailLink(m.contact, subject, message(m.id)), 'mini');
  openSheet(title,
    h('p', { class: 'muted' }, `${payment ? 'Payment' : e.description}, ${rupees(e.amount)}. The message is written for you. Just press send.`),
    h('ul', { class: 'list spaced' }, othersIn(e).map((m) => h('li', { class: 'item' },
      h('span', { class: 'grow' }, h('strong', {}, m.name), h('span', { class: 'small muted' }, m.contact || (m.active ? 'Has not joined yet' : 'No longer in the group'))), action(m)))),
    h('div', { class: 'row-btns' }, open('Send to a WhatsApp group', whatsappLink('', message()), 'btn')));
}
function balancesTab() {
  const g = state.group, payments = suggestPayments(g.members);
  const people = g.members.filter((m) => m.active || m.net);
  return [
    h('h2', { class: 'section' }, 'To settle up'),
    payments.length
      ? h('ul', { class: 'list' }, payments.map((p) => h('li', { class: 'item' },
        h('span', { class: 'grow' }, h('strong', {}, `${nameOf(p.from)} ${p.from === g.me ? 'pay' : 'pays'} ${p.to === g.me ? 'you' : nameOf(p.to)}`), h('span', { class: 'num' }, rupees(p.amount))),
        h('button', { class: 'mini', type: 'button', onclick: () => settleSheet(p) }, p.from === g.me ? 'Pay' : 'Record'))))
      : h('p', { class: 'muted' }, 'Everyone is settled up.'),
    !member(g.me).upi && payments.some((p) => p.to === g.me) && h('button', { class: 'link', type: 'button', onclick: () => upiSheet('', refresh) }, 'Add your UPI ID so they can pay you'),
    h('h2', { class: 'section' }, 'Everyone’s balance'),
    h('ul', { class: 'list' }, people.map((m) => h('li', { class: 'item' }, h('span', { class: 'grow' }, nameOf(m.id)),
      m.net ? h('span', { class: `num ${m.net > 0 ? 'get' : 'owe'}` }, h('span', { class: 'small' }, `${m.id === g.me ? (m.net > 0 ? 'get back' : 'owe') : m.net > 0 ? 'gets back' : 'owes'} `), rupees(m.net)) : h('span', { class: 'muted' }, 'Settled')))),
  ];
}
const onPhone = isApple || /Android/.test(navigator.userAgent) || !!window.HisaabAndroid;
// Opens the phone's UPI apps, or explains what to do where that is not possible.
function payOptions(to, amountInput) {
  if (!to.upi) return h('p', { class: 'warn' }, `${to.name} has not added a UPI ID yet. ${to.joined ? 'Ask them to add it in Account.' : 'They can add it after joining.'} You can still pay another way and record it here.`);
  const app = window.HisaabAndroid, oldApp = app && !(app.version?.() >= 5);
  const pay = h('a', { class: 'btn main wide' });
  const update = () => {
    const amount = toPaise(amountInput.value);
    pay.textContent = amount ? `Pay ${rupees(amount)} by UPI` : 'Enter an amount to pay';
    if (amount) pay.href = upiLink({ upi: to.upi, name: to.name, amount, note: `Hisaab ${state.group.name}` });
    else pay.removeAttribute('href');
  };
  amountInput.addEventListener('input', update);
  update();
  return h('div', { class: 'pay' },
    h('p', {}, h('span', { class: 'muted' }, 'UPI ID: '), h('strong', {}, to.upi)),
    oldApp ? h('p', { class: 'warn' }, 'To open your UPI apps from here, update Hisaab in Account, then Check for updates.') : onPhone && pay,
    button('Copy UPI ID', () => copy(to.upi), 'btn wide'),
    h('p', { class: 'hint' }, `Check the name your UPI app shows before paying. If it refuses the payment, copy the UPI ID and pay from inside that app.${isApple ? ' iPhones may open one UPI app instead of a list.' : ''}`));
}
function settleSheet(p) {
  const id = crypto.randomUUID(), paying = p.from === state.group.me, to = member(p.to);
  const amountInput = h('input', { type: 'text', name: 'amount', inputmode: 'decimal', autocomplete: 'off', 'aria-label': 'Amount', value: toInput(p.amount) });
  const s = openSheet(paying ? `Pay ${to.name}` : 'Record a payment',
    !paying && h('p', { class: 'heard' }, `${nameOf(p.from)} paid ${p.to === state.group.me ? 'you' : nameOf(p.to)}`),
    form({
      fields: [
        h('div', { class: 'amount' }, h('span', { 'aria-hidden': 'true' }, '₹'), amountInput),
        paying && payOptions(to, amountInput),
        paying && h('h3', { class: 'section' }, 'After you have paid'),
        h('p', { class: 'hint' }, paying ? 'Hisaab cannot see whether a payment went through. Record it once your UPI app says it succeeded, or if you paid in cash.'
          : 'Hisaab does not move money. Record the payment here once it has been made.'),
      ],
      label: paying ? 'I have paid, record it' : 'Record payment',
      submit: async (v) => {
        const amount = toPaise(v.amount);
        if (!amount) throw new Error('Enter an amount');
        const saved = await api('PUT', `/groups/${state.group.id}/expenses/${id}`, {
          isNew: true, kind: 'settlement', amount, paidBy: p.from, date: today(), shares: [{ memberId: p.to, amount }],
        });
        s.dismiss();
        showGroup(saved.group);
        toast('Payment recorded');
      },
    }));
}
function membersTab() {
  const g = state.group;
  const row = (m) => h('li', {}, h('div', { class: 'item' },
    h('span', { class: 'grow' }, h('strong', {}, m.id === g.me ? `${m.name} (you)` : m.name),
      h('span', { class: 'small muted' }, !m.active ? 'No longer in the group' : m.isAdmin ? 'Admin' : m.joined ? 'Joined' : 'Has not joined yet')),
    m.active && !m.joined && h('button', { class: 'mini', type: 'button', onclick: (e) => busy(() => e.target, () => inviteSheet(m))(e) }, 'Invite'),
    (g.isAdmin || m.id === g.me) && h('button', { class: 'mini', type: 'button', 'aria-label': `Options for ${m.name}`, onclick: () => memberSheet(m) }, 'Options')));
  return [h('h2', { class: 'section' }, 'People'), h('ul', { class: 'list' }, [...g.members].sort((a, b) => b.active - a.active).map(row))];
}
function memberSheet(m) {
  const g = state.group, self = m.id === g.me, base = `/groups/${g.id}/members/${m.id}`;
  const act = (path, body, message) => async () => {
    await post(`${base}/${path}`, body);
    s.dismiss();
    if (self && body.active === false) location.hash = '';
    else await refresh();
    toast(message);
  };
  const s = openSheet(m.name, h('div', { class: 'row-btns' },
    m.active && m.joined && !m.isAdmin && g.isAdmin && button('Make admin', act('admin', {}, `${m.name} is now an admin`)),
    m.active
      ? button(self ? 'Leave group' : 'Remove from group', act('active', { active: false }, self ? 'You left the group' : `${m.name} was removed`), 'btn danger')
      : button('Add back', act('active', { active: true }, `${m.name} is back in the group`), 'btn main')),
  m.active && h('p', { class: 'hint' }, 'Past expenses stay in the group. The balance must be zero first.'));
}
function addMemberSheet() {
  const s = openSheet('Add a person', form({
    fields: [field('Their name', { name: 'name', maxlength: 40, autocomplete: 'off' }, 'Use the name you would say aloud, so voice can find them.')],
    label: 'Add and get invite link',
    submit: async (v) => {
      const r = await post(`/groups/${state.group.id}/members`, v);
      s.dismiss();
      await refresh();
      showInvite(v.name.trim(), r.token);
    },
  }));
}
async function inviteSheet(m) {
  const r = await post(`/groups/${state.group.id}/members/${m.id}/invite`);
  showInvite(m.name, r.token);
}
function showInvite(name, token) {
  const link = inviteLink(token);
  openSheet(`Invite ${name}`,
    h('p', { class: 'heard' }, `Send this link only to ${name}. It works once and expires in 7 days.`),
    h('div', { class: 'row-btns' }, button('Copy link', () => copy(link)),
      button('Share', () => share(`Join “${state.group.name}” on Hisaab to split expenses: ${link}`), 'btn main')),
    h('p', { class: 'hint' }, 'You can already include them in expenses before they join.'));
}
function activityTab() {
  return [h('h2', { class: 'section' }, 'What happened'), h('ul', { class: 'list' }, state.group.activity.map((a) => h('li', { class: 'item' },
    h('span', { class: 'grow' }, h('span', {}, `${a.actor} ${a.text}`), h('br'),
      h('span', { class: 'small muted' }, new Date(a.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }))))))];
}

// ---------- adding by voice ----------
// Does this sound like a whole sentence, or is the person still thinking?
const TRAILS_OFF = /\b(for|with|and|or|paid|split|by|between|among|except|without|to|from|of|the|a|rupees|rs|hundred and|gave|got|ko|se|ne|ke)$/i;
function soundsFinished(words) {
  if (TRAILS_OFF.test(words)) return false;
  const draft = parseExpense(words, activeMembers(), state.group.me);
  return !!(draft.amount && draft.description);
}
function voiceSheet() {
  listenSheet({
    title: 'Say an expense', example: '358 split for Zomato order', tip: 'Try “Amit paid 1200 for dinner with Priya”.', finished: soundsFinished,
    use: (words) => expenseSheet(null, parseExpense(words, activeMembers(), state.group.me), words),
  });
}
// person is the one whose khata page is open, if any.
function khataVoiceSheet(person) {
  const people = khataPeople(person), read = (words) => parseKhata(words, people, person?.id);
  const name = (person || people[0])?.name.split(' ')[0] || 'Ramesh';
  listenSheet({
    title: 'Say an entry', example: `Gave ${name} 500 for petrol`,
    tip: person ? 'Try “gave 500 for petrol” or “got 200 back”.' : `Try “gave ${name} 500 for petrol” or “${name} se 200 liye”.`,
    finished: (words) => {
      const d = read(words);
      return !TRAILS_OFF.test(words) && !!d.amount && d.gave !== null && !!(d.personId || d.newName);
    },
    use: (words) => heardEntrySheet(read(words), words, person, people),
  });
}
function listenSheet({ title, example, tip: hint, finished, use: open }) {
  let session = null;
  const said = h('div', { class: 'said idle', 'aria-live': 'polite' }, '');
  const mic = h('button', { type: 'button', class: 'mic' }, micIcon());
  const done = h('button', { type: 'button', class: 'btn main wide', onclick: () => session?.done() }, 'Done');
  const tip = h('p', { class: 'hint' });
  const input = h('input', { type: 'text', 'aria-label': 'Type it instead', placeholder: example, maxlength: 200, autocomplete: 'off' });
  const typing = h('form', { onsubmit: (e) => { e.preventDefault(); if (input.value.trim()) use(input.value.trim()); } }, input, h('button', { class: 'btn', type: 'submit' }, 'Use'));
  const show = (message, idle) => { said.textContent = message; said.classList.toggle('idle', idle); };
  const use = (words) => {
    s.dismiss();
    open(words);
  };
  const setListening = (on) => {
    mic.classList.toggle('on', on);
    mic.setAttribute('aria-label', on ? 'Done speaking' : 'Start listening');
    done.hidden = true;
    typing.hidden = on;
    tip.textContent = on ? 'Take your time. Pauses are fine.' : `${hint}${isApple ? ' You can also tap the box and use the mic on your keyboard.' : ''}`;
  };
  const begin = () => {
    show('Listening…', true);
    setListening(true);
    session = listen({
      words: (words) => { show(words, false); done.hidden = false; },
      final: use,
      error: (message) => { setListening(false); show(message, true); },
      finished,
    });
  };
  mic.addEventListener('click', () => (mic.classList.contains('on') ? session.done() : begin()));
  const s = openSheet(title, h('div', { class: 'voice' }, said, mic, tip, done, typing));
  s.addEventListener('close', () => session?.cancel());
  if (voiceSupported) begin();
  else { setListening(false); show('This browser cannot listen. Type it below, or use Chrome or the Android app.', true); }
}

// ---------- adding and editing ----------
// An amount box that also takes sums. onchange runs after every edit.
function sumField(amount, onchange = () => {}) {
  const amountInput = h('input', { type: 'text', name: 'amount', inputmode: 'decimal', autocomplete: 'off', placeholder: '0', 'aria-label': 'Amount in rupees', value: amount ? toInput(amount) : '', oninput: () => changed() });
  // Phone number pads have no + or −, so offer them here. They go in where the cursor is.
  const insert = (sign) => {
    const [from, to] = [amountInput.selectionStart, amountInput.selectionEnd];
    const before = amountInput.value.slice(0, from).replace(/[-+×÷\s]+$/, '');
    if (!before) return;
    amountInput.value = before + sign + amountInput.value.slice(to).replace(/^[-+×÷\s]+/, '');
    amountInput.focus();
    amountInput.setSelectionRange(before.length + 1, before.length + 1);
    changed();
  };
  const signs = h('div', { class: 'signs', role: 'group', 'aria-label': 'Calculate the amount' }, [['+', 'Add'], ['−', 'Subtract'], ['×', 'Multiply'], ['÷', 'Divide']].map(([sign, label]) =>
    h('button', { type: 'button', 'aria-label': label, onpointerdown: (e) => e.preventDefault(), onclick: () => insert(sign === '−' ? '-' : sign) }, sign)));
  const result = h('p', { class: 'result num', 'aria-live': 'polite', hidden: true });
  const changed = () => {
    const typed = amountInput.value, sum = isSum(typed), answer = calculate(typed.replace(/[-+*/×÷−\s]+$/, ''));
    amountInput.classList.toggle('long', typed.length > 10);
    result.hidden = !sum;
    result.textContent = answer ? `= ${rupees(answer)}` : 'Check this sum';
    onchange();
  };
  return { input: amountInput, parts: [h('div', { class: 'amount' }, h('span', { 'aria-hidden': 'true' }, '₹'), amountInput), signs, result] };
}
function sumValue(typed) {
  return calculate(typed) || (() => { throw new Error(isSum(typed) ? 'Finish or correct the sum in the amount' : 'Enter an amount'); })();
}

function expenseSheet(existing, draft, heard) {
  const g = state.group, id = existing?.id || crypto.randomUUID();
  // When editing, keep people who have since left if they are part of this expense.
  const people = g.members.filter((m) => m.active || existing?.shares.some((s) => s.memberId === m.id) || existing?.paidBy === m.id);
  const included = new Set(existing ? existing.shares.map((s) => s.memberId) : draft?.memberIds || people.map((m) => m.id));
  const total0 = existing?.amount || draft?.amount || 0;
  const isEqual = !existing || splitEqually(existing.amount, existing.shares.map((s) => s.memberId))
    .every((s) => Math.abs(s.amount - existing.shares.find((x) => x.memberId === s.memberId).amount) <= 1);
  let mode = isEqual ? 'equal' : 'exact';
  const exact = new Map(existing?.shares.map((s) => [s.memberId, toInput(s.amount)]) || []);

  const { input: amountInput, parts: amountParts } = sumField(total0, () => update());
  const list = h('ul', { class: 'people' });
  const status = h('p', { class: 'hint', 'aria-live': 'polite' });
  const modes = h('div', { class: 'seg', role: 'group', 'aria-label': 'How to split' }, [['equal', 'Equally'], ['exact', 'Exact amounts']].map(([value, label]) =>
    h('button', { type: 'button', 'data-mode': value, onclick: () => {
      if (mode === value) return;
      mode = value;
      if (mode === 'exact') { exact.clear(); equalShares().forEach((s) => exact.set(s.memberId, toInput(s.amount))); }
      draw();
    } }, label)));
  const ids = () => people.filter((m) => included.has(m.id)).map((m) => m.id);
  const equalShares = () => (ids().length ? splitEqually(calculate(amountInput.value) || 0, ids()) : []);
  const exactShares = () => people.map((m) => ({ memberId: m.id, amount: calculate(exact.get(m.id) || '0') })).filter((s) => s.amount !== 0);
  const cells = new Map();

  function draw() {
    modes.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    cells.clear();
    list.replaceChildren(...people.map((m) => {
      if (mode === 'exact') {
        return h('li', {}, h('label', {}, h('span', { class: 'grow' }, nameOf(m.id)),
          h('input', { type: 'text', inputmode: 'decimal', placeholder: '0', value: exact.get(m.id) || '', oninput: (e) => { exact.set(m.id, e.target.value); update(); } })));
      }
      const cell = h('span', { class: 'num' });
      cells.set(m.id, cell);
      return h('li', {}, h('label', {},
        h('input', { type: 'checkbox', checked: included.has(m.id), onchange: (e) => { e.target.checked ? included.add(m.id) : included.delete(m.id); update(); } }),
        h('span', { class: 'grow' }, nameOf(m.id)), cell));
    }));
    update();
  }
  function update() {
    const total = calculate(amountInput.value) || 0;
    if (mode === 'equal') {
      const shares = new Map(equalShares().map((s) => [s.memberId, s.amount]));
      cells.forEach((cell, mid) => { cell.textContent = shares.has(mid) ? rupees(shares.get(mid)) : ''; });
      status.textContent = included.size ? '' : 'Choose at least one person.';
    } else {
      const left = total - exactShares().reduce((n, s) => n + (s.amount || 0), 0);
      status.textContent = left === 0 ? 'Adds up to the total.' : left > 0 ? `${rupees(left)} left to assign.` : `${rupees(left)} over the total.`;
    }
  }

  const s = openSheet(existing ? 'Edit expense' : 'New expense',
    heard && h('p', { class: 'heard' }, h('span', { class: 'muted' }, 'Heard: '), `“${heard}”`),
    heard && h('button', { class: 'link', type: 'button', onclick: () => { s.dismiss(); voiceSheet(); } }, 'Not right? Say it again'),
    draft?.warnings.length ? h('ul', { class: 'warn', role: 'alert' }, draft.warnings.map((w) => h('li', {}, w))) : null,
    form({
      fields: [
        amountParts,
        field('What was it for?', { name: 'description', maxlength: 100, autocomplete: 'off', value: existing?.description || draft?.description || '' }),
        h('div', { class: 'two' },
          h('label', {}, 'Paid by', h('select', { name: 'paidBy' }, people.map((m) => h('option', { value: m.id, selected: m.id === (existing?.paidBy || draft?.paidBy || g.me) }, nameOf(m.id))))),
          field('Date', { name: 'date', type: 'date', value: existing?.date || today(draft?.daysAgo) })),
        h('div', { class: 'field' }, 'Split', modes), list, status,
      ],
      label: existing ? 'Save changes' : 'Add expense',
      submit: async (v) => {
        const amount = sumValue(v.amount);
        if (!v.description.trim()) throw new Error('Say what it was for');
        const shares = mode === 'equal' ? equalShares() : exactShares();
        if (shares.some((x) => x.amount === null)) throw new Error('Check the amounts for each person');
        if (!shares.length) throw new Error('Choose at least one person');
        const saved = await api('PUT', `/groups/${g.id}/expenses/${id}`, { isNew: !existing, kind: 'expense', amount, description: v.description, paidBy: v.paidBy, date: v.date, shares });
        s.dismiss();
        state.tab = 'expenses';
        showGroup(saved.group);
        toast(existing ? 'Changes saved' : `Added ${rupees(amount)} for ${v.description.trim()}`);
        const entry = !existing && saved.group.expenses.find((x) => x.id === id);
        if (entry && othersIn(entry).some((m) => m.contact)) sendSheet(entry, 'Let them know?');
      },
    }));
  draw();
  if (!existing && !draft) amountInput.focus();
}

// ---------- loading ----------
let shown = '', newest = 0;
const openContact = () => location.hash.match(/^#k=([0-9a-f-]{36})$/)?.[1];
const openGroup = () => location.hash.match(/^#g=([0-9a-f-]{36})$/)?.[1];
function showGroup(group) {
  newest++; // anything still loading is now out of date
  if (openGroup() !== group.id) return;
  state.homeTab = 'groups';
  state.contact = null;
  state.group = group;
  renderGroup();
}
function showContact(contact) {
  newest++;
  if (openContact() !== contact.id) return;
  state.homeTab = 'khata';
  state.group = null;
  state.contact = contact;
  renderContact();
}
// quiet: a background check, which must never cover newer data or interrupt a form.
async function refresh({ quiet = false } = {}) {
  const id = openGroup(), person = openContact(), turn = quiet ? newest : ++newest;
  const since = quiet && id && state.group?.id === id ? `?since=${state.group.version}` : '';
  const data = await api('GET', id ? `/groups/${id}${since}` : person ? `/contacts/${person}` : '/home');
  if (turn !== newest || openGroup() !== id || openContact() !== person || data.same) return;
  if (quiet && document.querySelector('dialog[open]')) return;
  if (id) return showGroup(data);
  if (person) {
    if (!quiet || JSON.stringify(data) !== JSON.stringify(state.contact)) showContact(data);
    return;
  }
  const now = JSON.stringify(data);
  if (quiet && now === shown) return;
  shown = now;
  state.group = state.contact = null;
  state.home = data;
  renderHome();
}
async function start() {
  shown = '';
  try {
    state.home = await api('GET', '/home');
    await refresh();
  } catch (e) {
    if (e.status === 401) return state.invite || state.setup ? registerPage() : loginPage();
    if (e.status === 404 && location.hash) { history.replaceState(null, '', '/'); return start(); }
    return authPage('Cannot connect', e.message, h('div', { class: 'row-btns' }, button('Try again', start, 'btn main')));
  }
  if (state.invite) {
    const token = state.invite;
    state.invite = null;
    await acceptInvite(token).catch((e) => toast(e.message));
  }
  remindToUpdate();
}
function readLink() {
  const setup = location.hash.match(/^#setup=([\w-]+)$/)?.[1], invite = inviteToken(location.hash);
  if (!setup && !invite) return false;
  Object.assign(state, { setup: setup || null, invite });
  history.replaceState(null, '', '/'); // keep one-time links out of the history
  return true;
}
window.addEventListener('hashchange', async () => {
  if (readLink()) return start();
  if (!state.home) return;
  if (!location.hash) state.tab = 'expenses';
  window.scrollTo(0, 0);
  const found = foundEntry;
  foundEntry = null;
  try {
    await refresh();
    if (found) openFound(found);
  } catch (e) {
    if (e.status === 404) history.replaceState(null, '', '/'), await refresh().catch(() => {});
    toast(e.message);
  }
});
// An open group checks for other people's entries every 5 seconds; the home page every 20.
let lastPoll = 0;
const poll = () => {
  if (!state.home || document.hidden || (openContact() && !state.contact?.shared) || document.querySelector('dialog[open]')) return;
  lastPoll = Date.now();
  refresh({ quiet: true }).catch(() => {});
};
document.addEventListener('visibilitychange', () => { poll(); remindToUpdate(); });
setInterval(() => { if (openGroup() || Date.now() - lastPoll > 19_000) poll(); }, 5000);

readLink();
start();

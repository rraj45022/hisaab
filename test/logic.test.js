import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { UPGRADES } from '../src/schema.js';
import { upiLink } from '../public/upi.js';
import { billMessage, emailLink, whatsappLink } from '../public/message.js';
import { parseExpense, parseKhata } from '../public/parse.js';
import { calculate, toPaise, splitEqually, suggestPayments } from '../public/money.js';
import { normalizeIdentifier } from '../public/identity.js';
import { matcher, searchable } from '../public/search.js';
import { byCategory, categoryOf } from '../public/categories.js';
import { inPeriod, byMonth, byLabel, groupSummary } from '../public/summary.js';

const members = ['Rahul', 'Amit Kumar', 'Priya', 'Pooja'].map((name) => ({ id: name[0] + name[1], name }));
const all = ['Ra', 'Am', 'Pr', 'Po'];
const cases = [
  ['358 split for zomato order', 35800, 'Zomato order', 'Ra', all],
  ['358 split for Zomato order', 35800, 'Zomato order', 'Ra', all],
  ['split 358 for zomato order', 35800, 'Zomato order', 'Ra', all],
  ['add ₹1,250.50 for groceries', 125050, 'Groceries', 'Ra', all],
  ['Rs.99 chai', 9900, 'Chai', 'Ra', all],
  ['Amit paid 1200 for dinner with Priya', 120000, 'Dinner', 'Am', ['Ra', 'Am', 'Pr']],
  ['dinner 1200 paid by Amit Kumar', 120000, 'Dinner', 'Am', all],
  ['split 900 for cab between everyone except puja', 90000, 'Cab', 'Ra', ['Ra', 'Am', 'Pr']],
  ['split 600 between Amit and Priya for petrol', 60000, 'Petrol', 'Ra', ['Am', 'Pr']],
  ['600 rupees movie tickets with amit and priya', 60000, 'Movie tickets', 'Ra', ['Ra', 'Am', 'Pr']],
  ['200 each for lunch', 80000, 'Lunch', 'Ra', all],
  ['three hundred fifty eight for zomato order', 35800, 'Zomato order', 'Ra', all],
  ['three fifty for pizza', 35000, 'Pizza', 'Ra', all],
  ['two thousand five hundred for hotel', 250000, 'Hotel', 'Ra', all],
  ['one thousand two hundred and fifty rent', 125000, 'Rent', 'Ra', all],
  ['1.5k for party', 150000, 'Party', 'Ra', all],
  ['split for 2 pizzas 640', 64000, '2 pizzas', 'Ra', all],
  ['358 zomato ka split karo', 35800, 'Zomato', 'Ra', all],
  ['Amit ne 500 diye petrol ke liye', 50000, 'Petrol', 'Am', all],
  ['300 for chicken with rice', 30000, 'Chicken with rice', 'Ra', all],
  ['I paid 450 for auto', 45000, 'Auto', 'Ra', all],
  ['500 rupees and 50 paise for milk', 50050, 'Milk', 'Ra', all],
  ['200 plus 150 for groceries', 35000, 'Groceries', 'Ra', all],
  ['200 + 150 + 50.50 for groceries', 40050, 'Groceries', 'Ra', all],
  ['500 rupees minus 120 rupees for dinner', 38000, 'Dinner', 'Ra', all],
  ['two hundred plus fifty for tea with Amit and Priya', 25000, 'Tea', 'Ra', ['Ra', 'Am', 'Pr']],
  ['birthday gift for mom 500', 50000, 'Birthday gift for mom', 'Ra', all],
];
for (const [text, amount, description, paidBy, ids] of cases) {
  test(`understands: ${text}`, () => {
    const r = parseExpense(text, members, 'Ra');
    assert.deepEqual([r.amount, r.description, r.paidBy, r.memberIds], [amount, description, paidBy, ids]);
    assert.deepEqual(r.warnings, []);
  });
}
test('warns instead of guessing', () => {
  assert.match(parseExpense('zomato order', members, 'Ra').warnings[0], /No amount/);
  assert.match(parseExpense('500 for cab with Rohan', members, 'Ra').warnings[0], /Rohan/);
  assert.match(parseExpense('Rohan paid 500 for cab', members, 'Ra').warnings[0], /Rohan/);
  const twins = [...members, { id: 'A2', name: 'Amit Shah' }];
  assert.match(parseExpense('500 for cab with Amit', twins, 'Ra').warnings[0], /More than one/);
  assert.equal(parseExpense('Amit Shah paid 500', twins, 'Ra').paidBy, 'A2');
  assert.equal(parseExpense('kal ki party 900 yesterday', members, 'Ra').daysAgo, 1);
  parseExpense('', members, 'Ra'); parseExpense('with', members, 'Ra'); parseExpense('paid by', members, 'Ra');
});
test('money', () => {
  assert.equal(toPaise('1,250.5'), 125050);
  assert.equal(toPaise('0.07'), 7);
  for (const bad of ['', 'abc', '1.234', '-5', '.']) assert.equal(toPaise(bad), null);
  const s = splitEqually(10000, ['a', 'b', 'c']);
  assert.deepEqual(s.map((x) => x.amount), [3334, 3333, 3333]);
  const pays = suggestPayments([{ id: 'a', net: 500 }, { id: 'b', net: -200 }, { id: 'c', net: -300 }]);
  assert.deepEqual(pays, [{ from: 'c', to: 'a', amount: 300 }, { from: 'b', to: 'a', amount: 200 }]);
});
test('identifiers', () => {
  for (const p of ['9876543210', '+91 98765 43210', '09876543210', '91-9876543210']) assert.equal(normalizeIdentifier(p), '+919876543210');
  assert.equal(normalizeIdentifier(' A@B.com '), 'a@b.com');
  for (const bad of ['12345', 'a@b', '', null, '1234567890']) assert.equal(normalizeIdentifier(bad), null);
});
test('the update check knows about the current Android version', () => {
  const gradle = readFileSync('android/app/build.gradle', 'utf8'), latest = JSON.parse(readFileSync('public/version.json', 'utf8'));
  assert.equal(latest.code, Number(gradle.match(/versionCode (\d+)/)[1]));
  assert.equal(latest.name, gradle.match(/versionName '([^']+)'/)[1]);
});
test('sums in the amount', () => {
  const right = { 358: 35800, '120+80-20': 18000, '120 + 80.50': 20050, '0.1+0.2': 30, '3×45+10': 14500, '100-2*30': 4000, '1,000÷3': 33333, '10−4': 600, '100/4/5': 500, '5-5': 0 };
  for (const [sum, paise] of Object.entries(right)) assert.equal(calculate(sum), paise, sum);
  for (const bad of ['', '120+', '+5', '5++5', '5/0', '5-10', 'abc', '1+a', '1.234+1', '2(3)']) assert.equal(calculate(bad), null, bad);
});
test('bill messages', () => {
  const nameOf = (id) => members.find((m) => m.id === id).name, base = { groupName: 'Flat', nameOf, date: '1 January', link: 'L' };
  const entry = { kind: 'expense', description: 'Tea & snacks', amount: 9000, paidBy: 'Ra', shares: [{ memberId: 'Ra', amount: 4500 }, { memberId: 'Pr', amount: 4500 }] };
  const one = billMessage({ ...base, entry, personId: 'Pr' });
  assert.equal(one, 'Hi Priya,\nTea & snacks: ₹90\nPaid by Rahul on 1 January (Flat)\nYour share: ₹45\n\nSee it on Hisaab: L');
  assert.match(billMessage({ ...base, entry }), /Rahul: ₹45\nPriya: ₹45/);
  const paid = { kind: 'settlement', amount: 4500, paidBy: 'Pr', shares: [{ memberId: 'Ra', amount: 4500 }] };
  assert.match(billMessage({ ...base, entry: paid, personId: 'Ra' }), /Priya paid you ₹45/);
  assert.match(billMessage({ ...base, entry: paid, personId: 'Pr' }), /You paid Rahul ₹45/);
  const wa = new URL(whatsappLink('+919876543210', one));
  assert.equal(wa.pathname, '/919876543210');
  assert.equal(wa.searchParams.get('text'), one);
  const mail = new URL(emailLink('a?cc=x@b.com', 'Tea & snacks', one));
  assert.equal(mail.searchParams.get('subject'), 'Tea & snacks');
  assert.equal(mail.searchParams.get('cc'), null);
});
test('UPI links', () => {
  const link = upiLink({ upi: 'amit.k@okaxis', name: 'Amit & Co', amount: 16133, note: 'Hisaab Flat #302&am=1' });
  assert.equal(link, 'upi://pay?pa=amit.k@okaxis&pn=Amit%20Co&am=161.33&cu=INR&tn=Hisaab%20Flat%20302%20am%201');
});
test('the server can create every table added after the first release', () => {
  const sql = ['0002_upi', '0003_khata', '0004_shared_khata'].map((f) => readFileSync(`migrations/${f}.sql`, 'utf8')).join('\n').replace(/--.*$/gm, '');
  assert.deepEqual(UPGRADES, sql.split(';').map((q) => q.replace(/\s+/g, ' ').trim()).filter(Boolean).map((q) => q.replace(/\b(contacts|khata|upi_ids) \(/, '$1 (')));
});
test('spoken khata entries', () => {
  const people = [{ id: 'R', name: 'Ramesh Kumar' }, { id: 'S', name: 'Suresh' }, { id: 'A', name: 'Anil Sharma' }, { id: 'P', name: 'Petrol Pump' }];
  const G = true, T = false;
  for (const [text, amount, person, gave, note = '', daysAgo = 0] of [
    ['gave Ramesh 500 for petrol', 500, 'R', G, 'Petrol'],
    ['I gave 500 to Ramesh', 500, 'R', G],
    ['Ramesh gave me 500', 500, 'R', T],
    ['Ramesh gave 500 for rent', 500, 'R', T, 'Rent'],
    ['got ₹1,200 from Suresh yesterday', 1200, 'S', T, '', 1],
    ['Suresh took 300 from me for auto fare', 300, 'S', G, 'Auto fare'],
    ['took 300 from Suresh', 300, 'S', T],
    ['Ramesh borrowed 2000', 2000, 'R', G],
    ['borrowed 2000 from Ramesh', 2000, 'R', T],
    ['lent Suresh two thousand for school fees', 2000, 'S', G, 'School fees'],
    ['Suresh returned 400', 400, 'S', T],
    ['returned 400 to Suresh', 400, 'S', G],
    ['I owe Ramesh 250 for lunch', 250, 'R', T, 'Lunch'],
    ['Ramesh owes me 250', 250, 'R', G],
    ['paid 700 to Sharma ji', 700, 'A', G, 'Ji'],
    ['gave 500 for petrol to Ramesh', 500, 'R', G, 'Petrol'],
    ['received 500 from Ramesh Kumar', 500, 'R', T],
    ['500 paid by Ramesh', 500, 'R', T],
    ['Ramesh ko 500 diye', 500, 'R', G],
    ['maine Ramesh ko petrol ke liye 500 rupaye diye', 500, 'R', G, 'Petrol'],
    ['Suresh se 300 liye', 300, 'S', T],
    ['Suresh ne 300 liye', 300, 'S', G],
    ['Suresh ne 300 diye', 300, 'S', T],
    ['Ramesh ne 500 wapas kiye', 500, 'R', T],
    ['mujhe Suresh se 300 mile', 300, 'S', T],
    ['Suresh ne mujhse kal 300 liye', 300, 'S', G, '', 1],
    ['Ramesh ko 500 dene hain', 500, 'R', T],
    ['Ramesh se 500 lene hain', 500, 'R', G],
    ['Ramesh 500', 500, 'R', null],
    ['Ramesh 500 diye', 500, 'R', null],
    ['gave Ramesh 500 and got 200 back', 500, 'R', null],
    ['need to pay Ramesh 500', 500, 'R', null],
  ]) {
    const r = parseKhata(text, people);
    const want = { amount: amount * 100, person, gave, daysAgo }, got = { amount: r.amount, person: r.personId, gave: r.gave, daysAgo: r.daysAgo };
    if (gave !== null) { want.note = note; got.note = r.note; assert.deepEqual(r.warnings, [], text); } else assert.ok(r.warnings.length, text);
    assert.deepEqual(got, want, text);
  }
  // On someone's page the name can be left out
  for (const [text, gave] of [['gave 500 for petrol', G], ['got 200 back', T], ['he gave me 500', T], ['she took 500', G], ['gave him 500', G],
    ['usne 500 diye', T], ['usko 500 diye', G], ['usse 500 liye', T], ['500 diye', G], ['returned 500', null]]) {
    const r = parseKhata(text, people, 'R');
    assert.deepEqual([r.personId, r.gave], ['R', gave], text);
  }
  assert.match(parseKhata('gave Suresh 500', people, 'R').warnings[0], /Suresh/);
  // New, similar and repeated names are never guessed silently
  let r = parseKhata('gave 500 to Mohan Lal for tiles', people);
  assert.deepEqual([r.personId, r.newName, r.gave, r.note], [null, 'Mohan Lal', G, 'Tiles']);
  assert.equal(parseKhata('mohan ko 500 diye', people).newName, 'mohan');
  r = parseKhata('gave Ramesh Patil 500', people);
  assert.deepEqual([r.personId, r.newName, r.similar], [null, 'Ramesh Patil', true]);
  r = parseKhata('gave Ramesh 500', [...people, { id: 'R2', name: 'Ramesh Patil' }]);
  assert.deepEqual([r.personId, r.newName], [null, '']);
  for (const text of ['', 'to', 'ko', 'gave', 'from me', 'owes', '500']) assert.ok(parseKhata(text, people).warnings.length, text);
});
test('a reason is not mistaken for a person', () => {
  const people = [{ id: 'R', name: 'Ramesh' }, { id: 'P', name: 'Petrol Pump' }];
  assert.match(parseKhata('gave 500 for petrol', people).warnings[0], /check that this is for Petrol Pump/);
  const r = parseKhata('gave 500 for petrol', people, 'R');
  assert.deepEqual([r.personId, r.note, r.warnings], ['R', 'Petrol', []]);
});

test('search finds entries by words, amount and date', () => {
  const item = searchable({ words: ['Zomato order', 'Flat 302', 'Amit Kumar', 'Café'], amount: -125050, date: '2026-01-12' });
  for (const q of ['zom', 'ZOMATO amit', 'order zomato', 'cafe', '302', '1250', '1,250', '₹1,250.50', '₹ 1250', 'rs 1250.5', 'Rs. 1,250', '1250.', '12 jan', 'January 2026', '12th', '12/1', '12/01/26', '12-01-2026', 'zomato 1250 jan']) {
    assert.ok(matcher(q)(item), q);
  }
  for (const q of ['swiggy', 'zomato swiggy', '125', '1250.51', '13 jan', 'feb', '2025', '12/2', '12/1/25', '1250th']) assert.ok(!matcher(q)(item), q);
  for (const q of ['', '  ', ',']) assert.equal(matcher(q), null);
  const group = searchable({ words: ['Goa trip'] });
  assert.ok(matcher('goa')(group) && !matcher('12')(group) && !matcher('jan')(group));
  assert.ok(matcher('रमेश')(searchable({ words: ['रमेश को'] })));
});

test('summary periods follow the calendar, also across a new year', () => {
  const dates = ['2025-12-31', '2026-01-01', '2026-12-31', '2027-01-02'].map((date) => ({ date }));
  const pick = (period) => dates.filter(inPeriod(period, '2027-01-15')).map((e) => e.date);
  assert.deepEqual(pick('all').length, 4);
  assert.deepEqual(pick('month'), ['2027-01-02']);
  assert.deepEqual(pick('last'), ['2026-12-31']);
  assert.deepEqual(pick('year'), ['2027-01-02']);
});
test('summary adds up months and items', () => {
  const e = (date, amount, label = 'x') => ({ date, amount, label });
  assert.deepEqual(byMonth([e('2027-01-02', 5), e('2026-11-30', 1), e('2026-11-01', 2)]), [{ month: '2026-11', amount: 3 }, { month: '2026-12', amount: 0 }, { month: '2027-01', amount: 5 }]);
  assert.equal(byMonth([e('2020-01-01', 1), e('2026-01-01', 1)]).length, 12);
  assert.deepEqual(byMonth([]), []);
  const items = byLabel([e('', 5, 'Milk'), e('', 4, 'milk '), ...[8, 7, 6, 3, 2, 1].map((n) => e('', n, `i${n}`))]);
  assert.deepEqual(items.top[0], { label: 'Milk', amount: 9, count: 2 });
  assert.deepEqual([items.top.length, items.rest], [5, { amount: 3, count: 2 }]);
});
test('a group summary leaves out settling up, and a person counts only for their share', () => {
  const list = [
    { kind: 'expense', description: 'Rent', date: '2026-01-01', amount: 300, paidBy: 'a', shares: [{ memberId: 'a', amount: 100 }, { memberId: 'b', amount: 200 }] },
    { kind: 'expense', description: 'Tea', date: '2026-01-02', amount: 50, paidBy: 'b', shares: [{ memberId: 'a', amount: 50 }] },
    { kind: 'settlement', description: 'Payment', date: '2026-01-03', amount: 200, paidBy: 'b', shares: [{ memberId: 'a', amount: 200 }] }];
  const all = groupSummary(list);
  assert.equal(all.total, 350);
  assert.deepEqual(all.people, [{ id: 'b', share: 200, paid: 50 }, { id: 'a', share: 150, paid: 300 }]);
  const b = groupSummary(list, 'b');
  assert.deepEqual([b.total, b.entries.map((x) => x.label)], [200, ['Rent']]);
});

test('categories are guessed from the words of an entry', () => {
  const cases = {
    Food: ['Zomato order', 'Dinner bill', 'Snacks', '2 pizzas', 'Domino’s', 'Café', 'Uber Eats', 'Bill for lunch', 'Ice cream', 'Chicken with rice', 'Dinner at airport'],
    Groceries: ['Groceries', 'Milk', 'sabzi', 'Swiggy Instamart', 'D-Mart', 'Vegetables', 'Eggs'],
    Travel: ['Cab to airport', 'Petrol', 'Train tickets', 'Hotel', 'Rent a car', 'Ola', 'Metro recharge', 'Uber', 'Buses', 'Cab to restaurant'],
    Bills: ['Electricity bill', 'Wifi', 'Jio recharge', 'Gas', 'Bill'],
    Home: ['Rent', 'Room rent', 'Maid', 'House help'],
    Shopping: ['Amazon order', 'Shoes', 'Dresses'],
    Health: ['Medicines', 'doctor fees'],
    Fun: ['Movie tickets', 'Amazon Prime', 'Netflix'],
    Gifts: ['Birthday gift for mom'],
    Education: ['School fees', 'Books'],
    Other: ['Loan', 'No note', 'Steamer', 'Carpet', '500', 'Ramesh', ''],
  };
  for (const [category, labels] of Object.entries(cases)) for (const label of labels) assert.equal(categoryOf(label), category, label);
  const groups = byCategory([['Loan', 900], ['Milk', 100], ['Cab', 300], ['bread', 50]].map(([label, amount]) => ({ label, amount })));
  assert.deepEqual(groups.map((g) => [g.category, g.amount, g.entries.length]), [['Travel', 300, 1], ['Groceries', 150, 2], ['Other', 900, 1]]);
});

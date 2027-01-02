// Totals for the summary screens. Amounts are whole paise, dates are YYYY-MM-DD.
export const PERIODS = { all: 'All time', month: 'This month', last: 'Last month', year: 'This year' };
const MAX_MONTHS = 12, MAX_ITEMS = 5;

const nextMonth = (month, step = 1) => {
  const [y, m] = month.split('-').map(Number), n = y * 12 + m - 1 + step;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
};
export function inPeriod(period, today) {
  const month = today.slice(0, 7), start = { month, last: nextMonth(month, -1), year: month.slice(0, 4) }[period] || '';
  return (entry) => entry.date.startsWith(start);
}
// One total per month, oldest first. Quiet months in between count as zero; only the latest 12 are kept.
export function byMonth(entries) {
  const totals = new Map();
  for (const e of entries) totals.set(e.date.slice(0, 7), (totals.get(e.date.slice(0, 7)) || 0) + e.amount);
  const months = [...totals.keys()].sort(), list = [];
  for (let m = months.at(-1); m >= months[0] && list.length < MAX_MONTHS; m = nextMonth(m, -1)) list.unshift({ month: m, amount: totals.get(m) || 0 });
  return list;
}
// Adds up entries with the same words, biggest first. Everything past the top few becomes one line.
export function byLabel(entries) {
  const groups = new Map();
  for (const e of entries) {
    const key = e.label.trim().toLowerCase(), g = groups.get(key) || { label: e.label.trim(), amount: 0, count: 0 };
    g.amount += e.amount;
    g.count++;
    groups.set(key, g);
  }
  const all = [...groups.values()].sort((a, b) => b.amount - a.amount || (a.label < b.label ? -1 : 1));
  if (all.length <= MAX_ITEMS + 1) return { top: all, rest: null };
  const rest = all.slice(MAX_ITEMS);
  return { top: all.slice(0, MAX_ITEMS), rest: { amount: rest.reduce((n, g) => n + g.amount, 0), count: rest.reduce((n, g) => n + g.count, 0) } };
}
// Spending in a group. With a person, each expense counts only for their share of it.
// Payments to settle up move money between people, so they are not spending.
export function groupSummary(expenses, personId) {
  const spent = expenses.filter((e) => e.kind === 'expense'), people = new Map();
  const add = (id, what, amount) => {
    const p = people.get(id) || { id, share: 0, paid: 0 };
    p[what] += amount;
    people.set(id, p);
  };
  for (const e of spent) {
    add(e.paidBy, 'paid', e.amount);
    for (const s of e.shares) add(s.memberId, 'share', s.amount);
  }
  const entries = spent.map((e) => ({ date: e.date, label: e.description, amount: personId ? e.shares.find((s) => s.memberId === personId)?.amount || 0 : e.amount })).filter((e) => e.amount);
  return { total: entries.reduce((n, e) => n + e.amount, 0), entries, people: [...people.values()].sort((a, b) => b.share - a.share || b.paid - a.paid) };
}

// All amounts are whole paise.
export function toPaise(input) {
  const s = String(input).replace(/[₹,\s]/g, '');
  if (!/^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(s)) return null;
  const [whole, part = ''] = s.split('.');
  return Number(whole || 0) * 100 + Number(part.padEnd(2, '0'));
}
// Works out sums such as "120 + 80.50 - 20" or "3 × 45". × and ÷ go first, as on paper.
// Returns whole paise, or null if it is not a finished, valid sum.
export const isSum = (input) => /\d\s*[-+*/×÷−x]/i.test(input);
export function calculate(input) {
  const s = String(input).replace(/[₹,\s]/g, '').replace(/[×x]/gi, '*').replace(/÷/g, '/').replace(/[−–]/g, '-');
  const parts = s.split(/([-+*/])/);
  const numbers = parts.filter((_, i) => i % 2 === 0).map(toPaise);
  if (numbers.includes(null)) return null;
  const terms = [numbers[0]];
  for (let i = 1; i < numbers.length; i++) {
    const op = parts[2 * i - 1], n = numbers[i];
    if (op === '+') terms.push(n);
    else if (op === '-') terms.push(-n);
    else if (op === '*') terms.push(terms.pop() * n / 100);
    else if (n === 0) return null;
    else terms.push(terms.pop() * 100 / n);
  }
  const total = Math.round(terms.reduce((a, b) => a + b, 0));
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
}
export const toInput = (paise) => (paise % 100 ? (paise / 100).toFixed(2) : String(paise / 100));
export const rupees = (paise) =>
  `₹${(Math.abs(paise) / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

// Splits evenly; any leftover paise go one each to the first people.
export function splitEqually(amount, memberIds) {
  const base = Math.floor(amount / memberIds.length), extra = amount % memberIds.length;
  return memberIds.map((memberId, i) => ({ memberId, amount: base + (i < extra ? 1 : 0) }));
}

// Turns balances into a short list of payments: the biggest debtor pays the biggest creditor.
export function suggestPayments(members) {
  const left = members.map((m) => ({ id: m.id, net: m.net }));
  const payments = [];
  for (;;) {
    left.sort((a, b) => a.net - b.net || (a.id < b.id ? -1 : 1));
    const from = left[0], to = left.at(-1);
    if (!from || from.net >= 0 || to.net <= 0) return payments;
    const amount = Math.min(-from.net, to.net);
    payments.push({ from: from.id, to: to.id, amount });
    from.net += amount;
    to.net -= amount;
  }
}

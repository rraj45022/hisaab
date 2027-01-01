// A standard UPI payment link. Phones answer it with their list of UPI apps.
export function upiLink({ upi, name, amount, note }) {
  const clean = (s) => s.replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  const fields = { pa: upi, pn: clean(name), am: (amount / 100).toFixed(2), cu: 'INR', tn: clean(note) };
  return `upi://pay?${Object.entries(fields).map(([k, v]) => `${k}=${encodeURIComponent(v).replace('%40', '@')}`).join('&')}`;
}

// Finds entries by words, amounts and dates. Every word typed has to match something.
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const plain = (s) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').toLowerCase();

function wordTest(word) {
  const inText = (item) => item.text.includes(word);
  const date = word.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?$/);
  if (date) {
    const [d, m, y] = date.slice(1).map(Number);
    return (item) => inText(item) || (item.day === d && item.month === m && (!date[3] || item.year % (y < 100 ? 100 : 10_000) === y));
  }
  const number = word.match(/^(?:₹|rs\.?)?(\d+)(\.\d{0,2})?(st|nd|rd|th)?$/);
  if (number) {
    const [, whole, part, nth] = number, n = Number(whole);
    // "358" also finds ₹358.50, but "358.50" finds only that.
    const amount = (item) => !nth && (part?.length > 1 ? Math.round(Number(whole + part) * 100) === item.paise : Math.floor(item.paise / 100) === n);
    return (item) => inText(item) || amount(item) || (!part && (item.day === n || item.year === n));
  }
  return (item) => inText(item) || (word.length > 2 && item.month && (MONTHS[item.month - 1].startsWith(word) || word === 'sept' && item.month === 9));
}

// words: everything that can be searched as text. amount and date are left out for groups and people.
export function searchable({ words, amount, date }) {
  const [year, month, day] = (date || '').split('-').map(Number);
  return { text: plain(words.filter(Boolean).join(' ')), paise: amount === undefined ? NaN : Math.abs(amount), year, month, day };
}
// Returns a test for searchable items, or null when nothing has been typed.
export function matcher(query) {
  const words = plain(query).replace(/(\d),(?=\d)/g, '$1').replace(/(₹|\brs\.?)\s+(?=\d)/g, '$1').split(/[\s,]+/).filter(Boolean);
  if (!words.length) return null;
  const tests = words.map(wordTest);
  return (item) => tests.every((t) => t(item));
}

// Turns a spoken or typed sentence into a draft expense:
//   "358 split for zomato order"
//   "Amit paid 1200 for dinner with Priya and Neha"
//   "split 900 for cab between everyone except Rohan"
// The result only fills in the form. Nothing is saved until the person confirms.

const UNITS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { hundred: 100, thousand: 1000, k: 1000, lakh: 100000, lakhs: 100000 };
const ME = new Set(['me', 'myself', 'i', 'mine']);
const ALL = new Set(['everyone', 'everybody', 'all', 'us', 'group', 'sab', 'sabhi']);
const JOINERS = new Set(['and', 'or', 'aur', 'of', 'the', 'just', 'only', 'plus', '&']);
// Words that end a list of names.
const STOP = new Set(['for', 'on', 'at', 'in', 'to', 'paid', 'split', 'divide', 'except', 'excluding', 'without', 'with',
  'between', 'among', 'amongst', 'equally', 'yesterday', 'today', 'by', 'each', 'using']);
// Words that are never the start or end of a description.
const FILLER = new Set(['split', 'splits', 'splitting', 'divide', 'divided', 'share', 'add', 'added', 'create', 'new', 'for', 'of', 'on', 'at',
  'in', 'to', 'the', 'a', 'an', 'and', 'is', 'was', 'it', 'by', 'paid', 'pay', 'spent', 'gave', 'has', 'have', 'i', 'we', 'please', 'expense',
  'amount', 'equally', 'equal', 'evenly', 'up', 'hey', 'ok', 'okay', 'rupees', 'rupee', 'rs', 'inr', 'worth', 'total', 'this', 'my',
  'ka', 'ke', 'ki', 'ko', 'ne', 'karo', 'kar', 'do', 'mein', 'me', 'liye', 'diye', 'diya', 'with', 'between', 'among']);
const isRupee = (w) => /^(₹|rs|rupees?|inr|rupaye|rupay)$/.test(w || '');

function tokenize(input) {
  return input
    .replace(/(\d),(?=\d)/g, '$1')
    .replace(/₹/g, ' ₹ ')
    .replace(/(\d)\s*\+\s*(?=(₹|rs\.?)?\s*\d)/gi, '$1 plus ')
    .replace(/(\d)\s+[-−]\s+(?=\d)/g, '$1 minus ')
    .replace(/\b(rs|inr)\.?\s*(?=\d)/gi, ' rs ')
    .replace(/(\d)(k|rs|rupees?)\b/gi, '$1 $2')
    .replace(/['’]s\b/g, '')
    .split(/[\s,;:!?"“”]+/)
    .map((w) => w.replace(/^[.\-]+|[.\-]+$/g, ''))
    .filter(Boolean)
    .map((raw) => ({ raw, w: raw.toLowerCase() }));
}

// Finds every number, written as digits or words, as { start, end, value }.
function findNumbers(t) {
  const found = [];
  for (let i = 0; i < t.length;) {
    let total = 0, part = null, j = i;
    for (; j < t.length; j++) {
      const w = t[j].w;
      if (/^\d+(\.\d+)?$/.test(w)) {
        if (part !== null) break;
        part = Number(w);
      } else if (w in UNITS || w in TENS) {
        const v = UNITS[w] ?? TENS[w];
        // "three fifty" and "one twenty" are how people say 350 and 120.
        if (part === null) part = v;
        else if (part % 100 === 0 && part >= 100) part += v;
        else if (part >= 20 && part < 100 && part % 10 === 0 && v < 10 && v > 0) part += v;
        else if (part > 0 && part < 10 && v >= 10) part = part * 100 + v;
        else if (part >= 100 && part % 10 === 0 && part % 100 !== 0 && v < 10 && v > 0 && w in UNITS && t[j - 1].w in TENS) part += v;
        else break;
      } else if (w in SCALES && (part !== null || w === 'hundred' || w === 'thousand')) {
        if (w === 'hundred') part = (part ?? 1) * 100;
        else { total += (part ?? 1) * SCALES[w]; part = null; }
      } else if (w === 'a' && ['hundred', 'thousand', 'lakh'].includes(t[j + 1]?.w) && part === null && !total) {
        part = 1;
      } else if (w === 'and' && j > i && t[j - 1].w in SCALES && (t[j + 1]?.w in UNITS || t[j + 1]?.w in TENS)) {
        continue;
      } else break;
    }
    if (j > i && (part !== null || total)) {
      found.push({ start: i, end: j, value: total + (part ?? 0) });
      i = j;
    } else i++;
  }
  return found;
}

function findAmount(t) {
  let best = null;
  const numbers = findNumbers(t);
  let last = null;
  for (const n of numbers) {
    const before = isRupee(t[n.start - 1]?.w), after = isRupee(t[n.end]?.w);
    const c = { ...n, money: before || after };
    if (before) c.start--;
    if (after) c.end++;
    // "200 plus 150" is one amount.
    const sign = last && last.end === c.start - 1 && { plus: 1, minus: -1 }[t[last.end].w];
    if (sign && last.value + sign * c.value > 0) {
      c.value = last.value + sign * c.value;
      c.start = last.start;
      c.money ||= last.money;
      if (best === last) best = null;
    }
    last = c;
    if (!best || (c.money && !best.money) || (c.money === best.money && c.value > best.value)) best = c;
  }
  if (!best) return null;
  let paise = Math.round(best.value * 100);
  const next = t[best.end]?.w === 'and' ? best.end + 1 : best.end;
  const small = numbers.find((n) => n.start === next);
  if (best.money && small && /^pais[ae]$/.test(t[small.end]?.w || '') && small.value < 100) {
    paise += Math.round(small.value);
    best.end = small.end + 1;
  }
  return { start: best.start, end: best.end, paise };
}

// Speech engines spell Indian names many ways (Pooja/Puja, Vivek/Wivek, Sneha/Snehaa).
const sound = (s) => s.toLowerCase().normalize('NFD').replace(/[^a-z]/g, '')
  .replace(/ee|ea/g, 'i').replace(/oo|ou/g, 'u').replace(/ph/g, 'f').replace(/w/g, 'v').replace(/z/g, 'j')
  .replace(/([bcdgjkpst])h/g, '$1').replace(/y/g, 'i').replace(/q|ck|c/g, 'k').replace(/(.)\1+/g, '$1');

function matchNameAt(t, i, members) {
  const full = members.filter((m) => {
    const parts = m.name.toLowerCase().split(/\s+/);
    return parts.length > 1 && parts.every((p, k) => t[i + k] && (t[i + k].w === p || sound(t[i + k].w) === sound(p)));
  });
  if (full.length === 1) return { ids: [full[0].id], length: full[0].name.split(/\s+/).length };
  const w = t[i].w, first = (m) => m.name.toLowerCase().split(/\s+/)[0];
  let hits = members.filter((m) => first(m) === w);
  if (!hits.length && w.length >= 3) hits = members.filter((m) => sound(w) && sound(first(m)) === sound(w));
  return hits.length ? { ids: hits.map((m) => m.id), length: 1 } : null;
}

const PAY = new Set(['paid', 'pays', 'spent', 'gave']);

export function parseExpense(input, members, meId) {
  const t = tokenize(String(input).slice(0, 300));
  const used = new Array(t.length).fill(false);
  const mark = (a, b) => used.fill(true, a, b);
  const warnings = [];
  const nameOf = (id) => members.find((m) => m.id === id).name;
  const pick = (hit, word) => {
    if (hit.ids.length > 1) {
      warnings.push(`More than one person is called ${word}. Please check who is included.`);
      return null;
    }
    return hit.ids[0];
  };

  const amountAt = findAmount(t);
  let amount = amountAt?.paise || null;
  if (amountAt) mark(amountAt.start, amountAt.end);

  // Who paid
  let paidBy = meId;
  for (let i = 0; i < t.length; i++) {
    if (!PAY.has(t[i].w) && t[i].w !== 'ne') continue;
    if (t[i].w === 'paid' && t[i + 1]?.w === 'by' && t[i + 2]) {
      const hit = ME.has(t[i + 2].w) ? { ids: [meId], length: 1 } : matchNameAt(t, i + 2, members);
      if (hit) { paidBy = pick(hit, t[i + 2].raw) ?? meId; mark(i, i + 2 + hit.length); }
      else { warnings.push(`“${t[i + 2].raw}” is not in this group, so check who paid.`); mark(i, i + 3); }
      break;
    }
    const end = ['has', 'have'].includes(t[i - 1]?.w) ? i - 1 : i;
    if (end > 0 && ME.has(t[end - 1].w)) { mark(end - 1, i + 1); break; }
    for (let s = Math.max(0, end - 3); s < end; s++) {
      const hit = matchNameAt(t, s, members);
      if (hit && s + hit.length === end) { paidBy = pick(hit, t[s].raw) ?? meId; mark(s, i + 1); break; }
    }
    if (used[i]) break;
    if (end > 0 && !used[end - 1] && !FILLER.has(t[end - 1].w) && t[i].w === 'paid' && end === 1) {
      warnings.push(`“${t[end - 1].raw}” is not in this group, so check who paid.`);
      mark(end - 1, i + 1);
    }
    break;
  }

  // Who shares it
  const everyone = members.map((m) => m.id);
  let included = null;
  const excluded = new Set();
  for (let i = 0; i < t.length; i++) {
    const kind = ['with', 'between', 'among', 'amongst'].includes(t[i].w) ? t[i].w
      : ['except', 'excluding', 'without'].includes(t[i].w) ? 'except' : null;
    if (!kind || used[i]) continue;
    const ids = [], unknown = [];
    let all = false, j = i + 1;
    while (j < t.length && !used[j] && !STOP.has(t[j].w)) {
      const w = t[j].w;
      if (JOINERS.has(w)) j++;
      else if (ALL.has(w)) { all = true; j++; }
      else if (ME.has(w)) { ids.push(meId); j++; }
      else {
        const hit = matchNameAt(t, j, members);
        if (hit) { const id = pick(hit, t[j].raw); if (id) ids.push(id); j += hit.length; }
        else { unknown.push(t[j].raw); j++; }
      }
    }
    // "chicken with rice": no people here, so it belongs to the description.
    const looksLikePeople = ids.length || all || kind === 'between' || kind === 'except' || unknown.some((u) => /^[A-Z]/.test(u));
    if (!looksLikePeople) continue;
    if (unknown.length) warnings.push(`Not in this group: ${unknown.join(' ')}. Please check who is included.`);
    mark(i, j);
    if (kind === 'except') ids.forEach((id) => excluded.add(id));
    else if (!all && ids.length) {
      included = new Set([...(included || []), ...ids]);
      if (kind === 'with') { included.add(meId); included.add(paidBy); }
    }
    i = j - 1;
  }
  let memberIds = everyone.filter((id) => (!included || included.has(id)) && !excluded.has(id));
  if (!memberIds.length) memberIds = everyone;

  // "200 each" means the total is 200 times the number of people.
  const each = t.findIndex((x, i) => !used[i] && (x.w === 'each' || (x.w === 'per' && /^(person|head)$/.test(t[i + 1]?.w || ''))));
  if (each >= 0) {
    mark(each, each + (t[each].w === 'per' ? 2 : 1));
    if (amount) amount *= memberIds.length;
  }

  let daysAgo = 0;
  t.forEach((x, i) => {
    if (used[i] || (x.w !== 'yesterday' && x.w !== 'today')) return;
    if (x.w === 'yesterday') daysAgo = 1;
    used[i] = true;
  });

  // Whatever is left is the description, minus filler at either end of each piece.
  const pieces = [];
  let current = [];
  t.forEach((x, i) => { if (used[i]) { pieces.push(current); current = []; } else current.push(x); });
  pieces.push(current);
  const words = pieces.flatMap((p) => {
    let a = 0, b = p.length;
    while (a < b && FILLER.has(p[a].w)) a++;
    while (b > a && FILLER.has(p[b - 1].w)) b--;
    return p.slice(a, b).map((x) => x.raw);
  });
  const description = words.join(' ').replace(/^./, (c) => c.toUpperCase()).slice(0, 100);

  if (!amount) warnings.unshift('No amount found. Please enter it.');
  return { amount, description, paidBy, payerName: nameOf(paidBy), memberIds, daysAgo, warnings };
}

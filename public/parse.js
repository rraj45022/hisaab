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

// ---------- khata ----------
// "gave Ramesh 500 for petrol", "got 200 from Suresh", "Ramesh ko 500 diye", "Amit se 300 liye"
const GIVES = new Set(['gave', 'give', 'gives', 'given', 'paid', 'pay', 'pays', 'lent', 'sent', 'transferred', 'returned', 'repaid',
  'diye', 'diya', 'di', 'bheje', 'bheja', 'lautaye', 'lautaya']);
const TAKES = new Set(['got', 'get', 'gets', 'took', 'taken', 'received', 'borrowed', 'liye', 'liya', 'li', 'mile', 'mila']);
const HINDI = new Set(['diye', 'diya', 'di', 'bheje', 'bheja', 'lautaye', 'lautaya', 'liye', 'liya', 'li', 'mile', 'mila']);
const OWES = new Set(['owe', 'owes', 'owed']);
const THEY = new Set(['he', 'she', 'they']), THEM = new Set(['him', 'her', 'them']);
// One word that is a person plus the word saying which way the money went.
const JOINED = { usne: 'they ne', unhone: 'they ne', inhone: 'they ne', usko: 'they ko', unko: 'they ko', use: 'they ko', usse: 'they se', unse: 'they se' };
const EXTRA = new Set(['ko', 'se', 'ne', 'maine', 'mujhe', 'mujhko', 'mujhse', 'from', 'back', 'wapas', 'vapas', 'de', 'le', 'hai', 'hain', 'he', 'she', 'they',
  'him', 'her', 'them', 'khata', 'entry', 'note', 'kal', 'aaj', 'parso', 'cash', 'money', 'paise', 'ke', 'had', 'just', 'that', 'some', 'about']);
const MAYBE_WORD = new Set(['cash', 'note', 'entry']); // these may also be the whole note

// Finds which khata person is named. Words next to "to", "ko", "gave" and so on are the best guess.
function findPerson(t, used, people) {
  const isVerb = (w) => GIVES.has(w) || TAKES.has(w) || OWES.has(w);
  const cue = (a, b) => ['to', 'from', 'by'].includes(t[a - 1]?.w) || ['ko', 'se', 'ne'].includes(t[b]?.w) || isVerb(t[a - 1]?.w) || isVerb(t[b]?.w);
  const free = (i) => t[i] && !used[i] && !FILLER.has(t[i].w) && !EXTRA.has(t[i].w) && !isVerb(t[i].w) && !['yesterday', 'today'].includes(t[i].w);
  let best = null;
  for (let i = 0; i < t.length; i++) {
    if (!free(i)) continue;
    let hit = matchNameAt(t, i, people);
    if (!hit) {
      // "Sharma" for "Anil Sharma"
      const ids = people.filter((p) => t[i].w.length >= 3 && p.name.toLowerCase().split(/\s+/).includes(t[i].w)).map((p) => p.id);
      if (ids.length) hit = { ids, length: 1 };
    }
    if (!hit) continue;
    const c = { ...hit, start: i, end: i + hit.length, cue: cue(i, i + hit.length) };
    if (!best || (c.cue && !best.cue)) best = c;
  }
  // A name nobody in the khata has: "gave 500 to Suresh Patil"
  let other = null;
  for (let i = 0; i < t.length && !other; i++) {
    if (!free(i) || (i && free(i - 1) && /^[A-Z]/.test(t[i - 1].raw))) continue;
    let end = i + 1;
    while (free(end) && /^[A-Z]/.test(t[end].raw) && /^[A-Z]/.test(t[i].raw) && end - i < 3) end++;
    const strong = ['to', 'from', 'by'].includes(t[i - 1]?.w) || isVerb(t[i - 1]?.w) ? /^[A-Z]/.test(t[i].raw) : false;
    const verbAfter = isVerb(t[end]?.w) && !HINDI.has(t[end].w) && i === 0;
    if (strong || verbAfter || ['ko', 'ne', 'se'].includes(t[end]?.w)) other = { start: i, end, name: t.slice(i, end).map((x) => x.raw).join(' ') };
  }
  // "Ramesh Patil" must not silently become the "Ramesh Kumar" who is in the khata.
  const longer = best && other && other.start <= best.start && other.end > best.end;
  if (best && !longer && (best.cue || !other)) return best;
  return other ? { ids: longer ? best.ids : [], ...other, longer } : best;
}

// gave is true (I gave), false (I got) or null when the words do not say. current is the
// person whose page is open, if any.
export function parseKhata(input, people, current = null) {
  const text = String(input).slice(0, 300).replace(/\b(wapas|vapas|return|transfer) (kiye|kiya)\b/gi, 'lautaye');
  const t = tokenize(text).flatMap((x) => (JOINED[x.w] ? JOINED[x.w].split(' ').map((w) => ({ raw: w, w })) : [x]));
  const used = new Array(t.length).fill(false);
  const warnings = [];
  const amountAt = findAmount(t);
  if (amountAt) used.fill(true, amountAt.start, amountAt.end);
  const at = (i) => t[i]?.w;

  let who = findPerson(t, used, people);
  // "500 for petrol" may not be about the contact called Petrol Pump.
  const reason = who && !who.name && !who.cue && at(who.start - 1) === 'for';
  if (reason && current) who = null;
  let personId = current, newName = '';
  if (who) {
    used.fill(true, who.start, who.end);
    const said = t.slice(who.start, who.end).map((x) => x.raw).join(' ');
    if (who.longer) {
      personId = null; newName = said;
      warnings.push(`${said} is not in your khata, but someone with a similar name is. Please choose the person.`);
    } else if (who.ids.length > 1) {
      personId = who.ids.includes(current) ? current : null;
      if (!personId) warnings.push(`More than one person is called ${said}. Please choose the person.`);
    } else if (who.ids.length) {
      [personId] = who.ids;
      if (reason) warnings.push(`Please check that this is for ${people.find((p) => p.id === personId).name}.`);
      if (current && personId !== current) warnings.push(`This is for ${people.find((p) => p.id === personId).name}, not the person whose page is open.`);
    } else {
      personId = null; newName = said;
      warnings.push(`${said} is not in your khata yet. Saving will add them, or you can choose someone else.`);
    }
  } else if (!current) warnings.push('No name found. Please choose the person.');

  // Where the other person is mentioned, by name or as he, she, them...
  const they = who || (() => {
    const i = t.findIndex((x, k) => !used[k] && (THEY.has(x.w) || THEM.has(x.w)));
    return i < 0 ? null : { start: i, end: i + 1, object: THEM.has(t[i].w) };
  })();

  const verbs = [];
  t.forEach((x, i) => {
    if (used[i] || !(GIVES.has(x.w) || TAKES.has(x.w))) return;
    if (['ke', 'to', 'for', 'was', 'were'].includes(at(i - 1))) return; // "petrol ke liye", "to pay the bill"
    verbs.push(i);
  });
  const verb = verbs[0], gives = GIVES.has(at(verb)), before = they && at(they.start - 1), after = they && at(they.end);
  const theyAreSubject = they && !they.object && verb !== undefined && they.end <= verb && !t.slice(they.end, verb).some((x) => x.w === 'i' || x.w === 'maine');
  const near = (word, me) => t.some((x, i) => x.w === word && at(i + 1) === me);
  const has = (...words) => t.some((x) => words.includes(x.w));

  let gave = null;
  const owe = t.findIndex((x) => OWES.has(x.w));
  if (owe >= 0) gave = they ? they.start < owe : null;
  else if (has('dene', 'dena')) gave = after === 'ko' ? false : null; // still to be given
  else if (has('lene', 'lena')) gave = after === 'se' ? true : null;
  else if (near('to', 'me') || (verb !== undefined && gives && !HINDI.has(at(verb)) && at(verb + 1) === 'me')) gave = false;
  else if (near('from', 'me') || has('mujhse')) gave = true;
  else if (before === 'to' || after === 'ko') gave = true;
  else if (before === 'from' || after === 'se') gave = false;
  else if (before === 'by' || after === 'ne') gave = verb === undefined ? null : !gives;
  else if (has('mujhe', 'mujhko')) gave = false;
  else if (verb !== undefined) {
    const unclear = (HINDI.has(at(verb)) && they) || (at(verb) === 'returned' && !they && !has('i'));
    gave = unclear ? null : theyAreSubject ? !gives : gives;
  }
  // "gave 500 and got 200 back" is two entries, so do not guess.
  if (owe < 0 && verbs.some((i) => GIVES.has(at(i)) !== gives)) {
    gave = null;
    warnings.push('This sounds like more than one entry. Please add them one at a time.');
  } else if (gave === null) warnings.push('Please choose whether you gave or got this money.');

  let daysAgo = 0;
  t.forEach((x) => {
    if (x.w === 'yesterday' || x.w === 'kal') daysAgo = 1;
    if (x.w === 'parso') daysAgo = 2;
  });
  t.forEach((x, i) => {
    if (['yesterday', 'today', 'kal', 'aaj', 'parso'].includes(x.w) || verbs.includes(i) || OWES.has(x.w)
      || ['dene', 'dena', 'lene', 'lena'].includes(x.w)) used[i] = true;
  });
  const pieces = [[]];
  t.forEach((x, i) => { if (used[i]) pieces.push([]); else pieces.at(-1).push(x); });
  const dull = (x) => (FILLER.has(x.w) || EXTRA.has(x.w)) && !MAYBE_WORD.has(x.w);
  const note = pieces.flatMap((p) => {
    let a = 0, b = p.length;
    while (a < b && dull(p[a])) a++;
    while (b > a && dull(p[b - 1])) b--;
    return p.slice(a, b).map((x) => x.raw);
  }).join(' ').replace(/^./, (c) => c.toUpperCase()).slice(0, 100);

  const amount = amountAt?.paise || null;
  if (!amount) warnings.unshift('No amount found. Please enter it.');
  return { amount, personId, newName, similar: !!who?.longer, gave, note, daysAgo, warnings };
}

// Guesses what an entry was for from its words. Nothing is stored, so a better list improves old entries too.
const list = (s) => s.trim().split(/\s+/);
// Names that would mislead if read one word at a time.
const PHRASES = {
  'uber eats': 'Food', 'ice cream': 'Food', 'cold drink': 'Food',
  'big basket': 'Groceries', 'd mart': 'Groceries', 'swiggy instamart': 'Groceries',
  'amazon prime': 'Fun', 'prime video': 'Fun', 'book my show': 'Fun',
  'credit card': 'Bills', 'mobile recharge': 'Bills', 'metro recharge': 'Travel', 'water park': 'Fun', 'house help': 'Home', 'face wash': 'Shopping',
};
const WORDS = {
  Food: list(`food zomato swiggy eatsure dominos domino pizza burger mcdonald kfc subway biryani dosa idli thali momo samosa paneer chicken roti
    breakfast lunch dinner brunch snack meal restaurant cafe canteen mess tiffin dhaba chai tea coffee starbucks juice cake sweet mithai khana nashta beer drink maggi sandwich chaat icecream`),
  Groceries: list(`grocery kirana ration supermarket dmart bigbasket blinkit zepto instamart jiomart vegetable veggie sabzi sabji fruit milk doodh dudh curd dahi
    bread egg rice atta dal oil masala sugar`),
  Travel: list(`travel trip cab taxi uber ola rapido auto rickshaw bus train metro flight airport irctc redbus makemytrip indigo petrol diesel fuel cng toll fastag parking
    hotel hostel airbnb oyo resort car bike scooter visa luggage`),
  Bills: list(`electricity electric bijli wifi internet broadband recharge airtel jio vodafone postpaid prepaid dth gas cylinder lpg water maintenance emi insurance tax`),
  Home: list(`maid cook bai cleaning cleaner laundry plumber electrician carpenter furniture sofa mattress bed fan fridge geyser repair bucket curtain kitchen utensil`),
  Shopping: list(`shopping amazon flipkart myntra ajio meesho nykaa clothes cloth kapde shirt tshirt jeans dress saree kurta shoe bag watch phone laptop charger headphone soap shampoo`),
  Health: list(`medicine dawai dawa doctor hospital clinic pharmacy chemist apollo pharmeasy dentist dental medical lab gym physio checkup`),
  Fun: list(`movie cinema pvr inox netflix hotstar spotify party game cricket concert club pub outing picnic bowling`),
  Gifts: list(`gift birthday shagun rakhi donation anniversary`),
  Education: list(`school college tuition course exam book stationery coaching`),
};
// These say little by themselves, so they count only when nothing else matches: “dinner bill” is food.
const WEAK = { bill: 'Bills', rent: 'Home', kiraya: 'Home', house: 'Home', room: 'Home', flat: 'Home', order: 'Shopping', ticket: 'Travel', fee: 'Education' };
export const OTHER = 'Other';

const strong = new Map(Object.entries(WORDS).flatMap(([category, words]) => words.map((w) => [w, category])));
const weak = new Map(Object.entries(WEAK));
// Tries a word as written, then without a plural ending.
function look(map, word) {
  for (const w of [word, word.replace(/ies$/, 'y'), word.replace(/es$/, ''), word.replace(/s$/, '')]) if (map.has(w)) return map.get(w);
  return null;
}
export function categoryOf(label) {
  const words = label.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f'’]/g, '').split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  const text = ` ${words.join(' ')} `;
  for (const [phrase, category] of Object.entries(PHRASES)) if (text.includes(` ${phrase} `)) return category;
  for (const map of [strong, weak]) for (const w of words) { const c = look(map, w); if (c) return c; }
  return OTHER;
}
// Biggest first, with Other always last. Each category keeps its entries so they can be shown.
export function byCategory(entries) {
  const groups = new Map();
  for (const e of entries) {
    const category = categoryOf(e.label), g = groups.get(category) || { category, amount: 0, entries: [] };
    g.amount += e.amount;
    g.entries.push(e);
    groups.set(category, g);
  }
  return [...groups.values()].sort((a, b) => (a.category === OTHER) - (b.category === OTHER) || b.amount - a.amount);
}

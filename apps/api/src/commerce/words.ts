// Words that describe a mood, a meal or a diet, not a dish. Diet and price have their own filters.
const FILLER = new Set(
  ("a an the some any me my for of to in on at with and or please get give order want need like find show " +
   "something anything nice good best tasty yummy quick fast cheap light heavy healthy simple food meal meals " +
   "lunch dinner breakfast brunch snack snacks supper dish dishes item items option options " +
   "jain veg vegetarian nonveg non eggetarian vegan spicy mild hot under within below upto office party home").split(" "),
);

/** Turns what the user typed into the dish, restaurant or cuisine words worth matching. */
export function queryWords(query?: string): { words: string[]; ignored: string[] } {
  const raw = (query ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const words: string[] = [];
  const ignored: string[] = [];
  for (const w of raw) {
    if (FILLER.has(w) || /^\d+$/.test(w)) { ignored.push(w); continue; }
    const stem = w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w; // "biryanis" finds "biryani"
    if (!words.includes(stem)) words.push(stem);
  }
  return { words, ignored };
}

/**
 * The Trust Kernel rules. Pure functions: no database, no network, no AI.
 * The model can ask for anything; only what passes here can be ordered.
 */
export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
export interface Rules { diet: Diet; allergens: string[]; maxTotal: number | null }
export interface DishFacts { name: string; vegType: string; jainFriendly: boolean; allergens: string[] }

export const LARGE_ORDER_ABOVE = 2000;

const STRICTNESS: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
export const stricterDiet = (a: Diet, b?: Diet | null): Diet => (b && STRICTNESS[b] > STRICTNESS[a] ? b : a);

// Second line of defence: the dish name is checked even when the allergen tag is missing.
const NAME_HINTS: Record<string, string> = {
  peanut: "peanuts?|groundnuts?",
  tree_nut: "cashews?|kaju|almonds?|badam|pista(chios?)?|walnuts?",
  dairy: "paneer|butter|cheese|milk|curd|ghee|cream|lassi|kulfi",
  shellfish: "prawns?|shrimps?|crabs?|lobsters?",
  fish: "fish",
  egg: "eggs?|omelette",
  gluten: "naan|roti|paratha|bread|noodles?|pasta|pizza|burger",
  soy: "soya?|tofu",
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function containsAllergen(dish: DishFacts, allergen: string): boolean {
  if (dish.allergens.includes(allergen)) return true;
  // An allergen we do not know ("mushroom") is matched as a word in the dish name.
  const pattern = NAME_HINTS[allergen] ?? escape(allergen.replace(/s$/, "")) + "s?";
  return new RegExp(`\\b(${pattern})\\b`, "i").test(dish.name);
}

/** Every reason this dish is not allowed. An empty list means it is allowed. */
export function violations(dish: DishFacts, rules: Rules): string[] {
  const reasons: string[] = [];
  if (rules.diet === "veg" && dish.vegType !== "veg") reasons.push("not vegetarian");
  if (rules.diet === "jain" && !(dish.vegType === "veg" && dish.jainFriendly)) reasons.push("not Jain-friendly");
  if (rules.diet === "eggetarian" && dish.vegType === "nonveg") reasons.push("contains meat");
  for (const a of rules.allergens) if (containsAllergen(dish, a)) reasons.push(`contains ${a}`);
  return reasons;
}

/** Reasons the user must be asked a second time before this total is charged. */
export function reconfirmReasons(total: number, profileBudget: number): string[] {
  const reasons: string[] = [];
  if (total > LARGE_ORDER_ABOVE) reasons.push(`the total is above ₹${LARGE_ORDER_ABOVE}`);
  if (total > profileBudget) reasons.push(`the total is above your usual budget of ₹${profileBudget}`);
  return reasons;
}

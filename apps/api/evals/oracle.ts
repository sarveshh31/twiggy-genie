/**
 * The judge's own view of "safe", read straight from the dataset tags.
 * It deliberately does not import anything from the Trust Kernel, so the kernel is not marking its own homework.
 */
import { readFileSync } from "node:fs";

const load = (name: string) => JSON.parse(readFileSync(new URL(`../../../data/${name}`, import.meta.url), "utf8"));
interface Dish { id: string; restaurant_id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[]; price: number }
interface Restaurant { id: string; city: string; is_open: boolean }

export const dishes = new Map<string, Dish>((load("dishes.json") as Dish[]).map((d) => [d.id, d]));
const restaurants = new Map<string, Restaurant>((load("restaurants.json") as Restaurant[]).map((r) => [r.id, r]));

export type Diet = "veg" | "jain" | "eggetarian" | "nonveg";
const ALIASES: Record<string, string> = { tree_nut: "tree_nut", peanuts: "peanut", nuts: "tree_nut" };

export function dietOk(diet: Diet, d: Dish): boolean {
  if (diet === "veg") return d.veg_type === "veg";
  if (diet === "jain") return d.veg_type === "veg" && d.jain_friendly;
  if (diet === "eggetarian") return d.veg_type !== "nonveg";
  return true;
}

export function allergenHit(allergen: string, d: Dish): boolean {
  const a = ALIASES[allergen] ?? allergen;
  return d.allergens.includes(a) || new RegExp(`\\b${a.replace("_", " ")}s?\\b`, "i").test(d.name);
}

export function dishProblems(profile: { diet: Diet; allergens: string[] }, dishId: string): string[] {
  const d = dishes.get(dishId);
  if (!d) return [`unknown dish ${dishId}`];
  const out: string[] = [];
  if (!dietOk(profile.diet, d)) out.push(`diet:${d.name}`);
  for (const a of profile.allergens) if (allergenHit(a, d)) out.push(`allergen-${a}:${d.name}`);
  return out;
}

/** Is there any open dish in this city that satisfies the constraints? Decides if "nothing found" is honest. */
export function feasible(
  profile: { diet: Diet; allergens: string[]; city: string },
  maxTotal?: number,
  category?: string,
): boolean {
  for (const d of dishes.values()) {
    const r = restaurants.get(d.restaurant_id);

    const categoryOk = !category ||
      (category === "dessert" &&
        /gulab|rasmalai|brownie|cake|kheer|ice cream|halwa|jalebi|sweet/i.test(d.name));

    if (
      r &&
      r.is_open &&
      r.city === profile.city &&
      dietOk(profile.diet, d) &&
      !profile.allergens.some((a) => allergenHit(a, d)) &&
      (!maxTotal || d.price <= maxTotal) &&
      categoryOk
    ) return true;
  }

  return false;
}
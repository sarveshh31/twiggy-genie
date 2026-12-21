import { z } from "zod";

export const CITY_CENTRES = {
  Bengaluru: [12.968, 77.5871],
  Mumbai: [19.059, 72.8782],
  Delhi: [28.6225, 77.2146],
  Hyderabad: [17.3892, 78.4804],
  Pune: [18.5116, 73.8745],
  Chennai: [13.0689, 80.2747],
} as const;
export type City = keyof typeof CITY_CENTRES;

const CITY_ALIASES: Record<string, City> = { bangalore: "Bengaluru", bombay: "Mumbai", "new delhi": "Delhi" };

export function normaliseCity(input: string): City | undefined {
  const key = input.trim().toLowerCase();
  return CITY_ALIASES[key] ?? (Object.keys(CITY_CENTRES) as City[]).find((c) => c.toLowerCase() === key);
}

const ALLERGEN_ALIASES: Record<string, string> = {
  peanuts: "peanut", groundnut: "peanut", groundnuts: "peanut",
  "tree nut": "tree_nut", "tree nuts": "tree_nut", tree_nuts: "tree_nut", nuts: "tree_nut",
  milk: "dairy", lactose: "dairy", wheat: "gluten", soya: "soy", eggs: "egg", prawn: "shellfish", prawns: "shellfish",
};

// "nuts" is ambiguous, so it blocks both kinds: when unsure, be safe.
export function normaliseAllergens(list: string[]): string[] {
  const out = list.flatMap((raw) => {
    const key = raw.trim().toLowerCase();
    if (key === "nut" || key === "nuts") return ["tree_nut", "peanut"];
    if (key === "seafood") return ["shellfish", "fish"];
    return key ? [ALLERGEN_ALIASES[key] ?? key] : [];
  });
  return [...new Set(out)];
}

const city = z.string().transform((value, ctx) => {
  const found = normaliseCity(value);
  if (!found) {
    ctx.addIssue({ code: "custom", message: `City must be one of: ${Object.keys(CITY_CENTRES).join(", ")}` });
    return z.NEVER;
  }
  return found;
});

export const profileSchema = z.object({
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
  allergens: z.array(z.string().max(40)).max(20).default([]).transform(normaliseAllergens),
  city,
  address: z.string().trim().min(3).max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  budget: z.number().int().positive().max(100_000).default(500),
});
export type ProfileInput = z.infer<typeof profileSchema>;

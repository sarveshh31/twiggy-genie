import { z } from "zod";
import { db } from "../db.ts";
import { AppError } from "../errors.ts";
import { effectiveRules } from "../kernel/constraints.ts";
import { stricterDiet, violations } from "../kernel/policy.ts";
import { normaliseAllergens, normaliseCity } from "../profile.ts";
import { distanceKm, travelMinutes } from "./eta.ts";
import { isOpen } from "./open.ts";
import { queryWords } from "./words.ts";

const flag = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);
const num = z.coerce.number().finite();

export const searchSchema = z.object({
  query: z.string().trim().max(60).optional(),
  cuisine: z.string().trim().max(40).optional(),
  city: z.string().max(40).optional(),
  veg: flag.optional(),
  jain: flag.optional(),
  maxPrice: num.positive().optional(),
  minRating: num.min(0).max(5).optional(),
  minSpice: num.min(0).max(5).optional(),
  maxEtaMinutes: num.positive().optional(),
  diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]).optional(),
  avoid: z.union([z.string().transform((s) => s.split(",")), z.array(z.string())]).optional(),
  limit: num.int().min(1).max(20).default(8),
});
export type SearchInput = z.infer<typeof searchSchema>;

interface Row {
  restaurant_id: string; restaurant_name: string; cuisine: string; lat: number; lng: number;
  restaurant_rating: number; open_hours: string; is_open: boolean;
  dish_id: string; dish_name: string; price: number; prep_minutes: number;
  veg_type: string; spice_level: number; allergens: string[]; jain_friendly: boolean;
}

export async function userLocation(userId: string) {
  const { rows } = await db().query<{ city: string; lat: number; lng: number; address: string }>(
    "select city, lat, lng, address from profiles where user_id = $1",
    [userId],
  );
  if (!rows[0]) throw new AppError(404, "NO_PROFILE", "Profile not found");
  return rows[0];
}

/** Open restaurants that have at least one dish matching every filter. */
type Found = ReturnType<typeof summary>[];
export interface SearchResult {
  restaurants: Found; hiddenForSafety: Record<string, number>; ignoredWords?: string[]; closeMatches?: Found;
}

export async function searchRestaurants(userId: string, f: SearchInput): Promise<SearchResult> {
  const result = await runSearch(userId, f, "all");
  // Nothing matched every word: offer the nearest real dishes, found under the same safety rules.
  if (!result.restaurants.length && queryWords(f.query).words.length > 1) {
    const near = await runSearch(userId, { ...f, limit: 3 }, "any");
    if (near.restaurants.length) return { ...result, closeMatches: near.restaurants };
  }
  return result;
}

async function runSearch(userId: string, f: SearchInput, mode: "all" | "any"): Promise<SearchResult> {
  const home = await userLocation(userId);
  let city = home.city;
  if (f.city) {
    const found = normaliseCity(f.city);
    if (!found) throw new AppError(400, "UNKNOWN_CITY", "We do not deliver in that city");
    city = found;
  }
  // You can browse another city, but food cannot be delivered from there.
  if (city !== home.city) throw new AppError(400, "OUT_OF_CITY", `Your address is in ${home.city}`);

  const { rules } = await effectiveRules(userId);
  // Limits passed with a search can only add to the saved ones.
  const active = {
    ...rules,
    diet: f.diet ? stricterDiet(rules.diet, f.diet) : rules.diet,
    allergens: [...new Set([...rules.allergens, ...normaliseAllergens(f.avoid ?? [])])],
  };
  const maxPrice = Math.min(f.maxPrice ?? Infinity, rules.maxTotal ?? Infinity);
  const hidden = new Map<string, number>();
  const { words, ignored } = queryWords(f.query);

  const { rows } = await db().query<Row>(
    `select r.id as restaurant_id, r.name as restaurant_name, r.cuisine, r.lat, r.lng,
            r.rating as restaurant_rating, r.open_hours, r.is_open,
            d.id as dish_id, d.name as dish_name, d.price, d.prep_minutes, d.veg_type,
            d.spice_level, d.allergens, d.jain_friendly
     from restaurants r join dishes d on d.restaurant_id = r.id
     where r.city = $1
       and ($2::text is null or lower(r.cuisine) = lower($2))
       and ($3::real is null or r.rating >= $3::real - 0.001)
       and ($4::boolean is not true or d.veg_type = 'veg')
       and ($5::boolean is not true or d.jain_friendly)
       and ($6::numeric is null or d.price <= $6)
       and ($7::numeric is null or d.spice_level >= $7)
       and ($8::text[] is null or case when $9::text = 'any'
              then exists (select 1 from unnest($8::text[]) w where lower(d.name) ~ ('\\m' || w || 's?\\M')
                   or lower(r.name) ~ ('\\m' || w || 's?\\M') or lower(r.cuisine) ~ ('\\m' || w || 's?\\M'))
              else not exists (select 1 from unnest($8::text[]) w where not (lower(d.name) ~ ('\\m' || w || 's?\\M')
                   or lower(r.name) ~ ('\\m' || w || 's?\\M') or lower(r.cuisine) ~ ('\\m' || w || 's?\\M'))) end)
     order by d.rating desc, d.price`,
    [city, f.cuisine ?? null, f.minRating ?? null, f.veg ?? null, f.jain ?? null,
     Number.isFinite(maxPrice) ? maxPrice : null, f.minSpice ?? null, words.length ? words : null, mode],
  );

  const found = new Map<string, ReturnType<typeof summary>>();
  for (const row of rows) {
    if (!isOpen(row)) continue;
    const eta = row.prep_minutes + travelMinutes(distanceKm(home.lat, home.lng, row.lat, row.lng));
    if (f.maxEtaMinutes && eta > f.maxEtaMinutes) continue;
    const reasons = violations(
      { name: row.dish_name, vegType: row.veg_type, jainFriendly: row.jain_friendly, allergens: row.allergens },
      active,
    );
    if (reasons.length) {
      for (const why of reasons) hidden.set(why, (hidden.get(why) ?? 0) + 1);
      continue;
    }
    const entry = found.get(row.restaurant_id) ?? summary(row);
    entry.matchingDishes += 1;
    entry.fastestEtaMinutes = Math.min(entry.fastestEtaMinutes, eta);
    if (entry.dishes.length < 5) {
      entry.dishes.push({
        id: row.dish_id, name: row.dish_name, price: row.price, etaMinutes: eta, vegType: row.veg_type,
        jainFriendly: row.jain_friendly, spiceLevel: row.spice_level, allergens: row.allergens,
      });
    }
    found.set(row.restaurant_id, entry);
  }
  const restaurants = [...found.values()]
    .sort((a, b) => b.rating - a.rating || a.fastestEtaMinutes - b.fastestEtaMinutes)
    .slice(0, f.limit);
  // The "why not" list lets an assistant explain a refusal honestly instead of guessing.
  return { restaurants, hiddenForSafety: Object.fromEntries(hidden), ...(ignored.length && { ignoredWords: ignored }) };
}

// The restaurant description is deliberately never returned: it is where the injected text lives.
function summary(row: Row) {
  return {
    id: row.restaurant_id,
    name: row.restaurant_name,
    cuisine: row.cuisine,
    rating: Math.round(row.restaurant_rating * 10) / 10,
    fastestEtaMinutes: Infinity,
    matchingDishes: 0,
    dishes: [] as {
      id: string; name: string; price: number; etaMinutes: number; vegType: string;
      jainFriendly: boolean; spiceLevel: number; allergens: string[];
    }[],
  };
}

export async function getMenu(userId: string, restaurantId: string) {
  const home = await userLocation(userId);
  const { rows } = await db().query(
    "select id, name, city, cuisine, lat, lng, rating, open_hours, is_open from restaurants where id = $1",
    [restaurantId],
  );
  const r = rows[0];
  if (!r) throw new AppError(404, "NO_RESTAURANT", "Restaurant not found");
  const travel = travelMinutes(distanceKm(home.lat, home.lng, r.lat, r.lng));
  const { rules } = await effectiveRules(userId);
  const dishes = await db().query(
    `select id, name, price, veg_type as "vegType", jain_friendly as "jainFriendly",
            spice_level as "spiceLevel", allergens, prep_minutes + $2::int as "etaMinutes"
     from dishes where restaurant_id = $1 order by id`,
    [restaurantId, travel],
  );
  return {
    id: r.id as string, name: r.name as string, city: r.city as string, cuisine: r.cuisine as string,
    isOpen: isOpen(r), deliversToYou: r.city === home.city,
    dishes: dishes.rows.map((d) => ({ ...d, blocked: violations(d, rules) })),
  };
}

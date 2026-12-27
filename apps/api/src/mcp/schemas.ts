import { z } from "zod";

const diet = z.enum(["veg", "jain", "eggetarian", "nonveg"]);
const allergens = z.array(z.string().max(40)).max(10)
  .describe("Allergens the user says to avoid, e.g. peanut, dairy. Added to their profile, never replaces it.");
const maxTotal = z.number().int().positive()
  .describe("Hard spending limit in rupees that the user stated for this order, e.g. 'under 300'.");

export const limits = { diet: diet.optional(), avoid_allergens: allergens.optional(), max_total: maxTotal.optional() };

export const inputs = {
  search: z.object({
    query: z.string().max(60).optional()
      .describe("Dish, restaurant or cuisine words only, e.g. 'paneer biryani'. Meals and moods like lunch or light are ignored: use the filters for diet, price and spice."),
    cuisine: z.string().max(40).optional(),
    city: z.string().max(40).optional(),
    veg: z.boolean().optional(),
    jain: z.boolean().optional(),
    max_price: z.number().positive().optional().describe("Highest price per dish, in rupees"),
    min_rating: z.number().min(0).max(5).optional(),
    min_spice: z.number().min(0).max(5).optional().describe("Use 3 or more for 'spicy'"),
    max_eta_minutes: z.number().positive().optional(),
    diet: diet.optional(),
    avoid_allergens: allergens.optional(),
    limit: z.number().int().min(1).max(20).optional(),
  }),
  menu: z.object({ restaurant_id: z.string().max(10) }),
  add: z.object({
    dish_id: z.string().max(10),
    quantity: z.number().int().min(0).max(50).default(1),
    mode: z.enum(["add", "set"]).default("add")
      .describe("'set' makes the quantity exact ('make it two'); set 0 to remove a dish"),
    replace_cart: z.boolean().default(false).describe("Empty a cart from another restaurant first"),
    ...limits,
  }),
  preview: z.object(limits),
  place: z.object({
    confirmation_id: z.string().max(100),
    confirm_total: z.number().int().optional()
      .describe("Only after the user agreed a second time to a large or over-budget total"),
  }),
  track: z.object({ order_id: z.string().max(40).optional().describe("Leave empty for the latest order") }),
  cancel: z.object({ order_id: z.string().max(40) }),
};

const dish = z.object({
  id: z.string(), name: z.string(), price: z.number(), etaMinutes: z.number(), vegType: z.string(),
  jainFriendly: z.boolean(), spiceLevel: z.number(), allergens: z.array(z.string()),
});
const restaurant = z.object({
  id: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(),
  fastestEtaMinutes: z.number(), matchingDishes: z.number(), dishes: z.array(dish),
});
const cart = z.object({
  restaurant: z.object({ id: z.string(), name: z.string(), isOpen: z.boolean(), deliversToYou: z.boolean() }).nullable(),
  items: z.array(z.object({
    dishId: z.string(), name: z.string(), price: z.number(), quantity: z.number(), lineTotal: z.number(),
  })),
  total: z.number(),
  etaMinutes: z.number().nullable(),
});
const order = z.object({
  id: z.string(), status: z.string(), total: z.number(), etaMinutes: z.number(), address: z.string(),
  placedAt: z.string(), restaurantId: z.string(), restaurantName: z.string(),
  items: z.array(z.object({ dishId: z.string(), name: z.string(), price: z.number(), quantity: z.number() })),
});

export const outputs = {
  search: z.object({
    restaurants: z.array(restaurant),
    hiddenForSafety: z.record(z.string(), z.number()),
    ignoredWords: z.array(z.string()).optional().describe("Words of the query that were treated as filler"),
    closeMatches: z.array(restaurant).optional().describe("Nearest real dishes, only when nothing matched every word"),
  }),
  menu: z.object({
    id: z.string(), name: z.string(), city: z.string(), cuisine: z.string(),
    isOpen: z.boolean(), deliversToYou: z.boolean(),
    dishes: z.array(dish.extend({ blocked: z.array(z.string()) })),
  }),
  cart,
  preview: z.object({
    confirmationId: z.string(), expiresAt: z.string(), cart, address: z.string(),
    checked: z.object({ diet, avoided: z.array(z.string()), maxTotal: z.number().nullable() }),
    needsSecondConfirmation: z.boolean(), reasons: z.array(z.string()),
  }),
  order,
};

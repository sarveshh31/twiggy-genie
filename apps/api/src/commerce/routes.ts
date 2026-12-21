import { Router } from "express";
import { z } from "zod";
import { requireUser } from "../auth/middleware.ts";
import { addToCart, clearCart, readCart, setQuantity } from "./cart.ts";
import { getMenu, searchRestaurants, searchSchema } from "./catalog.ts";
import { cancelOrder, getOrder, listOrders } from "./orders.ts";

const addSchema = z.object({
  dishId: z.string().max(10),
  quantity: z.number().int().min(1).max(50).default(1),
  replaceCart: z.boolean().default(false),
});
const quantitySchema = z.object({ quantity: z.number().int().min(0).max(50) });

export function createCommerceRoutes() {
  const router = Router();
  router.use(["/restaurants", "/cart", "/orders"], requireUser);

  router.get("/restaurants", async (req, res) => {
    res.json(await searchRestaurants(res.locals.userId, searchSchema.parse(req.query)));
  });
  router.get("/restaurants/:id/menu", async (req, res) => {
    res.json(await getMenu(res.locals.userId, String(req.params.id)));
  });

  router.get("/cart", async (_req, res) => {
    res.json(await readCart(res.locals.userId));
  });
  router.post("/cart/items", async (req, res) => {
    const b = addSchema.parse(req.body);
    res.json(await addToCart(res.locals.userId, b.dishId, b.quantity, b.replaceCart));
  });
  router.put("/cart/items/:dishId", async (req, res) => {
    const { quantity } = quantitySchema.parse(req.body);
    res.json(await setQuantity(res.locals.userId, String(req.params.dishId), quantity));
  });
  router.delete("/cart", async (_req, res) => {
    await clearCart(res.locals.userId);
    res.json({ ok: true });
  });

  router.get("/orders", async (_req, res) => {
    res.json(await listOrders(res.locals.userId));
  });
  router.get("/orders/:id", async (req, res) => {
    res.json(await getOrder(res.locals.userId, String(req.params.id)));
  });
  router.post("/orders/:id/cancel", async (req, res) => {
    res.json(await cancelOrder(res.locals.userId, String(req.params.id)));
  });
  return router;
}

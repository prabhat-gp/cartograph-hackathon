import { Router } from "express";
import { z } from "zod";
import { type AuthedRequest, requireAuth } from "../middleware/auth.js";
import { redis } from "../redis.js";

export const cartRouter = Router();
cartRouter.use(requireAuth);

const cartKey = (customerId: number) => `cart:${customerId}`;

cartRouter.get("/", async (req: AuthedRequest, res) => {
  const items = await redis.hgetall(cartKey(req.customerId!));
  res.json(Object.entries(items).map(([productId, qty]) => ({ productId: Number(productId), quantity: Number(qty) })));
});

const AddItem = z.object({ productId: z.number().int(), quantity: z.number().int().min(1).max(20) });

cartRouter.post("/", async (req: AuthedRequest, res) => {
  const item = AddItem.parse(req.body);
  await redis.hincrby(cartKey(req.customerId!), String(item.productId), item.quantity);
  await redis.expire(cartKey(req.customerId!), 60 * 60 * 24 * 7);
  res.status(204).end();
});

cartRouter.delete("/:productId", async (req: AuthedRequest, res) => {
  await redis.hdel(cartKey(req.customerId!), req.params.productId);
  res.status(204).end();
});

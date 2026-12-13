import { Router } from "express";
import { z } from "zod";
import { type AuthedRequest, requireAuth } from "../middleware/auth.js";
import { createOrder, getOrder } from "../services/orders.js";

export const ordersRouter = Router();
ordersRouter.use(requireAuth);

const Address = z.object({
  name: z.string(),
  line1: z.string(),
  city: z.string(),
  pincode: z.string().regex(/^\d{6}$/),
  phone: z.string(),
});

ordersRouter.post("/", async (req: AuthedRequest, res) => {
  const address = Address.parse(req.body.address);
  const order = await createOrder(req.customerId!, address);
  res.status(201).json(order);
});

ordersRouter.get("/:id", async (req: AuthedRequest, res) => {
  const order = await getOrder(Number(req.params.id), req.customerId!);
  if (!order) return res.status(404).json({ error: "not found" });
  res.json(order);
});

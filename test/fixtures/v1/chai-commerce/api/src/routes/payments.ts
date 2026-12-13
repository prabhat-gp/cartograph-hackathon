import express, { Router } from "express";
import { verifyWebhookSignature } from "../lib/razorpay.js";
import { markOrderPaid } from "../services/payments.js";

export const paymentsRouter = Router();

/** Razorpay calls this when a payment is captured. */
paymentsRouter.post("/webhook", express.raw({ type: "application/json" }), async (req, res) => {
  const signature = req.header("x-razorpay-signature") ?? "";
  if (!verifyWebhookSignature(req.body, signature)) return res.status(400).json({ error: "bad signature" });

  const event = JSON.parse(req.body.toString("utf8"));
  if (event.event === "payment.captured") {
    const payment = event.payload.payment.entity;
    await markOrderPaid(payment.order_id, payment.id);
  }
  res.json({ ok: true });
});

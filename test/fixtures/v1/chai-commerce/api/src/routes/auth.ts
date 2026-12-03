import { randomUUID } from "node:crypto";
import { Router } from "express";
import jwt from "jsonwebtoken";
import { db } from "../db.js";
import { redis } from "../redis.js";
import { sendOtp, verifyOtp } from "../services/otp.js";

export const authRouter = Router();

authRouter.post("/otp", async (req, res) => {
  const phone = String(req.body.phone ?? "");
  if (!/^[6-9]\d{9}$/.test(phone)) return res.status(400).json({ error: "invalid phone" });
  await sendOtp(phone);
  res.status(204).end();
});

authRouter.post("/verify", async (req, res) => {
  const { phone, otp } = req.body as { phone: string; otp: string };
  if (!(await verifyOtp(phone, otp))) return res.status(401).json({ error: "wrong otp" });

  const { rows } = await db.query(
    "insert into customers (phone) values ($1) on conflict (phone) do update set phone = excluded.phone returning id",
    [phone],
  );
  const sid = randomUUID();
  await redis.set(`session:${sid}`, rows[0].id, "EX", 60 * 60 * 24 * 30);
  const token = jwt.sign({ sub: String(rows[0].id), sid }, process.env.JWT_SECRET!, { expiresIn: "30d" });
  res.json({ token });
});

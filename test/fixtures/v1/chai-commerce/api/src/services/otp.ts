import { randomInt } from "node:crypto";
import { redis } from "../redis.js";

const MSG91_URL = "https://control.msg91.com/api/v5/otp";

export async function sendOtp(phone: string): Promise<void> {
  const otp = String(randomInt(100000, 999999));
  await redis.set(`otp:${phone}`, otp, "EX", 300);
  const res = await fetch(`${MSG91_URL}?template_id=${process.env.MSG91_TEMPLATE_ID}&mobile=91${phone}&otp=${otp}`, {
    method: "POST",
    headers: { authkey: process.env.MSG91_AUTH_KEY! },
  });
  if (!res.ok) throw new Error(`MSG91 failed: ${res.status}`);
}

export async function verifyOtp(phone: string, otp: string): Promise<boolean> {
  const expected = await redis.get(`otp:${phone}`);
  if (!expected || expected !== otp) return false;
  await redis.del(`otp:${phone}`);
  return true;
}

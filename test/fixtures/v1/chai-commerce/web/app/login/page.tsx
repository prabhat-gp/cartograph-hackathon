"use client";
import { useState } from "react";
import { api } from "../../lib/api";

export default function LoginPage() {
  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [sent, setSent] = useState(false);

  async function submit() {
    if (!sent) {
      await api.requestOtp(phone);
      setSent(true);
      return;
    }
    const { token } = await api.verifyOtp(phone, otp);
    localStorage.setItem("chai_token", token);
    window.location.href = "/";
  }

  return (
    <section>
      <h1>Log in</h1>
      <input placeholder="Mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} />
      {sent && <input placeholder="OTP" value={otp} onChange={(e) => setOtp(e.target.value)} />}
      <button onClick={submit}>{sent ? "Verify" : "Send OTP"}</button>
    </section>
  );
}

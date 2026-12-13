import sgMail from "@sendgrid/mail";
import { db } from "../db.js";

sgMail.setApiKey(process.env.SENDGRID_API_KEY!);

export async function sendReceipt(orderId: number): Promise<void> {
  const { rows } = await db.query(
    `select o.id, o.total_paise, c.email, c.name
       from orders o join customers c on c.id = o.customer_id
      where o.id = $1`,
    [orderId],
  );
  const order = rows[0];
  if (!order?.email) return;

  await sgMail.send({
    to: order.email,
    from: "hello@chai-commerce.in",
    templateId: "d-receipt",
    dynamicTemplateData: { name: order.name, orderId: order.id, total: (order.total_paise / 100).toFixed(2) },
  });
}

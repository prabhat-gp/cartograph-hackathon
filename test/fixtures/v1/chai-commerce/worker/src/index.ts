import { Worker } from "bullmq";
import { createShipment } from "./jobs/createShipment.js";
import { sendReceipt } from "./jobs/sendReceipt.js";

type OrderEvent = { type: "order.created" | "order.paid"; orderId: number };

/** Post-order work runs here so checkout stays fast. */
const worker = new Worker<OrderEvent>(
  "order-events",
  async (job) => {
    if (job.data.type === "order.paid") {
      await sendReceipt(job.data.orderId);
      await createShipment(job.data.orderId);
    }
  },
  { connection: { url: process.env.REDIS_URL }, concurrency: 10 },
);

worker.on("failed", (job, err) => console.error(`job ${job?.id} failed`, err));
console.log("worker started");

import { Queue } from "bullmq";

export type OrderEvent =
  | { type: "order.created"; orderId: number }
  | { type: "order.paid"; orderId: number };

export const orderEvents = new Queue<OrderEvent>("order-events", {
  connection: { url: process.env.REDIS_URL },
});

export function publish(event: OrderEvent) {
  return orderEvents.add(event.type, event, { attempts: 5, backoff: { type: "exponential", delay: 2000 } });
}

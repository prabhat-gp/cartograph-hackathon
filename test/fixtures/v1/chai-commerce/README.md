# chai-commerce

Direct-to-consumer storefront for loose-leaf chai: browse blends, add to cart,
pay with Razorpay (UPI, cards, netbanking) and get it shipped anywhere in India.

| Package  | What it is                                   |
|----------|----------------------------------------------|
| `web`    | Next.js storefront (app router)              |
| `api`    | Express REST API                             |
| `worker` | BullMQ worker for post-order jobs            |

Infrastructure: Postgres (catalog, orders, inventory), Redis (cache, carts,
sessions, OTPs, job queue).

```sh
docker compose up -d postgres redis
npm install
npm run dev   # web on :3000, api on :4000, worker
```

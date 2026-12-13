import { Router } from "express";
import { db } from "../db.js";
import { redis } from "../redis.js";

export const productsRouter = Router();

const CACHE_TTL_SECONDS = 300;

productsRouter.get("/", async (_req, res) => {
  const cached = await redis.get("catalog:v1");
  if (cached) return res.type("json").send(cached);

  const { rows } = await db.query(
    `select p.id, p.slug, p.name, p.price_paise, p.image_url, coalesce(i.stock - i.reserved, 0) as available
       from products p left join inventory i on i.product_id = p.id
      where p.active
      order by p.name`,
  );
  const body = JSON.stringify(rows);
  await redis.set("catalog:v1", body, "EX", CACHE_TTL_SECONDS);
  res.type("json").send(body);
});

productsRouter.get("/:slug", async (req, res) => {
  const { rows } = await db.query("select * from products where slug = $1 and active", [req.params.slug]);
  if (!rows[0]) return res.status(404).json({ error: "not found" });
  res.json(rows[0]);
});

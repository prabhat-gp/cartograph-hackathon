"use client";
import { use, useEffect, useState } from "react";
import { api, type Product, rupees } from "../../../lib/api";

export default function ProductPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [product, setProduct] = useState<(Product & { description: string }) | null>(null);
  const [added, setAdded] = useState(false);

  useEffect(() => {
    api.product(id).then(setProduct);
  }, [id]);

  if (!product) return <p>Loading…</p>;
  return (
    <article>
      <h1>{product.name}</h1>
      <p>{product.description}</p>
      <p>{rupees(product.price_paise)}</p>
      <button disabled={product.available === 0} onClick={() => api.addToCart(product.id).then(() => setAdded(true))}>
        {added ? "Added ✓" : "Add to cart"}
      </button>
    </article>
  );
}

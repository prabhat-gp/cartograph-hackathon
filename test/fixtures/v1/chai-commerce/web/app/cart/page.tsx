"use client";
import { useEffect, useState } from "react";
import { api, type Product, rupees } from "../../lib/api";

export default function CartPage() {
  const [items, setItems] = useState<Array<{ productId: number; quantity: number }>>([]);
  const [products, setProducts] = useState<Product[]>([]);

  useEffect(() => {
    api.cart().then(setItems);
    api.products().then(setProducts);
  }, []);

  const byId = new Map(products.map((p) => [p.id, p]));
  const total = items.reduce((sum, i) => sum + (byId.get(i.productId)?.price_paise ?? 0) * i.quantity, 0);

  return (
    <section>
      <h1>Your cart</h1>
      {items.map((i) => (
        <div key={i.productId}>
          {byId.get(i.productId)?.name} × {i.quantity}
          <button onClick={() => api.removeFromCart(i.productId).then(() => setItems(items.filter((x) => x.productId !== i.productId)))}>
            Remove
          </button>
        </div>
      ))}
      <p>Total: {rupees(total)}</p>
      <a href="/checkout">Checkout</a>
    </section>
  );
}

import { api, rupees } from "../lib/api";

export default async function Home() {
  const products = await api.products();
  return (
    <section>
      <h1>Today's blends</h1>
      <ul>
        {products.map((p) => (
          <li key={p.id}>
            <a href={`/product/${p.slug}`}>
              <img src={p.image_url} alt={p.name} width={160} />
              {p.name} · {rupees(p.price_paise)}
              {p.available === 0 && <em> (sold out)</em>}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

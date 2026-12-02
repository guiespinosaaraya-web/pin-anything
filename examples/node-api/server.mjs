import { randomUUID } from "node:crypto";
import { createApp } from "./router.mjs";
import { products, TAX_RATE } from "./catalog.mjs";

const app = createApp();

/** Price with tax, rounded to cents. */
export function priceWithTax(amount) {
  return Math.round(amount * (1 + TAX_RATE) * 100) / 100;
}

app.get("/health", (req, send) => send(200, { status: "ok" }));

app.get("/products", (req, send) => {
  const sort = req.query.sort ?? "id";
  if (!["id", "name", "price"].includes(sort)) return send(400, { error: `cannot sort by '${sort}'` });
  const list = [...products].sort((a, b) => (a[sort] < b[sort] ? -1 : a[sort] > b[sort] ? 1 : 0));
  send(200, { generated_at: new Date().toISOString(), count: list.length, products: list });
});

app.get("/products/:id", (req, send) => {
  const product = products.find((p) => p.id === Number(req.params.id));
  if (!product) return send(404, { error: `product ${req.params.id} not found` });
  send(200, { ...product, price_with_tax: priceWithTax(product.price) });
});

app.post("/orders", (req, send) => {
  const items = req.body?.items;
  if (!Array.isArray(items) || items.length === 0) return send(400, { error: "items must be a non-empty list of product ids" });
  const lines = [];
  for (const id of items) {
    const product = products.find((p) => p.id === id);
    if (!product) return send(422, { error: `product ${id} not found` });
    lines.push({ id, name: product.name, price: product.price });
  }
  const subtotal = lines.reduce((sum, l) => sum + l.price, 0);
  send(201, {
    id: randomUUID(),
    created_at: new Date().toISOString(),
    lines,
    subtotal: Math.round(subtotal * 100) / 100,
    total: priceWithTax(subtotal),
  });
});

const port = Number(process.env.PORT ?? 3000);
app.listen(port, () => console.log(`shop-api listening on http://127.0.0.1:${port}`));

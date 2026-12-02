# Example: a Node API

A small shop API (`server.mjs`) with no dependencies. `pin.yaml` and `.pin/` freeze what its endpoints answer today: products, a 404, sorting, and orders with tax.

Run the check from this folder:

```bash
npx pin-anything check
```

```
ok       api/health
ok       api/list-products
...
9 unchanged, 0 changed, 0 missing, 0 failed.
```

## Try a refactor that looks harmless

In `server.mjs`, compute the order total by adding up each line's price with tax, instead of taxing the subtotal:

```diff
-    total: priceWithTax(subtotal),
+    total: lines.reduce((sum, l) => sum + priceWithTax(l.price), 0),
```

Every endpoint still answers, and the order still looks right. `pin check` finds the cent that went missing:

```
changed  api/create-order: 1 change
  ~ body.total: 64.25 → 64.24
8 unchanged, 1 changed, 0 missing, 0 failed.
```

The order's `id` and `created_at` change on every request, yet the check does not report them: pin-anything masks timestamps and UUIDs before it compares. The `x-request-id` header is dropped the same way.

## How this folder was made

```bash
npx pin-anything discover --write   # proposed the four routes it found
# reviewed pin.yaml: real ids, real order bodies, error cases
npx pin-anything capture
```

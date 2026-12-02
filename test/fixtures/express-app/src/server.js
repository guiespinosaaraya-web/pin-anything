const express = require("express");
const users = require("./routes/users");
const app = express();
app.get("/health", (req, res) => res.json({ ok: true }));
app.use("/users", users);
app.get('/products/:productId/reviews', (req, res) => res.json([]));
app.listen(process.env.PORT ?? 3000);

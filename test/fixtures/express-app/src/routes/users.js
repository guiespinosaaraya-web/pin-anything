const router = require("express").Router();
router.get(`/users`, (req, res) => res.json([]));
router.post("/users", (req, res) => res.status(201).json({}));
router.delete("/users/:id", (req, res) => res.status(204).end());
router.get("/users", (req, res) => res.json([])); // duplicate on purpose
module.exports = router;

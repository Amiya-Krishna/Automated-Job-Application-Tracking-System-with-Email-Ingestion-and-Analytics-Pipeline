const router = require("express").Router();
const prisma = require("../lib/prisma");

const parseId = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// GET /api/filters -> caller's saved search filter presets
router.get("/", async (req, res) => {
  try {
    const rows = await prisma.savedJobFilter.findMany({
      where: { userId: req.user.id },
      orderBy: { createdAt: "desc" },
      take: 30,
    });
    res.json({ data: rows });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/filters -> save a filter preset for caller
router.post("/", async (req, res) => {
  try {
    const b = req.body || {};
    const name = typeof b.name === "string" ? b.name.trim() : "";
    if (!name) return res.status(400).json({ message: "Filter name is required" });
    if (!b.filters || typeof b.filters !== "object" || Array.isArray(b.filters)) {
      return res.status(400).json({ message: "filters object is required" });
    }
    const created = await prisma.savedJobFilter.create({
      data: {
        userId: req.user.id,
        name: name.slice(0, 80),
        filters: b.filters,
      },
    });
    res.status(201).json({ data: created });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /api/filters/:id -> delete caller's saved filter preset
router.delete("/:id", async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid filter id" });
    const result = await prisma.savedJobFilter.deleteMany({ where: { id, userId: req.user.id } });
    if (result.count === 0) return res.status(404).json({ message: "Saved filter not found" });
    res.json({ message: "Saved filter deleted" });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

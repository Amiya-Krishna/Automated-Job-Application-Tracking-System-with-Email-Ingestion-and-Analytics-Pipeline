const router = require("express").Router();
const prisma = require("../lib/prisma");
const { visibleJobsWhere } = require("../services/visibility");

const CATEGORIES = ["general", "interest", "recruiter", "prep", "feedback"];
const parseId = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// GET /api/notes?jobId=&trackedJobId= -> strictly caller's private notes
router.get("/", async (req, res) => {
  try {
    const where = { userId: req.user.id };
    if (req.query.jobId !== undefined) {
      const jobId = parseId(req.query.jobId);
      if (!jobId) return res.status(400).json({ message: "Invalid jobId" });
      where.jobId = BigInt(jobId);
    }
    if (req.query.trackedJobId !== undefined) {
      const trackedJobId = parseId(req.query.trackedJobId);
      if (!trackedJobId) return res.status(400).json({ message: "Invalid trackedJobId" });
      where.trackedJobId = trackedJobId;
    }
    const notes = await prisma.jobNote.findMany({
      where,
      include: {
        job: { select: { id: true, title: true, companies: { select: { name: true } } } },
        trackedJob: { select: { id: true, role: true, company: true } },
      },
      orderBy: { updatedAt: "desc" },
      take: 200,
    });
    res.json({ data: notes });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/notes -> create a private note for caller
router.post("/", async (req, res) => {
  try {
    const b = req.body || {};
    const content = typeof b.content === "string" ? b.content.trim() : "";
    if (!content) return res.status(400).json({ message: "Note content is required" });
    if (content.length > 5000) return res.status(400).json({ message: "Note must be under 5000 characters" });

    const category = CATEGORIES.includes(String(b.category || "").toLowerCase())
      ? String(b.category).toLowerCase()
      : "general";

    let jobId = null;
    if (b.jobId !== undefined && b.jobId !== null && b.jobId !== "") {
      jobId = parseId(b.jobId);
      if (!jobId) return res.status(400).json({ message: "Invalid jobId" });
      const visible = await prisma.jobs.findFirst({
        where: { AND: [{ id: BigInt(jobId) }, visibleJobsWhere(req.user.id, req.user.role)] },
        select: { id: true },
      });
      if (!visible) return res.status(404).json({ message: "Job not found" });
    }

    let trackedJobId = null;
    if (b.trackedJobId !== undefined && b.trackedJobId !== null && b.trackedJobId !== "") {
      trackedJobId = parseId(b.trackedJobId);
      if (!trackedJobId) return res.status(400).json({ message: "Invalid trackedJobId" });
      const ownTracked = await prisma.trackedJob.findFirst({
        where: { id: trackedJobId, userId: req.user.id },
        select: { id: true, engineJobId: true },
      });
      if (!ownTracked) return res.status(404).json({ message: "Tracked job not found" });
      if (!jobId && ownTracked.engineJobId) jobId = Number(ownTracked.engineJobId);
    }

    if (!jobId && !trackedJobId) {
      return res.status(400).json({ message: "jobId or trackedJobId is required" });
    }

    const created = await prisma.jobNote.create({
      data: {
        userId: req.user.id,
        jobId: jobId ? BigInt(jobId) : null,
        trackedJobId,
        category,
        content,
      },
    });
    res.status(201).json({ data: created });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// PATCH /api/notes/:id -> update caller's own note only
router.patch("/:id", async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid note id" });
    const existing = await prisma.jobNote.findFirst({ where: { id, userId: req.user.id } });
    if (!existing) return res.status(404).json({ message: "Note not found" });

    const data = { updatedAt: new Date() };
    if (typeof req.body?.content === "string") {
      const clean = req.body.content.trim();
      if (!clean) return res.status(400).json({ message: "Note content cannot be empty" });
      data.content = clean.slice(0, 5000);
    }
    if (req.body?.category !== undefined) {
      const cat = String(req.body.category).toLowerCase();
      if (CATEGORIES.includes(cat)) data.category = cat;
    }

    const updated = await prisma.jobNote.update({ where: { id }, data });
    res.json({ data: updated });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /api/notes/:id -> delete caller's own note only
router.delete("/:id", async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid note id" });
    const result = await prisma.jobNote.deleteMany({ where: { id, userId: req.user.id } });
    if (result.count === 0) return res.status(404).json({ message: "Note not found" });
    res.json({ message: "Note deleted" });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

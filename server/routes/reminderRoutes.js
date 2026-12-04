const router = require("express").Router();
const prisma = require("../lib/prisma");
const { visibleJobsWhere } = require("../services/visibility");

const REMINDER_TYPES = [
  "follow_up",
  "interview_prep",
  "assessment_deadline",
  "application_deadline",
];

const parseId = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// GET /api/reminders?filter=all|upcoming|overdue|completed&jobId=&trackedJobId=
router.get("/", async (req, res) => {
  try {
    const now = new Date();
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

    const filter = String(req.query.filter || "all").toLowerCase();
    if (filter === "upcoming") {
      where.completedAt = null;
      where.dueAt = { gte: now };
    } else if (filter === "overdue") {
      where.completedAt = null;
      where.dueAt = { lt: now };
    } else if (filter === "completed") {
      where.completedAt = { not: null };
    }

    const [rows, allOpen] = await Promise.all([
      prisma.jobReminder.findMany({
        where,
        include: {
          job: { select: { id: true, title: true, companies: { select: { name: true } } } },
          trackedJob: { select: { id: true, role: true, company: true, status: true } },
        },
        orderBy: { dueAt: "asc" },
        take: 200,
      }),
      prisma.jobReminder.findMany({
        where: { userId: req.user.id },
        select: { dueAt: true, completedAt: true },
      }),
    ]);

    let upcomingCount = 0;
    let overdueCount = 0;
    let completedCount = 0;
    for (const r of allOpen) {
      if (r.completedAt) completedCount += 1;
      else if (new Date(r.dueAt) < now) overdueCount += 1;
      else upcomingCount += 1;
    }

    const enriched = rows.map((r) => ({
      ...r,
      statusBucket: r.completedAt ? "completed" : new Date(r.dueAt) < now ? "overdue" : "upcoming",
    }));

    res.json({
      data: enriched,
      meta: { upcoming: upcomingCount, overdue: overdueCount, completed: completedCount },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/reminders -> create a personal follow-up/prep/deadline reminder
router.post("/", async (req, res) => {
  try {
    const b = req.body || {};
    const title = typeof b.title === "string" ? b.title.trim() : "";
    if (!title) return res.status(400).json({ message: "Reminder title is required" });

    const dueAt = new Date(b.dueAt);
    if (!b.dueAt || Number.isNaN(dueAt.getTime())) {
      return res.status(400).json({ message: "A valid dueAt date/time is required" });
    }

    const type = REMINDER_TYPES.includes(String(b.type || "").toLowerCase())
      ? String(b.type).toLowerCase()
      : "follow_up";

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

    const created = await prisma.jobReminder.create({
      data: {
        userId: req.user.id,
        jobId: jobId ? BigInt(jobId) : null,
        trackedJobId,
        title: title.slice(0, 200),
        type,
        dueAt,
        notes: typeof b.notes === "string" && b.notes.trim() ? b.notes.trim().slice(0, 2000) : null,
      },
    });

    res.status(201).json({ data: created });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// PATCH /api/reminders/:id -> update or mark completed/reopened (caller's own only)
router.patch("/:id", async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid reminder id" });
    const existing = await prisma.jobReminder.findFirst({ where: { id, userId: req.user.id } });
    if (!existing) return res.status(404).json({ message: "Reminder not found" });

    const b = req.body || {};
    const data = {};
    if (typeof b.title === "string" && b.title.trim()) data.title = b.title.trim().slice(0, 200);
    if (b.type !== undefined && REMINDER_TYPES.includes(String(b.type).toLowerCase())) {
      data.type = String(b.type).toLowerCase();
    }
    if (b.dueAt !== undefined) {
      const d = new Date(b.dueAt);
      if (Number.isNaN(d.getTime())) return res.status(400).json({ message: "Invalid dueAt date" });
      data.dueAt = d;
    }
    if ("notes" in b) data.notes = typeof b.notes === "string" && b.notes.trim() ? b.notes.trim().slice(0, 2000) : null;
    if (b.completed === true) data.completedAt = new Date();
    else if (b.completed === false) data.completedAt = null;

    const updated = await prisma.jobReminder.update({ where: { id }, data });
    res.json({ data: updated });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// DELETE /api/reminders/:id -> delete caller's own reminder only
router.delete("/:id", async (req, res) => {
  try {
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid reminder id" });
    const result = await prisma.jobReminder.deleteMany({ where: { id, userId: req.user.id } });
    if (result.count === 0) return res.status(404).json({ message: "Reminder not found" });
    res.json({ message: "Reminder deleted" });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

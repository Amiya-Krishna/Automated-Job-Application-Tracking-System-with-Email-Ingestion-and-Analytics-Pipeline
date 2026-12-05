const router = require("express").Router();
const prisma = require("../lib/prisma");
const { normalize } = require("../services/textUtils");
const { visibleJobsWhere, isAdminRole } = require("../services/visibility");

const realJobs = (userId, role = "user") => ({ AND: [visibleJobsWhere(userId, role), { status: { not: "duplicate" } }] });

async function ownTrackedCompanyKeys(userId) {
  const rows = await prisma.trackedJob.findMany({
    where: { userId, deletedAt: null },
    select: { company: true },
    distinct: ["company"],
  });
  return [...new Set(rows.map((r) => normalize(r.company)).filter(Boolean))];
}

const visibleCompaniesWhere = (userId, trackedKeys, role = "user") =>
  isAdminRole(role)
    ? {}
    : {
        OR: [
          { jobs: { some: realJobs(userId, role) } },
          ...(trackedKeys.length ? [{ normalized_name: { in: trackedKeys } }] : []),
        ],
      };

// GET /api/companies?search=acme&page=1&pageSize=25
router.get("/", async (req, res) => {
  try {
    const { search, page = 1, pageSize = 25 } = req.query;
    const pageNum = Math.max(1, Number(page) || 1);
    const pageSizeNum = Math.min(100, Math.max(1, Number(pageSize) || 25));
    const admin = isAdminRole(req.user.role);
    const trackedKeys = admin ? [] : await ownTrackedCompanyKeys(req.user.id);

    const and = [visibleCompaniesWhere(req.user.id, trackedKeys, req.user.role)];
    if (search) {
      and.push({
        OR: [
          { name: { contains: String(search), mode: "insensitive" } },
          { domain: { contains: String(search), mode: "insensitive" } },
        ],
      });
    }
    const where = { AND: and };

    const [companies, total] = await Promise.all([
      prisma.companies.findMany({
        where,
        include: { _count: { select: { jobs: { where: realJobs(req.user.id, req.user.role) } } } },
        orderBy: { name: "asc" },
        skip: (pageNum - 1) * pageSizeNum,
        take: pageSizeNum,
      }),
      prisma.companies.count({ where }),
    ]);

    res.json({
      data: companies.map((c) => ({
        id: c.id,
        name: c.name,
        normalizedName: c.normalized_name,
        domain: c.domain,
        createdAt: c.created_at,
        // only jobs THIS user may see
        jobCount: c._count.jobs,
      })),
      meta: { page: pageNum, pageSize: pageSizeNum, total },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/companies/:id -> a company with its most recent jobs THIS user may see.
router.get("/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(404).json({ message: "Company not found" });
    const admin = isAdminRole(req.user.role);
    const trackedKeys = admin ? [] : await ownTrackedCompanyKeys(req.user.id);

    const company = await prisma.companies.findFirst({
      where: { AND: [{ id }, visibleCompaniesWhere(req.user.id, trackedKeys, req.user.role)] },
      include: {
        jobs: {
          where: realJobs(req.user.id, req.user.role),
          select: {
            id: true,
            title: true,
            status: true,
            location: true,
            remote_type: true,
            posted_at: true,
            source_url: true,
          },
          orderBy: { scraped_at: "desc" },
          take: 25,
        },
      },
    });

    // not visible == not found (no existence oracle for other users' private companies)
    if (!company) return res.status(404).json({ message: "Company not found" });
    res.json({ data: company });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

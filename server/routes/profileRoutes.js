const router = require("express").Router();
const prisma = require("../lib/prisma");
const auth = require("../middleware/authMiddleware");
const { isAdminRole } = require("../services/visibility");

// STRICT PRIVACY: Admin accounts must NOT store or expose candidate resume, skills,
// or professional experience fields. Admins use GET/PATCH /api/admin/profile instead.
function forbidAdminCandidateProfile(req, res) {
  if (isAdminRole(req.user?.role)) {
    res.status(403).json({
      message: "Candidate profile and resume storage are not available for administrator accounts.",
      code: "admin_no_candidate_profile",
    });
    return true;
  }
  return false;
}

// GET /api/profile — the authenticated user's own candidate profile only.
router.get("/", auth, async (req, res) => {
  try {
    if (forbidAdminCandidateProfile(req, res)) return;
    const profile = await prisma.user_profile.findUnique({
      where: { user_id: req.user.id },
    });

    // Autofill: a blank name/email in the profile form falls back to the account's own
    // name and email (never stored until the user saves). `prefilled` tells clients which.
    const account = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true, email: true } });
    const base = profile || { id: null, user_id: req.user.id, resume_text: null, skills: [], experience_years: null };
    const full_name = (base.full_name || "").trim() || account?.name || "";
    const email = (base.email || "").trim() || account?.email || "";
    const prefilled = full_name !== (base.full_name || "") || email !== (base.email || "");
    res.json({ data: { ...base, full_name, email, prefilled } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// POST /api/profile — upsert scoped to the authenticated user.
router.post("/", auth, async (req, res) => {
  try {
    if (forbidAdminCandidateProfile(req, res)) return;
    const {
      fullName,
      email,
      resumeText,
      skills = [],
      experienceYears,
    } = req.body;

    const existing = await prisma.user_profile.findUnique({
      where: { user_id: req.user.id },
    });

    if (existing) {
      await prisma.user_profile.update({
        where: { id: existing.id },
        data: {
          full_name: fullName,
          email,
          resume_text: resumeText,
          skills,
          experience_years: experienceYears,
          updated_at: new Date(),
        },
      });

      return res.json({ status: "updated" });
    }

    await prisma.user_profile.create({
      data: {
        user_id: req.user.id,
        full_name: fullName,
        email,
        resume_text: resumeText,
        skills,
        experience_years: experienceYears,
      },
    });

    res.status(201).json({ status: "created" });

  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;

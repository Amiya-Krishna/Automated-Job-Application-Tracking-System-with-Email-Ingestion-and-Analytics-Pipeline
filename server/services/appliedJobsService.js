// Normalizes "applied jobs" into one shape for the client, without
// blindly UNIONing incompatible tables.
//
// TrackedJob already IS the unified per-user record for manual, extension,
// and Gmail sources (see jobRoutes.js / gmailRoutes.js — all three write
// into tracked_jobs, distinguished by source_name). The one genuinely
// separate table is `applications`, the automated apply-engine's own
// record — it has no user_id (it's keyed 1:1 to a `jobs` row, not to a
// person; see the multi-user audit notes in server.js) — so it cannot be
// safely queried "by user" on its own. Instead, for each user we only
// look up an `applications` row when it's tied to a `jobs` row THIS
// user's own TrackedJob.engine_job_id points to. That keeps the join
// correctly scoped to data the user actually owns, and folds the engine
// application's status into the same row as the tracked job — one row
// per job, never a duplicate.
const prisma = require("../lib/prisma");

async function getAppliedJobsForUser(userId) {
  const trackedJobs = await prisma.trackedJob.findMany({
    where: { userId, deletedAt: null },
    orderBy: { applicationDate: "desc" },
  });

  const engineJobIds = trackedJobs
    .map((t) => t.engineJobId)
    .filter((id) => id !== null && id !== undefined);

  const [profile, scores, applications] = await Promise.all([
    prisma.user_profile.findUnique({ where: { user_id: userId } }),
    engineJobIds.length
      ? prisma.match_scores.findMany({
          where: { job_id: { in: engineJobIds }, method: "tfidf" },
        })
      : Promise.resolve([]),
    engineJobIds.length
      ? prisma.applications.findMany({
          where: { job_id: { in: engineJobIds } },
        })
      : Promise.resolve([]),
  ]);

  const scoreByJobId = new Map();
  if (profile) {
    for (const s of scores) {
      if (s.profile_id === profile.id) {
        scoreByJobId.set(String(s.job_id), Number(s.score));
      }
    }
  }

  const applicationByJobId = new Map(
    applications.map((a) => [String(a.job_id), a]),
  );

  const trackedIds = trackedJobs.map((t) => t.id);
  const [notesRows, remindersRows, historyRows] = await Promise.all([
    trackedIds.length && prisma.jobNote && typeof prisma.jobNote.findMany === "function"
      ? prisma.jobNote.findMany({ where: { userId, trackedJobId: { in: trackedIds } }, select: { trackedJobId: true } }).catch(() => [])
      : Promise.resolve([]),
    trackedIds.length && prisma.jobReminder && typeof prisma.jobReminder.findMany === "function"
      ? prisma.jobReminder.findMany({ where: { userId, trackedJobId: { in: trackedIds }, completedAt: null }, select: { trackedJobId: true } }).catch(() => [])
      : Promise.resolve([]),
    trackedIds.length && prisma.applicationHistory && typeof prisma.applicationHistory.findMany === "function"
      ? prisma.applicationHistory.findMany({ where: { userId, trackedJobId: { in: trackedIds } }, select: { trackedJobId: true } }).catch(() => [])
      : Promise.resolve([]),
  ]);

  const countBy = (rows) => {
    const m = new Map();
    for (const r of rows) m.set(r.trackedJobId, (m.get(r.trackedJobId) || 0) + 1);
    return m;
  };
  const notesCountMap = countBy(notesRows);
  const remindersCountMap = countBy(remindersRows);
  const historyCountMap = countBy(historyRows);

  return trackedJobs.map((t) => {
    const engineJobIdStr = t.engineJobId ? String(t.engineJobId) : null;
    const engineApplication = engineJobIdStr
      ? applicationByJobId.get(engineJobIdStr)
      : undefined;

    return {
      id: `tracked-${t.id}`,
      trackedJobId: t.id,
      title: t.role,
      company: t.company,
      location: t.location || null,
      remoteType: t.remoteType || null,
      experienceLevel: t.experienceLevel || null,
      jobType: t.jobType || null,
      salaryText: t.salaryText || null,
      status: t.status || "Applied",
      source: t.sourceName || "manual",
      platform: t.platform || null,
      appliedDate: t.applicationDate,
      interviewDate: t.interviewDate || null,
      notes: t.notes || null,
      updatedAt: t.updatedAt || t.createdAt || null,
      matchScore: engineJobIdStr ? scoreByJobId.get(engineJobIdStr) ?? null : null,
      sourceUrl: t.sourceUrl || null,
      engineJobId: engineJobIdStr,
      engineApplicationStatus: engineApplication ? engineApplication.status : null,
      notesCount: notesCountMap.get(t.id) || 0,
      remindersCount: remindersCountMap.get(t.id) || 0,
      historyCount: historyCountMap.get(t.id) || 0,
    };
  });
}

module.exports = { getAppliedJobsForUser };

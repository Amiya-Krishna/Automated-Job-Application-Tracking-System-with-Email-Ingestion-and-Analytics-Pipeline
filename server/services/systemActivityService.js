const prisma = require("../lib/prisma");

/**
 * Best-effort system activity logger for the Admin Overview feed.
 * Never throws or blocks the primary request path, and tolerates minimal
 * mock Prisma objects in unit tests.
 */
async function logSystemActivity({ actorUserId = null, actorRole = "SYSTEM", action, targetType = null, targetId = null, summary }, db = prisma) {
  try {
    if (!db || !db.systemActivity || typeof db.systemActivity.create !== "function") return null;
    return await db.systemActivity.create({
      data: {
        actorUserId: actorUserId != null ? Number(actorUserId) : null,
        actorRole: String(actorRole || "SYSTEM").slice(0, 15).toUpperCase(),
        action: String(action || "event").slice(0, 60),
        targetType: targetType ? String(targetType).slice(0, 40) : null,
        targetId: targetId != null ? String(targetId).slice(0, 64) : null,
        summary: String(summary || action || "System event").slice(0, 255),
      },
    });
  } catch (err) {
    console.warn("[systemActivity] skipped:", err?.code || err?.message || "error");
    return null;
  }
}

module.exports = { logSystemActivity };

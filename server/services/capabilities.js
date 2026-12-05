const { isAdminRole } = require("./visibility");

const TRACKED_STATUSES = [
  "Interested",
  "Applied",
  "Interview Scheduled",
  "Assessment",
  "Offer Received",
  "Rejected",
  "Withdrawn",
];

/**
 * Authoritative feature capability map derived from backend role enforcement.
 * Clients consume GET /api/auth/capabilities rather than hardcoding role rules
 * independently, while retaining safe offline fallbacks on transient network errors.
 */
function buildCapabilitiesForRole(role) {
  const isAdmin = isAdminRole(role);
  return {
    role: isAdmin ? "admin" : "user",
    portal: isAdmin ? "admin" : "user",
    features: {
      userDashboard: !isAdmin,
      matchedJobs: !isAdmin,
      bookmarks: !isAdmin,
      applications: !isAdmin,
      jobNotes: !isAdmin,
      reminders: !isAdmin,
      resumes: !isAdmin,
      resumeTailoring: !isAdmin,
      candidateProfile: !isAdmin,
      personalAnalytics: !isAdmin,
      gmailImport: true,
      companies: true,
      sources: true,
      notifications: true,
      adminOverview: isAdmin,
      adminUsers: isAdmin,
      adminJobs: isAdmin,
      adminDiscovery: isAdmin,
      adminProfile: isAdmin,
      adminDeleteCompanies: isAdmin,
      adminDeleteSources: isAdmin,
    },
    trackedStatuses: TRACKED_STATUSES,
  };
}

module.exports = {
  TRACKED_STATUSES,
  buildCapabilitiesForRole,
};

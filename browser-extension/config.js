// Default backend URL and Web App URL (overridable from chrome.storage.local),
// plus shared constants and formatters across MV3 modules.
export const DEFAULT_API_BASE_URL =
  "https://job-application-tracker-portal-o1ls.onrender.com/api";
export const DEFAULT_WEB_APP_URL =
  "https://job-application-tracker-portal-ten.vercel.app";

export const STATUS_OPTIONS = [
  "Interested",
  "Applied",
  "Interview Scheduled",
  "Assessment",
  "Offer Received",
  "Rejected",
  "Withdrawn",
];

export const SOURCE_LABEL = {
  linkedin: "LinkedIn",
  indeed: "Indeed",
  naukri: "Naukri",
  internshala: "Internshala",
  wellfound: "Wellfound",
  unstop: "Unstop",
};

export async function getApiBaseUrl() {
  const { apiBaseUrl } = await chrome.storage.local.get("apiBaseUrl");
  return (apiBaseUrl || DEFAULT_API_BASE_URL).replace(/\/+$/, "");
}

export async function getWebAppUrl() {
  const { webAppUrl } = await chrome.storage.local.get("webAppUrl");
  return (webAppUrl || DEFAULT_WEB_APP_URL).replace(/\/+$/, "");
}

export function formatDate(value) {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

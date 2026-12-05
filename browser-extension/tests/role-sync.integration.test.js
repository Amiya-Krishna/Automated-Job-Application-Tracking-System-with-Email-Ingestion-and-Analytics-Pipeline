import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { LINKEDIN_HTML, LI_URL, loadPage, mockChrome } from "./helpers.js";

const dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(dir, "..");
const read = (f) => readFileSync(path.join(root, f), "utf8");

test("ui-errors classifies admin_no_resumes and admin_no_candidate_profile as non-retryable role notices", () => {
  const dom = loadPage("<html></html>", "https://example.com", { scripts: ["ui-errors.js"] });
  const E = dom.window.TrackTrailErrors;
  const r1 = E.describe({ ok: false, code: "admin_no_resumes", error: "Admins do not have resumes" });
  assert.equal(r1.kind, "validation");
  assert.equal(r1.retryable, false);
  assert.match(r1.message, /Candidate|user/i);

  const r2 = E.describe({ ok: false, code: "admin_no_candidate_profile", error: "Admins do not have candidate profiles" });
  assert.equal(r2.kind, "validation");
  assert.equal(r2.retryable, false);
});

test("dashboard.html synchronizes Matched Jobs filters, Saved Jobs, Reminders, and 7 status options", () => {
  const html = read("dashboard.html");
  for (const id of [
    "roleBanner",
    "matchedSearch",
    "matchedVisibility",
    "matchedSource",
    "matchedRemote",
    "matchedSort",
    "matchedMinScore",
    "savedTab",
    "remindersTab",
    "reminderCreateForm",
  ]) {
    assert.match(html, new RegExp(`id="${id}"`), `Missing #${id} in dashboard.html`);
  }
  // Obsolete matchedStatus filter is removed
  assert.doesNotMatch(html, /id="matchedStatus"/);
  for (const st of ["Interested", "Applied", "Interview Scheduled", "Assessment", "Offer Received", "Rejected", "Withdrawn"]) {
    assert.match(html, new RegExp(`data-status="${st}"`), `Missing status chip ${st}`);
  }
});

test("dashboard.js syncs capabilities and disables candidate-only loaders for Admin accounts", () => {
  const js = read("dashboard.js");
  assert.match(js, /GET_CAPABILITIES/);
  assert.match(js, /isAdminAccount\(\)/);
  assert.match(js, /\/bookmarks/);
  assert.match(js, /\/reminders/);
  assert.match(js, /\/jobs\/track\//);
  assert.match(js, /\/history/);
  // Ensures JSON Content-Type is sent cleanly for Express req.body parsing
  assert.match(js, /"Content-Type"/);
});

test("background.js exposes GET_CAPABILITIES with safe offline role fallback and never references admin-only routes", () => {
  const bg = read("background.js");
  assert.match(bg, /case "GET_CAPABILITIES":/);
  assert.match(bg, /\/auth\/capabilities/);
  assert.match(bg, /defaultCapabilities/);
  assert.doesNotMatch(bg, /["'`]\/admin\b|\/api\/admin|\/scrape\b/);
});

test("popup.html and popup.js synchronize canonical job statuses and warn Admins", () => {
  const html = read("popup.html");
  const js = read("popup.js");
  for (const st of ["Interested", "Applied", "Interview Scheduled", "Assessment", "Offer Received", "Rejected", "Withdrawn"]) {
    assert.match(html, new RegExp(`<option[^>]*>${st}</option>`), `Missing popup status ${st}`);
  }
  assert.match(js, /GET_CAPABILITIES/);
  assert.match(js, /Admin mode/);
});

test("tailor-panel.js handles admin_no_resumes cleanly without showing 'Add your resume' link", () => {
  const chrome = mockChrome((m) =>
    m.type === "RESUME_ANALYZE"
      ? { ok: false, code: "admin_no_resumes", error: "Only candidate accounts can tailor resumes." }
      : { ok: true },
  );
  const dom = loadPage(LINKEDIN_HTML, LI_URL, {
    scripts: ["ui-errors.js", "jd-extract.js", "tailor-panel.js"],
    chrome,
  });
  const panel = dom.window.TrackTrailPanel.createPanel({
    doc: dom.window.document,
    chromeApi: chrome,
    extract: dom.window.TrackTrailExtract,
    hostname: "www.linkedin.com",
    sleep: async () => {},
  });
  panel.open();
  const root = panel.host.shadowRoot;
  const analyzeBtn = [...root.querySelectorAll("button")].find((b) => b.textContent.startsWith("Analyze JD"));
  analyzeBtn.click();
  return new Promise((r) => setTimeout(r, 25)).then(() => {
    assert.match(root.textContent, /Candidate|user|Only candidate/i);
    assert.doesNotMatch(root.textContent, /Add your resume in TrackTrail/);
  });
});

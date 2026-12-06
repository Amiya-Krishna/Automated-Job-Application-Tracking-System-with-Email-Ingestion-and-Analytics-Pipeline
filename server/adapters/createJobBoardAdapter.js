const { chromium } = require("playwright");
const { getScrapeTimeouts, classifyScrapeError } = require("../services/jobBoards/browserUtils");
const { parseSafeDate } = require("../services/textUtils");

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;

// Shared Playwright-based discovery adapter for job boards (LinkedIn, Indeed, Naukri, Internshala, Wellfound, Unstop).
// `scrape(query, context, { location, limit })` does the board-specific work.
function createJobBoardAdapter({ name, label, scrape }) {
  async function discover({ query, location, limit }) {
    const startedAt = Date.now();
    const parsedLimit = Math.min(Math.max(Number(limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
    const { navigationTimeoutMs } = getScrapeTimeouts();
    let browser;
    let context;
    try {
      browser = await chromium.launch({
        headless: process.env.PLAYWRIGHT_HEADLESS !== "false",
        timeout: navigationTimeoutMs,
      });
      context = await browser.newContext({
        userAgent:
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
          "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        viewport: { width: 1366, height: 850 },
        locale: "en-US",
      });
      if (typeof context.setDefaultNavigationTimeout === "function") {
        context.setDefaultNavigationTimeout(navigationTimeoutMs);
      }

      const jobs = await scrape(query, context, { location, limit: parsedLimit });
      const normalized = (Array.isArray(jobs) ? jobs : [])
        .filter((job) => job && job.title && job.sourceUrl && job.company)
        .map((job) => ({
          ...job,
          sourceName: name,
          description: job.description || "",
          remoteType: job.remoteType || null,
          externalJobId: job.externalJobId || job.sourceUrl,
          postedAt: parseSafeDate(job.postedAt) || null,
        }));

      return {
        source: name,
        status: "ok",
        errorCategory: null,
        message: null,
        jobs: normalized,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      // a bot-check wall is expected, not a bug: report it as "blocked"
      if (err && (err.constructor?.name === "BlockedError" || err.name === "BlockedError")) {
        return {
          source: name,
          status: "blocked",
          errorCategory: "blocked",
          message: err.message,
          jobs: [],
          durationMs,
        };
      }
      const errorCategory = classifyScrapeError(err);
      return {
        source: name,
        status: "error",
        errorCategory,
        message: `${label} discovery failed: ${err.message}`,
        jobs: [],
        durationMs,
      };
    } finally {
      if (context) await context.close().catch(() => {});
      if (browser) await browser.close().catch(() => {});
    }
  }

  return { name, discover, AVAILABLE: true };
}

module.exports = { createJobBoardAdapter };

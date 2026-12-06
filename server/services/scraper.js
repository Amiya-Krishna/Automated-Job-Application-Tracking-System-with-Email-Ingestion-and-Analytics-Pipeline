// Scheduled scraper & LinkedIn/Indeed Playwright scrapers.
// Selectors below may drift over time as sites update markup; bot walls
// (Cloudflare, LinkedIn authwall) are explicitly detected and surfaced as
// BlockedError rather than silently reported as empty success.

const { chromium } = require("playwright");
const { ingestJob } = require("./ingestionService");
const {
  BlockedError,
  ScrapeError,
  getScrapeTimeouts,
  assertNotBlocked,
  gotoWithStrategy,
} = require("./jobBoards/browserUtils");

async function scrapeLinkedIn(searchQuery, context, options = {}) {
  const { navigationTimeoutMs, selectorWaitMs, detailTimeoutMs, detailLimit } = getScrapeTimeouts();
  const page = await context.newPage();

  try {
    const url =
      `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search` +
      `?keywords=${encodeURIComponent(searchQuery)}` +
      `${options.location ? `&location=${encodeURIComponent(options.location)}` : ""}&start=0`;

    const response = await gotoWithStrategy(page, url, { timeoutMs: navigationTimeoutMs, label: "LinkedIn" });
    await assertNotBlocked(page, "LinkedIn", response);

    const foundCards = await page
      .waitForSelector("h3.base-search-card__title, a.base-card__full-link", { timeout: selectorWaitMs })
      .then(() => true)
      .catch(() => false);

    if (!foundCards) {
      await assertNotBlocked(page, "LinkedIn");
      if (response && typeof response.status === "function" && response.status() >= 400) {
        throw new ScrapeError(`LinkedIn returned HTTP ${response.status()}`, "navigation");
      }
      const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 300) || "").catch(() => "");
      console.warn(
        `[scraper] LinkedIn returned 0 job cards (empty search or layout drift). Page text preview: ${JSON.stringify(bodyText)}`,
      );
      return [];
    }

    const cards = await page.$$eval(
      "h3.base-search-card__title, a.base-card__full-link",
      (nodes, limit) => {
        const seen = new Set();
        const results = [];

        for (const node of nodes) {
          let container = node.closest("li") || node.parentElement?.parentElement || node.parentElement;
          if (!container || seen.has(container)) continue;
          seen.add(container);

          const link = container.querySelector("a.base-card__full-link");
          const title =
            container.querySelector(".base-search-card__title")?.innerText?.trim() ||
            (link?.getAttribute("aria-label") || "").trim();

          results.push({
            title,
            company: container.querySelector(".base-search-card__subtitle")?.innerText?.trim(),
            location: container.querySelector(".job-search-card__location")?.innerText?.trim(),
            sourceUrl: link?.href?.split("?")[0],
            externalJobId: (link?.href?.match(/\/(?:view|jobs\/view)\/(\d+)/)?.[1]) || null,
          });
        }

        return results.slice(0, Math.max(1, Number(limit) || 25));
      },
      Math.max(1, Number(options.limit) || 25),
    );

    const results = [];
    for (const card of cards) {
      if (!card.title || !card.sourceUrl) continue;
      results.push({ ...card, description: "", sourceName: "linkedin" });
    }

    const detailMax = Math.min(detailLimit, results.length);
    for (let i = 0; i < detailMax; i += 1) {
      const id = results[i].externalJobId;
      if (!id) continue;
      try {
        const detailResp = await gotoWithStrategy(
          page,
          `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${id}`,
          { timeoutMs: Math.min(detailTimeoutMs, 20_000), label: "LinkedIn" },
        );
        await assertNotBlocked(page, "LinkedIn", detailResp);
        const detail = await page.evaluate(() => {
          const t = (sel) => document.querySelector(sel)?.innerText?.trim() || "";
          return {
            description: t(".show-more-less-html__markup") || t(".description__text"),
            salary: t(".salary.compensation__salary") || t(".compensation__salary"),
          };
        });
        if (detail.description) results[i].description = detail.description.slice(0, 30000);
        if (detail.salary) results[i].salaryText = detail.salary.slice(0, 255);
      } catch (err) {
        if (err instanceof BlockedError) break;
        console.warn(`[scraper] LinkedIn detail ${id} failed: ${err.message}`);
        break; // likely rate-limited: stop rather than hammer
      }
    }
    return results;
  } finally {
    await page.close().catch(() => {});
  }
}

async function scrapeIndeed(searchQuery, context, options = {}) {
  const { navigationTimeoutMs, selectorWaitMs } = getScrapeTimeouts();
  const page = await context.newPage();

  try {
    const url =
      `https://www.indeed.com/jobs?q=${encodeURIComponent(searchQuery)}` +
      `${options.location ? `&l=${encodeURIComponent(options.location)}` : ""}`;

    const response = await gotoWithStrategy(page, url, { timeoutMs: navigationTimeoutMs, label: "Indeed" });
    await assertNotBlocked(page, "Indeed", response);

    const foundCards = await page
      .waitForSelector("div.job_seen_beacon", { timeout: selectorWaitMs })
      .then(() => true)
      .catch(() => false);

    if (!foundCards) {
      // Indeed frequently renders Cloudflare "Additional Verification Required" after hydration.
      await assertNotBlocked(page, "Indeed");
      if (response && typeof response.status === "function" && response.status() >= 400) {
        throw new ScrapeError(`Indeed returned HTTP ${response.status()}`, "navigation");
      }
      const bodyText = await page.evaluate(() => document.body?.innerText?.slice(0, 300) || "").catch(() => "");
      console.warn(
        `[scraper] Indeed returned 0 job cards (empty search or layout drift). Page text preview: ${JSON.stringify(bodyText)}`,
      );
      return [];
    }

    const cards = await page.$$eval(
      "div.job_seen_beacon",
      (nodes, limit) =>
        nodes.slice(0, Math.max(1, Number(limit) || 25)).map((n) => {
          const link = n.querySelector("a.jcs-JobTitle, h2.jobTitle a");
          return {
            title:
              n.querySelector("h2.jobTitle span[title]")?.getAttribute("title")?.trim() ||
              n.querySelector("h2.jobTitle")?.innerText?.trim(),
            company: n.querySelector('[data-testid="company-name"]')?.innerText?.trim(),
            location: n.querySelector('[data-testid="text-location"]')?.innerText?.trim(),
            externalJobId: link?.getAttribute("data-jk") || n.getAttribute("data-jk"),
            sourceUrl: link?.href,
          };
        }),
      Math.max(1, Number(options.limit) || 25),
    );

    return cards
      .filter((c) => c.title && c.sourceUrl)
      .map((c) => ({ ...c, description: "", sourceName: "indeed" }));
  } finally {
    await page.close().catch(() => {});
  }
}

async function runScrapePass(searchQuery = "software engineer intern") {
  const context = await chromium.launchPersistentContext(
    process.env.PLAYWRIGHT_PROFILE_DIR || "./playwright-profile",
    {
      headless: process.env.PLAYWRIGHT_HEADLESS !== "false",
      userAgent:
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      viewport: { width: 1366, height: 850 },
      locale: "en-US",
    },
  );

  try {
    const [linkedinJobs, indeedJobs] = await Promise.all([
      scrapeLinkedIn(searchQuery, context).catch((e) => {
        console.error("[scraper] LinkedIn pass failed:", e.message);
        return [];
      }),
      scrapeIndeed(searchQuery, context).catch((e) => {
        console.error("[scraper] Indeed pass failed:", e.message);
        return [];
      }),
    ]);

    let ingested = 0;
    for (const job of [...linkedinJobs, ...indeedJobs]) {
      try {
        await ingestJob(job);
        ingested += 1;
      } catch (err) {
        console.error(`[scraper] ingest failed for "${job.title}":`, err.message);
      }
    }

    console.log(`[scraper] pass complete — ${ingested}/${linkedinJobs.length + indeedJobs.length} ingested`);
    return ingested;
  } finally {
    await context.close().catch(() => {});
  }
}

if (require.main === module) {
  require("dotenv").config();
  runScrapePass(process.argv[2]).then(() => process.exit(0));
}

module.exports = { runScrapePass, scrapeLinkedIn, scrapeIndeed };

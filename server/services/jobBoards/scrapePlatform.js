// Shared Playwright flow for the platform-extractor based boards (Naukri,
// Internshala, Wellfound, Unstop):
//   1. open the search page(s) and wait for posting links,
//   2. run the shared list extractor in the page,
//   3. optionally open each posting (bounded) to fill description / salary / skills.
// Every step degrades gracefully: a blocked page returns a clear "blocked" error for
// that board only, a navigation timeout/network failure raises a categorized error when
// no listing URL succeeded, and a failed posting keeps the list-level data.
const fs = require("fs");
const path = require("path");
const { PLATFORMS, searchUrls } = require("./platforms");
const { parseSafeDate } = require("../textUtils");
const {
  BlockedError,
  ScrapeError,
  getScrapeTimeouts,
  assertNotBlocked,
  gotoWithStrategy,
} = require("./browserUtils");

const EXTRACTOR_SOURCE = fs.readFileSync(path.join(__dirname, "platformExtractors.js"), "utf8");

async function loadExtractors(page) {
  // CDP evaluate of a string is not subject to the site's CSP (unlike a <script> tag)
  await page.evaluate(EXTRACTOR_SOURCE);
}

function mergeDetail(card, d) {
  if (!d) return card;
  return {
    ...card,
    title: card.title || d.role,
    company: card.company || d.company,
    location: card.location || d.location,
    description: d.descriptionStructured || d.description || card.description || "",
    salaryText: card.salaryText || d.salaryText || null,
    skills: (card.skills && card.skills.length ? card.skills : d.skills) || [],
    postedAt: parseSafeDate(d.postedAt) || parseSafeDate(card.postedAt) || undefined,
  };
}

function makeScraper(name) {
  const { label, wait } = PLATFORMS[name];

  return async function scrape(query, context, { location, limit }) {
    const { navigationTimeoutMs, selectorWaitMs, detailTimeoutMs, detailLimit } = getScrapeTimeouts();
    const page = await context.newPage();
    const jobs = [];
    const seen = new Set();
    let hadSuccessfulPage = false;
    let lastListingError = null;

    try {
      for (const url of searchUrls(name, { query, location })) {
        if (jobs.length >= limit) break;
        try {
          const response = await gotoWithStrategy(page, url, { timeoutMs: navigationTimeoutMs, label });
          await assertNotBlocked(page, label, response);
          if (response && typeof response.status === "function" && response.status() >= 400) {
            throw new ScrapeError(`${label} returned HTTP ${response.status()}`, "navigation");
          }

          await page.waitForSelector(wait, { timeout: selectorWaitMs }).catch(() => {});
          // Re-check for delayed JS challenge / Cloudflare / login redirects after wait.
          await assertNotBlocked(page, label);

          await loadExtractors(page);
          const cards = await page.evaluate(
            ([key, opts]) => TrackTrailPlatforms.extractList(key, document, location, opts),
            [name, { limit }],
          );
          hadSuccessfulPage = true;

          for (const c of cards) {
            if (jobs.length >= limit) break;
            const k = c.externalJobId || c.sourceUrl;
            if (seen.has(k)) continue;
            seen.add(k);
            jobs.push({
              ...c,
              postedAt: parseSafeDate(c.postedAt) || undefined,
            });
          }
        } catch (err) {
          if (err instanceof BlockedError && !jobs.length) throw err;
          lastListingError = err;
          console.warn(`[scraper] ${label} listing ${url} failed: ${err.message}`);
        }
      }

      if (!jobs.length) {
        if (!hadSuccessfulPage && lastListingError) {
          throw lastListingError;
        }
        console.warn(`[scraper] ${label} returned 0 postings from loaded search page (empty search or layout change).`);
        return [];
      }

      // bounded, sequential detail pass (politeness + keeps runs short)
      const detailMax = Math.min(detailLimit, jobs.length);
      for (let i = 0; i < detailMax; i += 1) {
        try {
          const detailResp = await gotoWithStrategy(page, jobs[i].sourceUrl, {
            timeoutMs: detailTimeoutMs,
            label,
          });
          await assertNotBlocked(page, label, detailResp);
          await loadExtractors(page);
          const detail = await page.evaluate(
            (key) => TrackTrailPlatforms.extractDetail(key, document, location),
            name,
          );
          jobs[i] = mergeDetail(jobs[i], detail);
        } catch (err) {
          if (err instanceof BlockedError) break; // stop hammering a site that is blocking us
          console.warn(`[scraper] ${label} detail ${jobs[i].sourceUrl} failed: ${err.message}`);
        }
      }
      return jobs;
    } finally {
      await page.close().catch(() => {});
    }
  };
}

module.exports = { makeScraper, BlockedError, mergeDetail };

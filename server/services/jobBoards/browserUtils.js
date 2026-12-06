class BlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = "BlockedError";
    this.errorCategory = "blocked";
  }
}

class ScrapeTimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = "ScrapeTimeoutError";
    this.errorCategory = "timeout";
  }
}

class ScrapeError extends Error {
  constructor(message, errorCategory = "navigation") {
    super(message);
    this.name = "ScrapeError";
    this.errorCategory = errorCategory;
  }
}

function getScrapeTimeouts() {
  const navigationTimeoutMs = Math.min(
    120_000,
    Math.max(1000, Number(process.env.SCRAPE_NAVIGATION_TIMEOUT_MS) || 45_000),
  );
  const selectorWaitMs = Math.min(
    60_000,
    Math.max(100, Number(process.env.SCRAPE_SELECTOR_WAIT_MS) || 15_000),
  );
  const detailTimeoutMs = Math.min(
    60_000,
    Math.max(1000, Number(process.env.SCRAPE_DETAIL_TIMEOUT_MS) || 25_000),
  );
  const detailLimit = Math.max(0, Number(process.env.SCRAPE_DETAIL_LIMIT ?? 15));
  return { navigationTimeoutMs, selectorWaitMs, detailTimeoutMs, detailLimit };
}

const TITLE_BLOCK_RE =
  /just a moment|attention required|additional verification required|access denied|security (?:check|verification)|verify you are|cloudflare|robot or human/i;

const BODY_BLOCK_RE =
  /additional verification required|verify you are (?:a )?human|are you a robot|just a moment\.\.\.|checking your browser|enable javascript and cookies to continue|cf-browser-verification|cloudflare ray id|attention required!|pardon our interruption|unusual traffic from your computer|security (?:check|verification)|authwall|sign in to view more|join linkedin|datadome|px-captcha|access to this page has been denied|access denied|too many requests|rate limit exceeded/i;

const URL_BLOCK_RE =
  /\/authwall\b|\/checkpoint\/|\/cdn-cgi\/challenge|challenges\.cloudflare\.com|\/captcha/i;

function detectBotBlock({ title = "", bodyText = "", url = "", status = null, hasChallengeEl = false } = {}) {
  if (hasChallengeEl) return "bot-check / CAPTCHA challenge";
  if (status === 403 || status === 429) return `HTTP ${status} bot-check / access wall`;
  if (URL_BLOCK_RE.test(String(url || ""))) return "bot-check / access wall redirect";
  if (TITLE_BLOCK_RE.test(String(title || ""))) return "bot-check / access wall (Cloudflare/verification)";
  if (BODY_BLOCK_RE.test(String(bodyText || ""))) return "bot-check / access wall";
  return null;
}

async function assertNotBlocked(page, label, response = null) {
  const status = typeof response?.status === "function" ? response.status() : null;
  const url = typeof page?.url === "function" ? page.url() : "";
  const title = await page.title().catch(() => "");
  const snapshot = await page
    .evaluate(() => {
      const bodyText =
        document.body && document.body.innerText
          ? document.body.innerText.slice(0, 800)
          : "";
      const hasChallengeEl = Boolean(
        document.querySelector(
          'iframe[src*="challenges.cloudflare.com"], iframe[src*="captcha"], #challenge-running, #challenge-form, #cf-wrapper, [name="cf-turnstile-response"]',
        ),
      );
      return { bodyText, hasChallengeEl };
    })
    .catch(() => ({ bodyText: "", hasChallengeEl: false }));

  const reason = detectBotBlock({
    title,
    bodyText: snapshot.bodyText,
    url,
    status,
    hasChallengeEl: snapshot.hasChallengeEl,
  });
  if (reason) {
    throw new BlockedError(`${label} showed a ${reason}, so no jobs could be read.`);
  }
}

function classifyScrapeError(err) {
  if (!err) return "adapter_error";
  if (err instanceof BlockedError || err?.constructor?.name === "BlockedError") return "blocked";
  if (err instanceof ScrapeTimeoutError || err?.errorCategory === "timeout") return "timeout";
  if (err?.name === "TimeoutError" || /timed?\s*out|timeout\s+\d+ms/i.test(String(err.message || ""))) {
    return "timeout";
  }
  const msg = String(err.message || "");
  if (/Executable doesn't exist|Failed to launch/i.test(msg)) return "browser_unavailable";
  if (/net::ERR_|ENOTFOUND|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN/i.test(msg)) return "network";
  return err.errorCategory || "adapter_error";
}

function isTimeoutLike(err) {
  return classifyScrapeError(err) === "timeout";
}

async function gotoWithStrategy(page, url, { timeoutMs, label }) {
  if (typeof page.setDefaultNavigationTimeout === "function") {
    page.setDefaultNavigationTimeout(timeoutMs);
  }
  try {
    return await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
  } catch (err) {
    if (!isTimeoutLike(err)) {
      throw new ScrapeError(err.message, classifyScrapeError(err));
    }

    // Some sites stream HTML promptly while deferred scripts keep DOMContentLoaded pending.
    // Check if the document already committed; if not, fall back once to `waitUntil: "commit"`.
    const committed = await page
      .evaluate(() => Boolean(document.body && document.body.innerHTML && document.body.innerHTML.length > 0))
      .catch(() => false);
    const currentUrl = typeof page.url === "function" ? page.url() : "";

    if (committed && currentUrl && currentUrl !== "about:blank") {
      if (typeof page.waitForLoadState === "function") {
        await page.waitForLoadState("domcontentloaded", { timeout: 3000 }).catch(() => {});
      }
      return null;
    }

    try {
      const retryTimeout = Math.min(timeoutMs, 20_000);
      const res = await page.goto(url, { waitUntil: "commit", timeout: retryTimeout });
      if (typeof page.waitForLoadState === "function") {
        await page.waitForLoadState("domcontentloaded", { timeout: 4000 }).catch(() => {});
      }
      return res;
    } catch (retryErr) {
      throw new ScrapeTimeoutError(
        `${label} navigation timed out after ${timeoutMs}ms (${retryErr.message || err.message})`,
      );
    }
  }
}

module.exports = {
  BlockedError,
  ScrapeTimeoutError,
  ScrapeError,
  getScrapeTimeouts,
  detectBotBlock,
  assertNotBlocked,
  classifyScrapeError,
  gotoWithStrategy,
};

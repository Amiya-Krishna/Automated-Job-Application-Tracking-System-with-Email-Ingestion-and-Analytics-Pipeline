const crypto = require("crypto");
const { classifyJobInformation } = require("./jobClassifier");
const { normalizeJobUrl } = require("./jobUrl");
const {
  EMAIL_CATEGORIES,
  OPPORTUNITY_CATEGORIES,
  extractCompany,
  extractRole,
  parseFrom,
} = require("./emailRelevance");

const TRACKING_QUERY_PARAMS = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "utm_id",
  "trackingid", "refid", "trk", "trkinfo", "lipi", "midtoken", "midsig", "eid", "otptoken",
  "mc_cid", "mc_eid", "fbclid", "gclid", "msclkid", "vero_id", "vero_conv", "ref", "src",
  "s_cid", "cmpid", "gh_src", "__s",
]);

const KNOWN_REDIRECT_PARAMS = ["url", "u", "q", "target", "dest", "destination", "redirect", "redirect_url", "next", "r", "link", "to"];

const UTILITY_LINK_RE =
  /\b(unsubscribe|opt[-_ ]?out|manage[-_ ]?(?:alerts|preferences|notifications|subscriptions)|email[-_ ]?preferences|privacy[-_ ]?policy|terms[-_ ]?(?:of[-_ ]?service|and[-_ ]?conditions)|cookie[-_ ]?policy|help[-_ ]?center|support\.google|account\.google|feedback|report[-_ ]?spam|view[-_ ]?in[-_ ]?browser|open\.(?:substack|beehiiv|mail)|tracking\/open|wf\/open|pixel\b)\b/i;

const SOCIAL_PROFILE_SHARE_RE =
  /^https?:\/\/(?:www\.)?(?:facebook\.com|instagram\.com|twitter\.com\/intent|x\.com\/intent|youtube\.com|pinterest\.com|t\.me\/share)/i;

const APPLY_ANCHOR_RE =
  /\b(apply\s*now|apply\s*here|apply\s*on\s*|apply\s*for|view\s*job|view\s*opportunity|view\s*internship|view\s*details|view\s*opening|see\s*job|check\s*it\s*out|open\s*role|register\s*now|learn\s*more|read\s*more)\b/i;

function decodeHtmlEntities(str = "") {
  return String(str)
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    });
}

function decodeBase64Url(data) {
  if (!data) return "";
  try {
    const normalized = String(data).replace(/-/g, "+").replace(/_/g, "/");
    return Buffer.from(normalized, "base64").toString("utf8");
  } catch {
    return "";
  }
}

function decodeQuotedPrintable(input = "") {
  const s = String(input).replace(/=\r?\n/g, "");
  try {
    return s.replace(/=([0-9A-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  } catch {
    return s;
  }
}

function stripUnsafeHtml(html = "") {
  return String(html)
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|iframe|object|embed|svg)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<img[^>]*\b(?:width\s*=\s*["']?1["']?|height\s*=\s*["']?1["']?)[^>]*>/gi, " ");
}

function extractAnchorsFromHtml(html = "") {
  const cleaned = stripUnsafeHtml(html);
  const anchors = [];
  const re = /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    const rawHref = decodeHtmlEntities(m[1] || m[2] || m[3] || "").trim();
    const innerText = decodeHtmlEntities(String(m[4] || "").replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    if (!rawHref) continue;
    anchors.push({ href: rawHref, text: innerText, index: m.index });
  }
  return anchors;
}

function htmlToStructuredText(html = "") {
  let s = stripUnsafeHtml(html);
  // Inline anchors become "Anchor Text (href)" if the href is an HTTP(S) job-like URL and anchor is short/CTA
  s = s.replace(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi,
    (_, q1, q2, q3, body) => {
      const href = decodeHtmlEntities(q1 || q2 || q3 || "").trim();
      const label = decodeHtmlEntities(String(body || "").replace(/<[^>]+>/g, " "))
        .replace(/\s+/g, " ")
        .trim();
      if (/^https?:\/\//i.test(href) && !UTILITY_LINK_RE.test(`${href} ${label}`)) {
        return label ? `${label} [[URL:${href}]]` : `[[URL:${href}]]`;
      }
      return label || " ";
    },
  );
  s = s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<\/tr>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(?:p|div|li|h[1-6]|section|article|table|blockquote)>/gi, "\n")
    .replace(/<(?:p|div|h[1-6]|section|article|blockquote)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(s)
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Recursively walk a Gmail payload (including multipart & forwarded message/rfc822 parts)
 * to recover plain text, HTML, structured lines, links, and forwarded headers.
 */
function extractMimeContent(message = {}) {
  const payload = message.payload || {};
  const textParts = [];
  const htmlParts = [];
  const forwardedHeaders = [];

  const headerMap = {};
  for (const h of payload.headers || []) {
    if (h?.name) headerMap[String(h.name).toLowerCase()] = h.value || "";
  }

  const walk = (part, depth = 0) => {
    if (!part || depth > 12) return;
    const mime = String(part.mimeType || "").toLowerCase();
    const partHeaders = {};
    for (const h of part.headers || []) {
      if (h?.name) partHeaders[String(h.name).toLowerCase()] = h.value || "";
    }
    const cte = String(partHeaders["content-transfer-encoding"] || "").toLowerCase();

    if (part.body && part.body.data) {
      let decoded = decodeBase64Url(part.body.data);
      if (cte.includes("quoted-printable")) {
        decoded = decodeQuotedPrintable(decoded);
      }
      if (mime === "text/html") {
        htmlParts.push(decoded);
      } else if (mime.startsWith("text/") || (!mime && !part.parts)) {
        textParts.push(decoded);
      }
    }

    if (mime === "message/rfc822" && part.headers) {
      forwardedHeaders.push(partHeaders);
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) walk(child, depth + 1);
    }
  };

  walk(payload, 0);

  const htmlBody = htmlParts.join("\n").trim();
  const rawPlain = textParts.join("\n").trim();
  const htmlAsText = htmlBody ? htmlToStructuredText(htmlBody) : "";

  // Extract inline forwarded envelope inside plain text/html (Gmail Fwd format)
  const effectiveSource = htmlAsText || rawPlain || String(message.textBody || message.snippet || "");
  let forwardedFrom = forwardedHeaders[0]?.from || "";
  let forwardedSubject = forwardedHeaders[0]?.subject || "";
  const fwdMatch = effectiveSource.match(
    /(?:----------\s*Forwarded message\s*---------|Begin forwarded message:)[\s\S]{0,600}/i,
  );
  if (fwdMatch) {
    const fFrom = fwdMatch[0].match(/(?:^|\n)From:\s*(.+)/i);
    const fSubj = fwdMatch[0].match(/(?:^|\n)Subject:\s*(.+)/i);
    if (fFrom && !forwardedFrom) forwardedFrom = fFrom[1].trim();
    if (fSubj && !forwardedSubject) forwardedSubject = fSubj[1].trim();
  }

  // Prefer structured HTML text when richer (contains hyperlinks/rows); otherwise plain text.
  const combinedText = htmlAsText && htmlAsText.length >= rawPlain.length * 0.7 ? htmlAsText : rawPlain || htmlAsText;

  // Collect anchors from HTML first, then bare URLs from plain text
  const anchors = htmlBody ? extractAnchorsFromHtml(htmlBody) : [];
  const bareUrls = [];
  const urlRe = /https?:\/\/[^\s<>"')\]]+/gi;
  for (const src of [rawPlain, combinedText, String(message.snippet || "")]) {
    let um;
    urlRe.lastIndex = 0;
    while ((um = urlRe.exec(src)) !== null) {
      const cleaned = um[0].replace(/[.,;:!?)\]]+$/, "");
      bareUrls.push({ href: cleaned, text: "", index: um.index });
    }
  }

  return {
    headers: headerMap,
    subject: headerMap.subject || message.subject || "",
    from: headerMap.from || message.from || "",
    date: headerMap.date || message.date || "",
    forwardedFrom,
    forwardedSubject,
    htmlBody,
    plainBody: rawPlain,
    structuredText: combinedText.replace(/\[\[URL:[^\]]+\]\]/g, "").replace(/[ \t]{2,}/g, " ").trim(),
    annotatedText: combinedText,
    anchors,
    bareUrls,
  };
}

/**
 * Checks whether a hostname is private/loopback/link-local/metadata to prevent SSRF.
 */
function isUnsafeHost(hostname = "") {
  const h = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (/^\d+$/.test(h)) return true; // decimal IP
  if (h === "::1" || h.startsWith("fe80:") || h.startsWith("fc") || h.startsWith("fd") || h.startsWith("::ffff:")) {
    return true;
  }
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (m) {
    const [, a, b] = m.map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function isSafeHttpUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (isUnsafeHost(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

function isNonJobUtilityLink(rawUrl, anchorText = "") {
  if (!isSafeHttpUrl(rawUrl)) return true;
  const hay = `${rawUrl} ${anchorText}`;
  if (UTILITY_LINK_RE.test(hay)) return true;
  if (SOCIAL_PROFILE_SHARE_RE.test(rawUrl)) return true;
  if (/\.(?:png|jpe?g|gif|svg|webp|ico|css|js)(?:\?|$)/i.test(rawUrl)) return true;
  try {
    const u = new URL(rawUrl);
    // Skip bare homepages like https://linkedin.com/ or https://indeed.com/ when anchor isn't Apply
    if ((u.pathname === "/" || u.pathname === "") && !u.search && !APPLY_ANCHOR_RE.test(anchorText)) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

/**
 * Synchronously unwraps known email/ATS/board redirect wrappers and strips tracking params.
 */
function unwrapTrackingUrlSync(rawUrl, depth = 0) {
  if (!isSafeHttpUrl(rawUrl) || depth > 4) return null;
  let current;
  try {
    current = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  // Known board click-redirect normalization
  const host = current.hostname.toLowerCase();
  if (host.endsWith("linkedin.com")) {
    const viewMatch = current.pathname.match(/\/(?:comm\/)?jobs\/view\/(?:[^/]*-)?(\d{6,})/i);
    if (viewMatch) {
      return `https://www.linkedin.com/jobs/view/${viewMatch[1]}/`;
    }
    const jkParam = current.searchParams.get("currentJobId");
    if (jkParam && /^\d{6,}$/.test(jkParam)) {
      return `https://www.linkedin.com/jobs/view/${jkParam}/`;
    }
  }
  if (host.endsWith("indeed.com") && (/\/rc\/clk/i.test(current.pathname) || current.searchParams.get("jk") || current.searchParams.get("vjk"))) {
    const jk = current.searchParams.get("jk") || current.searchParams.get("vjk");
    if (jk && /^[a-z0-9]{8,}$/i.test(jk)) {
      return `https://${host}/viewjob?jk=${jk}`;
    }
  }

  // Query-wrapped destinations (Google url?q=..., ESP url=/target=/dest= wrappers)
  for (const param of KNOWN_REDIRECT_PARAMS) {
    const candidate = current.searchParams.get(param);
    if (candidate && /^https?:\/\//i.test(candidate) && isSafeHttpUrl(candidate)) {
      const unwrapped = unwrapTrackingUrlSync(candidate, depth + 1);
      if (unwrapped) return unwrapped;
    }
  }

  // Strip noisy marketing/tracking query parameters while preserving IDs
  for (const key of [...current.searchParams.keys()]) {
    if (TRACKING_QUERY_PARAMS.has(key.toLowerCase())) {
      current.searchParams.delete(key);
    }
  }

  const canonical = normalizeJobUrl(current.toString()) || current.toString();
  return isSafeHttpUrl(canonical) ? canonical : null;
}

const REDIRECT_HOST_HINT_RE =
  /(?:sendgrid\.net|mandrillapp\.com|mailgun\.org|hubspotlinks|hs-analytics|rs6\.net|click\.|links?\.|trk\.|go\.|lnkd\.in|t\.co|bit\.ly|tinyurl\.com|url\d+\.|email\.)/i;

/**
 * Safely resolve tracking redirects up to `maxHops` when network resolution is enabled
 * and no synchronous target could be extracted from query params.
 */
async function resolveFinalJobUrl(rawUrl, options = {}) {
  const { resolveRedirects = false, fetchImpl = globalThis.fetch, maxHops = 5, timeoutMs = 3500 } = options;
  if (!isSafeHttpUrl(rawUrl)) {
    return { originalUrl: null, applyUrl: null, applyUrlStatus: "UNAVAILABLE" };
  }

  const originalUrl = rawUrl.trim().slice(0, 1000);
  const syncUnwrapped = unwrapTrackingUrlSync(originalUrl);
  const currentUrl = syncUnwrapped || originalUrl;
  const wasUnwrappedSync = Boolean(syncUnwrapped && syncUnwrapped !== originalUrl);

  let hostLooksRedirect = false;
  try {
    hostLooksRedirect = REDIRECT_HOST_HINT_RE.test(new URL(currentUrl).hostname);
  } catch {
    hostLooksRedirect = false;
  }

  if (!resolveRedirects || !hostLooksRedirect || typeof fetchImpl !== "function") {
    return {
      originalUrl,
      applyUrl: currentUrl.slice(0, 1000),
      applyUrlStatus: wasUnwrappedSync ? "RESOLVED" : hostLooksRedirect ? "UNVERIFIED_REDIRECT" : "DIRECT",
    };
  }

  let hopUrl = currentUrl;
  let hops = 0;
  while (hops < maxHops) {
    if (!isSafeHttpUrl(hopUrl)) break;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetchImpl(hopUrl, { method: "HEAD", redirect: "manual", signal: ctrl.signal });
      clearTimeout(timer);
      const loc = resp.headers && typeof resp.headers.get === "function" ? resp.headers.get("location") : resp.headers?.location;
      if (resp.status >= 300 && resp.status < 400 && loc) {
        const nextAbs = new URL(loc, hopUrl).toString();
        if (!isSafeHttpUrl(nextAbs)) break;
        hopUrl = unwrapTrackingUrlSync(nextAbs) || nextAbs;
        hops += 1;
        continue;
      }
      const cleanFinal = unwrapTrackingUrlSync(hopUrl) || hopUrl;
      return {
        originalUrl,
        applyUrl: cleanFinal.slice(0, 1000),
        applyUrlStatus: cleanFinal !== originalUrl || hops > 0 ? "RESOLVED" : "DIRECT",
      };
    } catch {
      clearTimeout(timer);
      break;
    }
  }

  return {
    originalUrl,
    applyUrl: currentUrl.slice(0, 1000),
    applyUrlStatus: wasUnwrappedSync ? "RESOLVED" : "UNVERIFIED_REDIRECT",
  };
}

function cleanLineTitle(raw) {
  return String(raw || "")
    .replace(/\[\[URL:[^\]]+\]\]/g, "")
    .replace(/^[•●▪◦‣∙·*\-–—\d.)\s]+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreLinkForJob(link, title = "", company = "") {
  const href = link.href || "";
  if (isNonJobUtilityLink(href, link.text)) return -100;
  let score = 0;
  const lowUrl = href.toLowerCase();
  const lowText = (link.text || "").toLowerCase();
  if (APPLY_ANCHOR_RE.test(lowText)) score += 6;
  if (/(?:\/jobs?\/|\/internships?\/|\/careers?\/|\/positions?\/|\/openings?\/|\/apply|viewjob\?jk=|greenhouse\.io|lever\.co|ashbyhq\.com|workdayjobs|internshala\.com\/internship|unstop\.com\/(?:jobs|internships))/i.test(lowUrl)) {
    score += 6;
  }
  if (title && lowText.includes(title.toLowerCase().slice(0, 12))) score += 4;
  if (company && lowText.includes(company.toLowerCase().slice(0, 10))) score += 2;
  if (/\.(?:html|php|aspx)?$/i.test(lowUrl) || lowUrl.includes("apply")) score += 1;
  return score;
}

function pickBestLink(links, title = "", company = "") {
  const scored = (links || [])
    .map((l) => ({ l, s: scoreLinkForJob(l, title, company) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s);
  return scored[0]?.l?.href || null;
}

const LINE_ROLE_SPLIT_RE = /^(.{3,90}?)\s+(?:at|@|\||-|–|—)\s+([A-Z][A-Za-z0-9 &.,'-]{1,70}?)(?:\s*\(([^)]{2,60})\))?(?:\s*\||$)/;
const ROLE_WORD_RE = /\b(intern(?:ship)?|engineer|developer|architect|analyst|scientist|designer|manager|associate|trainee|lead|specialist|consultant|fellow(?:ship)?|sde|gtm|devops|qa|recruiter|coordinator|executive|writer|marketer)\b/i;

function extractMultiOpportunityBlocks(annotatedText, anchors, messageContext) {
  const lines = String(annotatedText || "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  const items = [];
  const seenKey = new Set();

  const extractInlineUrls = (str) => {
    const out = [];
    const tagRe = /\[\[URL:(https?:\/\/[^\]]+)\]\]/g;
    let m;
    while ((m = tagRe.exec(str)) !== null) out.push({ href: m[1], text: "" });
    const bareRe = /https?:\/\/[^\s<>"')\]]+/gi;
    while ((m = bareRe.exec(str)) !== null) out.push({ href: m[0].replace(/[.,;:!?)\]]+$/, ""), text: "" });
    return out;
  };

  // Collect full block text + inline links for an item until the next distinct opportunity heading (max 8 lines)
  const sliceBlock = (startIdx) => {
    const out = [cleanLineTitle(lines[startIdx])];
    const urls = [...extractInlineUrls(lines[startIdx])];
    for (let j = startIdx + 1; j < Math.min(lines.length, startIdx + 9); j += 1) {
      const rawCand = lines[j];
      const candidate = cleanLineTitle(rawCand);
      if (!candidate) continue;
      if (UTILITY_LINK_RE.test(candidate)) break;
      if (j > startIdx + 1 && LINE_ROLE_SPLIT_RE.test(candidate)) break;
      out.push(candidate);
      urls.push(...extractInlineUrls(rawCand));
    }
    return { blockText: out.filter(Boolean).join("\n"), blockUrls: urls };
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const nextLine = lines[i + 1] || "";
    const nextNextLine = lines[i + 2] || "";
    const prevLine = lines[i - 1] || "";

    const rawCurrent = cleanLineTitle(rawLine);
    if (!rawCurrent || rawCurrent.length > 150) continue;
    // Skip forwarded email envelope lines so "Subject: ..." doesn't double-extract the same role
    if (/^(?:from|subject|to|cc|bcc|date|sent|reply-to|forwarded\s+message)\s*:/i.test(rawCurrent)) continue;
    const cleanCurrent = rawCurrent.replace(/^(?:role|position|opening|opportunity|title|internship|job)\s*:\s*/i, "").trim();
    if (!cleanCurrent) continue;
    if (UTILITY_LINK_RE.test(cleanCurrent)) continue;

    // Pattern A: Single or table line "Backend Engineer Intern at Razorpay | Remote | ₹25,000/month"
    const mSplit = cleanCurrent.match(LINE_ROLE_SPLIT_RE);
    if (mSplit && ROLE_WORD_RE.test(mSplit[1])) {
      const title = cleanLineTitle(mSplit[1]);
      const company = cleanLineTitle(mSplit[2]);
      const extraCtx = `${cleanCurrent} ${nextLine} ${nextNextLine}`;
      const blkSlice = sliceBlock(i);
      const bestUrl = pickBestLink(blkSlice.blockUrls, title, company) || null;
      const sig = `${title.toLowerCase()}|${company.toLowerCase()}`;
      if (!seenKey.has(sig)) {
        seenKey.add(sig);
        items.push({
          title,
          company,
          blockText: blkSlice.blockText,
          rawUrl: bestUrl,
          locationHint: mSplit[3] || null,
          context: extraCtx,
        });
      }
      continue;
    }

    // Pattern B: LinkedIn/Indeed repeating card pattern:
    // Line 1: Anchor with Role Title ("Software Engineer Intern [[URL:...]]")
    // Line 2: "Stripe · Bengaluru, India (Hybrid)" OR "Stripe - Remote"
    // Line 3 (optional): "₹40,000/month · Apply by 20 Dec 2026"
    const lineUrls = extractInlineUrls(rawLine);
    const hasTitleAnchor = lineUrls.some((u) => !isNonJobUtilityLink(u.href, cleanCurrent));
    if (
      (hasTitleAnchor || /^[•*\-\d.]/.test(rawLine)) &&
      ROLE_WORD_RE.test(cleanCurrent) &&
      cleanCurrent.length <= 90 &&
      nextLine
    ) {
      const nextClean = cleanLineTitle(nextLine);
      const compLocMatch = nextClean.match(/^([A-Z][A-Za-z0-9 &.,'-]{1,60}?)(?:\s*(?:·|\||-|–)\s*(.+))?$/);
      if (compLocMatch && !ROLE_WORD_RE.test(compLocMatch[1]) && !UTILITY_LINK_RE.test(compLocMatch[1])) {
        const title = cleanCurrent;
        const company = compLocMatch[1].trim();
        const locationHint = compLocMatch[2] ? compLocMatch[2].trim() : null;
        const sig = `${title.toLowerCase()}|${company.toLowerCase()}`;
        const blkSlice = sliceBlock(i);
        const bestUrl = pickBestLink(blkSlice.blockUrls, title, company);
        if (!seenKey.has(sig) && title.toLowerCase() !== company.toLowerCase()) {
          seenKey.add(sig);
          items.push({
            title,
            company,
            blockText: blkSlice.blockText,
            rawUrl: bestUrl,
            locationHint,
            context: `${title} ${nextClean} ${nextNextLine}`,
          });
        }
        continue;
      }
    }

    // Pattern C: Numbered bullet or anchor CTA right after a role headline
    const inlineUrls = [...lineUrls, ...extractInlineUrls(nextLine)];
    if (APPLY_ANCHOR_RE.test(cleanCurrent) && inlineUrls.length && prevLine) {
      const prevClean = cleanLineTitle(prevLine);
      const prevSplit = prevClean.match(LINE_ROLE_SPLIT_RE);
      if (prevSplit && ROLE_WORD_RE.test(prevSplit[1])) {
        const title = cleanLineTitle(prevSplit[1]);
        const company = cleanLineTitle(prevSplit[2]);
        const sig = `${title.toLowerCase()}|${company.toLowerCase()}`;
        if (!seenKey.has(sig)) {
          seenKey.add(sig);
          items.push({
            title,
            company,
            blockText: `${prevClean}\n${cleanCurrent}`,
            rawUrl: pickBestLink(lineUrls, title, company),
            locationHint: prevSplit[3] || null,
            context: `${prevClean} ${cleanCurrent}`,
          });
        }
      }
    }
  }

  // Fallback for HTML anchors paired with table/digest lines if above missed clean <a href> role titles
  if (items.length === 0 && anchors.length > 0 && messageContext.classification?.category === EMAIL_CATEGORIES.JOB_DIGEST_OR_RECOMMENDATION) {
    for (const a of anchors) {
      if (isNonJobUtilityLink(a.href, a.text)) continue;
      if (a.text.length >= 4 && a.text.length <= 90 && ROLE_WORD_RE.test(a.text) && !APPLY_ANCHOR_RE.test(a.text)) {
        const atMatch = a.text.match(LINE_ROLE_SPLIT_RE);
        const title = atMatch ? cleanLineTitle(atMatch[1]) : cleanLineTitle(a.text);
        const company = atMatch ? cleanLineTitle(atMatch[2]) : messageContext.company || "";
        if (!title || !company) continue;
        const sig = `${title.toLowerCase()}|${company.toLowerCase()}`;
        if (seenKey.has(sig)) continue;
        seenKey.add(sig);
        items.push({
          title,
          company,
          blockText: a.text,
          rawUrl: a.href,
          locationHint: atMatch?.[3] || null,
          context: a.text,
        });
      }
    }
  }

  return items;
}

function buildOpportunityFingerprint({ userId, company, title, location, workArrangement, canonicalUrl }) {
  const normUrl = canonicalUrl ? normalizeJobUrl(canonicalUrl) || canonicalUrl : "";
  const rawKey = normUrl && !normUrl.startsWith("internal://")
    ? `u:${userId}|url:${normUrl.toLowerCase()}`
    : `u:${userId}|role:${String(company || "").toLowerCase().trim()}|${String(title || "").toLowerCase().trim()}|${String(location || workArrangement || "").toLowerCase().trim()}`;
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

function inferSourceLabel(fromHeader, applyUrl) {
  const from = parseFrom(fromHeader);
  const urlLow = String(applyUrl || "").toLowerCase();
  const host = from.domain || "";
  if (host.includes("linkedin.com") || urlLow.includes("linkedin.com")) return "LinkedIn";
  if (host.includes("indeed.com") || urlLow.includes("indeed.com")) return "Indeed";
  if (host.includes("internshala.com") || urlLow.includes("internshala.com")) return "Internshala";
  if (host.includes("unstop.com") || urlLow.includes("unstop.com")) return "Unstop";
  if (host.includes("naukri.com") || urlLow.includes("naukri.com")) return "Naukri";
  if (host.includes("wellfound.com") || host.includes("angel.co")) return "Wellfound";
  if (/\.edu(?:\.[a-z]{2})?$|\.ac\.in$/i.test(host) || /placement|tpo/i.test(fromHeader)) return "Placement Cell";
  return from.name || from.domain || "Email";
}

function extractLocationHint(text = "") {
  const m = String(text).match(
    /(?:location|based in|city)\s*[:\-–]\s*([^\n|•]{2,60})|\((Bengaluru|Bangalore|Hyderabad|Mumbai|Delhi|NCR|Pune|Chennai|Noida|Gurgaon|Gurugram|Remote|Hybrid|Work\s*from\s*home|San Francisco|New York|London|Austin|Seattle)[^)]*\)/i,
  );
  if (!m) return null;
  return (m[1] || m[2] || "").replace(/[.,;]+$/, "").trim() || null;
}

/**
 * Extracts normalized job opportunities & application status updates from one Gmail message.
 * Handles HTML, plain-text, forwarded emails, multi-job alerts, and missing/redirect URLs safely.
 */
async function extractFromGmailMessage(message, classification, options = {}) {
  const { userId, resolveRedirects = false, fetchImpl = globalThis.fetch } = options;
  const mime = extractMimeContent(message);
  const bodyText = mime.structuredText || message.snippet || "";
  const effectiveSubject = mime.forwardedSubject || mime.subject || message.subject || "";
  const effectiveFrom = mime.forwardedFrom || mime.from || message.from || "";
  const allLinks = [...mime.anchors, ...mime.bareUrls];

  const receivedAt = message.date ? new Date(message.date) : null;
  const validReceivedAt = receivedAt && !Number.isNaN(receivedAt.getTime()) ? receivedAt.toISOString() : null;

  // 1. Application status / lifecycle email
  if (!OPPORTUNITY_CATEGORIES.has(classification.category)) {
    const company = classification.company || extractCompany({ subject: effectiveSubject, snippet: message.snippet, bodyText, from: effectiveFrom });
    const role = classification.role || extractRole({ subject: effectiveSubject, snippet: message.snippet, bodyText });
    const rawActionUrl = pickBestLink(allLinks, role, company);
    const resolvedLink = rawActionUrl
      ? await resolveFinalJobUrl(rawActionUrl, { resolveRedirects, fetchImpl })
      : { originalUrl: null, applyUrl: null, applyUrlStatus: "UNAVAILABLE" };

    const classified = classifyJobInformation({
      title: role || effectiveSubject,
      company: company || "Unknown company",
      location: extractLocationHint(bodyText),
      description: bodyText,
      sourceUrl: resolvedLink.applyUrl,
    });

    return {
      opportunities: [],
      applicationUpdate: {
        messageId: message.id,
        threadId: message.threadId || null,
        category: classification.category,
        company: company || "",
        role: role || "",
        status: classification.status,
        subject: effectiveSubject,
        from: effectiveFrom,
        senderEmail: classification.senderEmail,
        contactEmail: classification.contactEmail,
        date: validReceivedAt || message.date || "",
        snippet: String(bodyText || message.snippet || "").slice(0, 300),
        originalUrl: resolvedLink.originalUrl,
        applyUrl: resolvedLink.applyUrl,
        applyUrlStatus: resolvedLink.applyUrlStatus,
        deadline: classified.applicationDeadline,
        classification,
      },
    };
  }

  // 2. Multi-opportunity or digest email
  let rawBlocks = extractMultiOpportunityBlocks(mime.annotatedText, mime.anchors, {
    classification,
    company: classification.company,
  });

  // 3. Fallback: single opportunity email (recruiter outreach, placement circular, direct posting)
  if (rawBlocks.length === 0) {
    const singleTitle =
      classification.role ||
      extractRole({ subject: effectiveSubject, snippet: message.snippet, bodyText }) ||
      cleanLineTitle(effectiveSubject.replace(/^(?:fwd?|re):\s*/i, "").replace(/\b(?:we(?:'re| are) hiring|hiring|job alert|opportunity|opening)\b[:\- ]*/i, ""));
    const singleCompany =
      classification.company ||
      extractCompany({ subject: effectiveSubject, snippet: message.snippet, bodyText, from: effectiveFrom }) ||
      "";
    const bestSingleUrl = pickBestLink(allLinks, singleTitle, singleCompany);

    if (singleTitle && singleCompany) {
      rawBlocks = [
        {
          title: singleTitle.slice(0, 255),
          company: singleCompany.slice(0, 255),
          blockText: bodyText.slice(0, 8000),
          rawUrl: bestSingleUrl,
          locationHint: extractLocationHint(bodyText),
          context: `${effectiveSubject}\n${bodyText.slice(0, 1500)}`,
        },
      ];
    }
  }

  const opportunities = [];
  const seenFingerprints = new Set();

  for (const blk of rawBlocks.slice(0, 20)) {
    const title = String(blk.title || "").trim().slice(0, 255);
    const company = String(blk.company || "").trim().slice(0, 255);
    if (!title || !company) continue;
    if (/^(?:untitled|n\/a|none|unknown|null)$/i.test(title)) continue;

    const resolved = blk.rawUrl
      ? await resolveFinalJobUrl(blk.rawUrl, { resolveRedirects, fetchImpl })
      : { originalUrl: null, applyUrl: null, applyUrlStatus: "UNAVAILABLE" };

    const loc = blk.locationHint || extractLocationHint(blk.blockText);
    const classified = classifyJobInformation({
      title,
      company,
      location: loc,
      description: blk.blockText || bodyText.slice(0, 4000),
      sourceUrl: resolved.applyUrl || resolved.originalUrl,
    });

    const fingerprint = buildOpportunityFingerprint({
      userId: userId || 0,
      company,
      title,
      location: classified.structuredDetails?.jobDetails?.location || loc,
      workArrangement: classified.workArrangement,
      canonicalUrl: resolved.applyUrl || resolved.originalUrl,
    });

    if (seenFingerprints.has(fingerprint)) continue;
    seenFingerprints.add(fingerprint);

    const sourceName = inferSourceLabel(effectiveFrom, resolved.applyUrl || resolved.originalUrl);

    opportunities.push({
      fingerprint,
      gmailMessageId: message.id,
      gmailThreadId: message.threadId || null,
      category: classification.category,
      title,
      company,
      location: classified.structuredDetails?.jobDetails?.location || loc || null,
      workArrangement: classified.workArrangement,
      employmentType: classified.employmentType,
      compensation: classified.compensation,
      skills: classified.skills,
      applicationDeadline: classified.applicationDeadline,
      originalUrl: resolved.originalUrl,
      applyUrl: resolved.applyUrl,
      applyUrlStatus: resolved.applyUrlStatus,
      sourceName,
      senderEmail: classification.senderEmail || parseFrom(effectiveFrom).email,
      emailSubject: String(effectiveSubject || "").slice(0, 500),
      receivedAt: validReceivedAt,
      confidence: classification.confidence,
      structuredDetails: classified.structuredDetails,
      provenance: [
        {
          sourceType: "EMAIL",
          sourceName,
          gmailMessageId: message.id,
          senderEmail: classification.senderEmail || parseFrom(effectiveFrom).email,
          receivedAt: validReceivedAt,
          originalUrl: resolved.originalUrl,
        },
      ],
    });
  }

  return { opportunities, applicationUpdate: null };
}

module.exports = {
  extractMimeContent,
  htmlToStructuredText,
  unwrapTrackingUrlSync,
  resolveFinalJobUrl,
  isSafeHttpUrl,
  isUnsafeHost,
  isNonJobUtilityLink,
  extractFromGmailMessage,
  buildOpportunityFingerprint,
};

// Comprehensive Email Relevance & Multi-Category Classifier for Tracktail Gmail Discovery.
//
// Transforms Gmail ingestion from a narrow application-status filter into a
// full Job & Internship Opportunity Discovery + Application Status Engine covering:
//   - Direct job/internship alerts, recruiter reachouts, university placement cells
//   - Multi-job digests & recommendations (LinkedIn, Indeed, Unstop, Internshala, newsletters)
//   - Application lifecycle events (confirmations, assessments, interviews, shortlists, offers, rejections)
//   - Strict filtering of noise (OTPs, deliveries, social invites, pure sales/course promos, casual mail)

const EMAIL_CATEGORIES = {
  NEW_JOB_OPPORTUNITY: "NEW_JOB_OPPORTUNITY",
  APPLICATION_CONFIRMATION: "APPLICATION_CONFIRMATION",
  ASSESSMENT_INVITATION: "ASSESSMENT_INVITATION",
  INTERVIEW_INVITATION: "INTERVIEW_INVITATION",
  APPLICATION_SHORTLISTED: "APPLICATION_SHORTLISTED",
  OFFER_RECEIVED: "OFFER_RECEIVED",
  APPLICATION_REJECTED: "APPLICATION_REJECTED",
  APPLICATION_UPDATE: "APPLICATION_UPDATE",
  JOB_DIGEST_OR_RECOMMENDATION: "JOB_DIGEST_OR_RECOMMENDATION",
  IRRELEVANT: "IRRELEVANT",
};

const OPPORTUNITY_CATEGORIES = new Set([
  EMAIL_CATEGORIES.NEW_JOB_OPPORTUNITY,
  EMAIL_CATEGORIES.JOB_DIGEST_OR_RECOMMENDATION,
]);

const APPLICATION_STATUS_CATEGORIES = new Set([
  EMAIL_CATEGORIES.APPLICATION_CONFIRMATION,
  EMAIL_CATEGORIES.ASSESSMENT_INVITATION,
  EMAIL_CATEGORIES.INTERVIEW_INVITATION,
  EMAIL_CATEGORIES.APPLICATION_SHORTLISTED,
  EMAIL_CATEGORIES.OFFER_RECEIVED,
  EMAIL_CATEGORIES.APPLICATION_REJECTED,
  EMAIL_CATEGORIES.APPLICATION_UPDATE,
]);

const ATS_DOMAINS = [
  "greenhouse.io", "greenhouse-mail.io", "lever.co", "hire.lever.co", "myworkday.com", "workday.com",
  "myworkdayjobs.com", "smartrecruiters.com", "icims.com", "ashbyhq.com", "jobvite.com", "taleo.net",
  "successfactors.com", "successfactors.eu", "oraclecloud.com", "bamboohr.com", "breezy.hr", "recruitee.com",
  "workable.com", "teamtailor.com", "pinpointhq.com", "rippling.com", "hirevue.com", "hackerrank.com",
  "hackerearth.com", "codility.com", "codesignal.com", "testgorilla.com", "mettl.com", "amcat.in",
  "eightfold.ai", "phenom.com", "brassring.com", "careers-page.com", "zohorecruit.com", "freshteam.com",
  "keka.com", "darwinbox.in", "superset.in", "pod.ai",
];

const JOB_BOARD_DOMAINS = [
  "linkedin.com", "indeed.com", "naukri.com", "internshala.com", "wellfound.com", "angel.co", "unstop.com",
  "glassdoor.com", "monster.com", "foundit.in", "shine.com", "hirist.tech", "cutshort.io", "instahyre.com",
  "ycombinator.com", "workatastartup.com", "cuvette.tech", "simplyhired.com", "ziprecruiter.com",
  "handshake.com", "joinhandshake.com", "prosple.com", "hirect.in",
];

const FREE_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.in", "outlook.com", "hotmail.com", "live.com", "icloud.com",
  "proton.me", "protonmail.com", "aol.com", "rediffmail.com", "zoho.com",
]);

const GENERIC_SENDER_WORDS = /\b(careers?|recruit(?:ing|ment|er|ers)?|talent(?: acquisition)?|hr|human resources|people(?: team| ops)?|jobs?|hiring|hire|team|notifications?|no-?reply|do-?not-?reply|mailer|alerts?|support|admin|placement(?: cell)?|tpo|via\s+\S+.*)\b/gi;

// Noise patterns evaluated early; high-confidence transactional/social/promo spam is excluded.
const TRANSACTIONAL_NOISE_RE =
  /\b(otp|one[- ]time (?:password|passcode|code)|verification code|verify your (?:email|account|identity|phone)|confirm your (?:email|account)|password reset|reset your password|security (?:alert|code)|sign[- ]in (?:attempt|code)|login (?:code|alert)|2-?step|two-?factor|your (?:order|invoice|receipt|statement|bill|payment|ride|trip|delivery|shipment|package) (?:has been|is|was|for|#)|bank statement|credit card statement|transaction alert|upi|order #?\d+)\b/i;

const SOCIAL_RE =
  /\b(invited you to connect|wants to connect|accepted your invitation|endorsed you|congratulate .* on|work anniversary|birthday wishes|mentioned you in a post|commented on your post|liked your post|reacted to|new follower|followed you|joined your network|added you to)\b/i;

const PROMO_NON_JOB_RE =
  /\b(\d{1,2}%\s*off|flat\s+\d+%\s*off|coupon code|discount code|flash sale|limited[- ]time offer|buy now|shop now|enroll now|course(?:s)? on sale|certification program|free webinar|bootcamp discount|black friday|cyber monday|subscription renewal|upgrade to pro|special offer just for you)\b/i;

const NON_HIRING_EDITORIAL_RE =
  /\b(interview (?:tips|questions|prep|guide)|career tips|resume (?:tips|writing guide)|top \d+ tips|how to negotiate|podcast episode|newsletter issue)\b/i;

// Application lifecycle & opportunity patterns
const OFFER_RE =
  /\b(offer letter|job offer|internship offer|offer of employment|pleased to offer|delighted to offer|extend(?:ing)? (?:you )?an? (?:formal )?offer|your offer from|congratulations on your offer)\b/i;

const INTERVIEW_RE =
  /\b(interview invitation|invite you (?:to|for) an? interview|schedule (?:a |your )?(?:interview|phone screen|technical screen|screening call|introductory call|chat)|interview (?:is )?(?:scheduled|confirmed|rescheduled)|technical round|hr round|panel interview|final round|meet the hiring team|calendar invite.*interview)\b/i;

const ASSESSMENT_RE =
  /\b(online assessment|coding (?:challenge|assessment|test)|technical assessment|take[- ]home (?:assignment|challenge|project)|aptitude test|psychometric test|aptitude assessment|assessment link|hackerrank|hackerearth|codesignal|codility|testgorilla|hirevue|mettl|complete your (?:test|assessment))\b/i;

const SHORTLIST_RE =
  /\b(shortlisted|been shortlisted|shortlisted for|moving forward to (?:the )?(?:next|interview|further) (?:round|stage|step)|selected for (?:the )?(?:next round|interview)|congratulations[,! ]+you (?:have )?(?:cleared|passed|advanced)|progress(?:ing)? to the next stage)\b/i;

const REJECT_RE =
  /\b(unfortunately|regret to inform|not (?:be )?moving forward|will not be moving forward|not been selected|not selected for|will not be proceeding|decided to (?:move|proceed) (?:forward )?with other|pursuing other candidates|position has been filled|no longer (?:being )?considered|application (?:was )?unsuccessful)\b/i;

const RECEIPT_RE =
  /\b(application (?:received|submitted|confirmation|was sent|has been received|successfully submitted)|thank(?:s| you) for (?:applying|your application|submitting your application|your interest in)|we received your application|you applied (?:to|for)|applied successfully|(?:your|my)\s+application\s+(?:to|for|at)\b)\b/i;

const APP_UPDATE_RE =
  /\b(update on your application|application status|status update|your candidacy|recruiter viewed your application|application update|under review by|application review)\b/i;

// Multi-job alerts, digests & recommendations
const JOB_DIGEST_RE =
  /\b(\d+\+?\s+(?:new\s+)?(?:jobs?|internships?|roles?|openings?|opportunities?)\s+(?:for you|matching|in|near)|job alerts?(?:\s+for)?|internship alerts?|jobs? (?:you may|for you|matching your|based on your|picked for you)|recommended (?:jobs?|internships?|roles?)|top (?:jobs?|internships?|openings?) (?:this week|for you|matching)|new internships? matching|daily job alert|weekly job digest|hiring digest)\b/i;

// Direct job / internship opening signals (recruiters, placement cells, career pages, single postings)
const DIRECT_OPPORTUNITY_RE =
  /\b(we(?:'re| are) hiring|is hiring|actively hiring|hiring (?:for|a|an|interns?|engineers?|developers?|analysts?|designers?)|job opportunity|internship opportunity|career opportunity|new opening|open (?:position|role)|campus placement|placement (?:drive|notice|cell)|off[- ]campus (?:drive|hiring)|walk[- ]in (?:drive|interview)|fellowship opening|hackathon.*hiring|apply now|invite applications for|applications are open|seeking (?:a |an )?(?:intern|engineer|developer|analyst|designer|associate)|looking for (?:a |an )?(?:software|frontend|backend|full[- ]?stack|data|ml|product|ui\/ux|gtm|devops)[\w\s/-]{0,25}(?:intern|engineer|developer|analyst|designer))\b/i;

const ROLE_NOUN_RE =
  /\b(software engineer|software developer|frontend developer|backend developer|full[- ]?stack|web developer|mobile developer|data analyst|data scientist|machine learning|ml engineer|ai engineer|product manager|product designer|ui\/ux|ux designer|devops engineer|cloud engineer|qa engineer|sde\b|gtm engineer|implementation engineer|business analyst|associate|trainee|intern\b|internship|fellowship|apprenticeship)\b/i;

function parseFrom(header) {
  const raw = String(header || "").trim();
  const m = raw.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const name = (m ? m[1] : "").trim();
  const email = (m ? m[2] : raw).trim().toLowerCase();
  const at = email.lastIndexOf("@");
  return { name, email, local: at > 0 ? email.slice(0, at) : email, domain: at > 0 ? email.slice(at + 1) : "" };
}

const domainMatches = (domain, list) => Boolean(domain) && list.some((d) => domain === d || domain.endsWith(`.${d}`));

function titleCase(str) {
  return String(str).split(/[\s._-]+/).filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

function cleanCompany(raw) {
  let c = String(raw || "")
    .replace(/["'<>]/g, " ")
    .replace(GENERIC_SENDER_WORDS, " ")
    .replace(/[|:·•-]+\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  c = c.replace(/^(?:the|at|to|with|from|for)\s+/i, "").replace(/[.,;:!?]+$/g, "").trim();
  return c.length >= 2 && c.length <= 80 ? c : "";
}

function extractCompany({ subject, snippet, bodyText = "", from }) {
  const s = String(subject || "");
  const body = `${snippet || ""}\n${String(bodyText || "").slice(0, 1500)}`;
  const patterns = [
    /\b(?:[Aa]pplication|[Aa]pplied|[Aa]pplying|[Ii]nterview|[Aa]ssessment|[Oo]ffer|[Rr]ole|[Pp]osition|[Oo]pening|[Ii]nternship|[Jj]ob|[Oo]pportunity|[Hh]iring)\b.*\bat\s+([A-Z][^.!,|:()\n]{1,60}?)(?:\s*[(.!,|:)\n]|\s+-\s|$)/,
    /\b(?:application|applied|applying)\s+(?:was sent\s+)?to\s+(.+?)(?:\s+(?:for|-|\||:)|[.!,\n]|$)/i,
    /\bthank(?:s| you) for (?:applying|your (?:application|interest))(?: to| at| with| in)\s+(.+?)(?:[.!,|:\n]|\s+-\s|$)/i,
    /\b(?:your )?application (?:to|at|with)\s+(.+?)(?:[.!,|:\n]|\s+-\s|$)/i,
    /\b(?:role|position|opening|opportunity|internship|job) at\s+(.+?)(?:[.!,|:)\n]|\s+-\s|\s+is\b|$)/i,
    /\b(?:interview|offer|assessment|shortlisted) (?:with|from|at)\s+(.+?)(?:[.!,|:\n]|\s+-\s|\s+for\b|$)/i,
    /\b([A-Z][A-Za-z0-9 &.,'-]{1,50}?)\s+is\s+(?:actively\s+)?hiring\b/,
    /^(.+?)\s+[-|:–]\s+(?:your )?(?:application|interview|assessment|offer)/i,
  ];
  for (const re of patterns) {
    const m = s.match(re) || body.match(re);
    const c = m && cleanCompany(m[1]);
    if (c && !/^(?:your|our|the|this|a|an|company|placement cell)$/i.test(c)) return c;
  }
  const f = parseFrom(from);
  const display = cleanCompany(f.name.replace(/\s+(?:via|from)\s+.+$/i, ""));
  const platformWords = /^(linkedin|indeed|naukri|internshala|wellfound|unstop|glassdoor|greenhouse|lever|workday|smartrecruiters|icims|ashby|jobvite|hackerrank|hackerearth|codility|google|microsoft|superset)$/i;
  if (display && !platformWords.test(display)) return display;
  if (f.domain && !FREE_MAIL_DOMAINS.has(f.domain) && !domainMatches(f.domain, ATS_DOMAINS) && !domainMatches(f.domain, JOB_BOARD_DOMAINS)) {
    const root = f.domain
      .replace(/^(?:mail|email|careers?|jobs?|hr|talent|notifications?|no-?reply|mg|em|e|t|hello|recruiting|alerts?)\./i, "")
      .split(".")[0];
    if (root && !/^(?:edu|ac|org|com|net|in|co|io|ai)$/i.test(root)) return titleCase(root);
  }
  return "";
}

function extractRole({ subject, snippet, bodyText = "" }) {
  const text = `${subject || ""}\n${snippet || ""}\n${String(bodyText || "").slice(0, 1500)}`;
  const patterns = [
    /\b(?:for|as)\s+(?:the|an?)\s+(.{3,75}?)\s+(?:position|role|internship|opening|opportunity|job)\b/i,
    /\bapplication (?:for|to)\s+(?:the\s+)?(?:position of\s+)?(.{3,75}?)(?:\s+(?:at|with|@|-|\|)\s|[.!,:|\n]|$)/i,
    /\b(?:applied|applying) (?:for|to)\s+(?:the\s+)?(.{3,75}?)(?:\s+(?:at|with|@|-|\|)\s|[.!,:|\n]|$)/i,
    /\b(?:interview|assessment|shortlisted|offer)\s+(?:invitation\s+)?(?:for|[-–:])\s+(?:the\s+)?(.{3,75}?)(?:\s+(?:at|with|@|-|\|)\s|[.!,:|\n]|$)/i,
    /\bhiring\s+(?:for\s+)?(?:an?\s+)?(.{3,70}?)(?:\s+(?:at|@|\||in)\s|[.!,:|\n]|$)/i,
    /\bposition of\s+(.{3,70}?)(?:\s+(?:at|with|@)\s|[.!,:|\n]|$)/i,
    /\bthe\s+(.{3,60}?)\s+(?:role|position)\b/i,
    /^([A-Za-z0-9/&+(). -]{4,70}?)\s+(?:at|@)\s+[A-Z]/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m) {
      const r = m[1]
        .replace(/["“”]/g, "")
        .replace(/^\d+\s+new jobs?\s+(?:for you|matching)[:\- ]*/i, "")
        .replace(/\s+(?:was|has been|is|were)\b.*$/i, "")
        .replace(/\s+/g, " ")
        .trim();
      if (r && !/^(?:your|our|this|the|a|an|job|position|role|update|application|status)$/i.test(r) && r.length <= 75) {
        return r;
      }
    }
  }
  return "";
}

function detectStatus(category, subject, body) {
  if (category === EMAIL_CATEGORIES.OFFER_RECEIVED) return "Offer Received";
  if (category === EMAIL_CATEGORIES.APPLICATION_REJECTED) return "Rejected";
  if (category === EMAIL_CATEGORIES.ASSESSMENT_INVITATION) return "Assessment";
  if (category === EMAIL_CATEGORIES.INTERVIEW_INVITATION) return "Interview";
  if (category === EMAIL_CATEGORIES.APPLICATION_SHORTLISTED) return "Interview Scheduled";
  if (category === EMAIL_CATEGORIES.APPLICATION_CONFIRMATION) return "Applied";
  if (category === EMAIL_CATEGORIES.APPLICATION_UPDATE) return "Applied";
  if (OPPORTUNITY_CATEGORIES.has(category)) return "Interested";
  const t = `${subject} ${body}`;
  if (OFFER_RE.test(t)) return "Offer Received";
  if (REJECT_RE.test(t)) return "Rejected";
  if (ASSESSMENT_RE.test(t)) return "Assessment";
  if (INTERVIEW_RE.test(t)) return "Interview";
  return "Applied";
}

function extractContactEmail(headers = {}, from) {
  const candidates = [headers["reply-to"], from].filter(Boolean).map((h) => parseFrom(h));
  for (const c of candidates) {
    if (!c.email || !c.domain) continue;
    if (/^(?:no-?reply|do-?not-?reply|donotreply|mailer-daemon|notifications?|alerts?|bounce|jobalerts)/i.test(c.local)) continue;
    if (domainMatches(c.domain, ATS_DOMAINS) || domainMatches(c.domain, JOB_BOARD_DOMAINS)) continue;
    return c.email;
  }
  return "";
}

function mapLegacyKind(category) {
  if (category === EMAIL_CATEGORIES.OFFER_RECEIVED) return "offer";
  if (category === EMAIL_CATEGORIES.APPLICATION_REJECTED) return "rejection";
  if (category === EMAIL_CATEGORIES.INTERVIEW_INVITATION || category === EMAIL_CATEGORIES.ASSESSMENT_INVITATION || category === EMAIL_CATEGORIES.APPLICATION_SHORTLISTED) {
    return "interview";
  }
  if (OPPORTUNITY_CATEGORIES.has(category)) return "opportunity";
  return "application";
}

/**
 * Multi-signal deterministic email classifier across all 10 Tracktail categories.
 * Works with metadata alone AND richer decoded HTML/plain text body when available.
 */
function classifyEmail(msg = {}) {
  const subject = String(msg.subject || "");
  const snippet = String(msg.snippet || "");
  const bodyText = String(msg.bodyText || msg.textBody || "");
  const labels = new Set(msg.labelIds || []);
  const headers = msg.headers || {};
  const sender = parseFrom(msg.from);
  const combined = `${subject}\n${snippet}\n${bodyText.slice(0, 6000)}`;
  const reasons = [];

  const out = (extra) => ({
    relevant: false,
    category: EMAIL_CATEGORIES.IRRELEVANT,
    kind: null,
    score: 0,
    confidence: 0,
    reasons,
    company: "",
    role: "",
    status: "Applied",
    contactEmail: "",
    senderEmail: sender.email,
    isOpportunity: false,
    isApplicationStatus: false,
    ...extra,
  });

  if (labels.has("SPAM") || labels.has("TRASH")) return out({ reject: "spam" });
  if (TRANSACTIONAL_NOISE_RE.test(subject) || (TRANSACTIONAL_NOISE_RE.test(snippet) && !ROLE_NOUN_RE.test(subject))) {
    return out({ reject: "transactional" });
  }
  if (SOCIAL_RE.test(subject) || labels.has("CATEGORY_SOCIAL")) {
    return out({ reject: "social" });
  }

  const isAts = domainMatches(sender.domain, ATS_DOMAINS);
  const isBoard = domainMatches(sender.domain, JOB_BOARD_DOMAINS);
  const isRecruitingMailbox = /^(?:careers?|jobs?|recruit(?:ing|ment|er)?|talent|hr|hiring|people|applications?|campus|placement|tpo)/i.test(sender.local);
  const isPlacementSender = /\b(?:placement|tpo|career\s+cell|training\s*&?\s*placement)\b/i.test(`${sender.name} ${sender.email} ${subject}`) || /\.edu(?:\.[a-z]{2})?$|\.ac\.in$/i.test(sender.domain);

  // Drop clear course/shopping promo blasts or editorial tips articles UNLESS there are concrete hiring/application signals
  const hasStrongHiringEvidence =
    OFFER_RE.test(combined) ||
    INTERVIEW_RE.test(combined) ||
    ASSESSMENT_RE.test(combined) ||
    SHORTLIST_RE.test(combined) ||
    REJECT_RE.test(combined) ||
    RECEIPT_RE.test(combined) ||
    JOB_DIGEST_RE.test(subject) ||
    (DIRECT_OPPORTUNITY_RE.test(combined) && ROLE_NOUN_RE.test(combined));

  if ((PROMO_NON_JOB_RE.test(subject) || NON_HIRING_EDITORIAL_RE.test(subject)) && !hasStrongHiringEvidence) {
    return out({ reject: "promotional" });
  }

  // Score & determine exact 10-category assignment by specificity priority
  let category = EMAIL_CATEGORIES.IRRELEVANT;
  let score = 0;

  // Priority order handles overlapping wording cleanly (e.g. "thank you for applying; if shortlisted we'll interview")
  if (OFFER_RE.test(subject) || (OFFER_RE.test(combined) && !REJECT_RE.test(combined))) {
    category = EMAIL_CATEGORIES.OFFER_RECEIVED;
    score += 5;
    reasons.push("signal:offer");
  } else if (REJECT_RE.test(subject) || REJECT_RE.test(`${snippet} ${bodyText.slice(0, 2000)}`)) {
    category = EMAIL_CATEGORIES.APPLICATION_REJECTED;
    score += 5;
    reasons.push("signal:rejection");
  } else if (ASSESSMENT_RE.test(subject) || (ASSESSMENT_RE.test(combined) && !JOB_DIGEST_RE.test(subject) && !RECEIPT_RE.test(subject))) {
    category = EMAIL_CATEGORIES.ASSESSMENT_INVITATION;
    score += 5;
    reasons.push("signal:assessment");
  } else if (SHORTLIST_RE.test(subject) || (SHORTLIST_RE.test(`${snippet} ${bodyText.slice(0, 2000)}`) && !RECEIPT_RE.test(subject))) {
    category = EMAIL_CATEGORIES.APPLICATION_SHORTLISTED;
    score += 5;
    reasons.push("signal:shortlisted");
  } else if (INTERVIEW_RE.test(subject) || (INTERVIEW_RE.test(`${snippet} ${bodyText.slice(0, 2000)}`) && !RECEIPT_RE.test(subject) && !JOB_DIGEST_RE.test(subject))) {
    category = EMAIL_CATEGORIES.INTERVIEW_INVITATION;
    score += 5;
    reasons.push("signal:interview");
  } else if (RECEIPT_RE.test(subject) || RECEIPT_RE.test(`${snippet} ${bodyText.slice(0, 1500)}`)) {
    category = EMAIL_CATEGORIES.APPLICATION_CONFIRMATION;
    score += 5;
    reasons.push("signal:application_confirmation");
  } else if (JOB_DIGEST_RE.test(subject) || JOB_DIGEST_RE.test(`${snippet} ${bodyText.slice(0, 1500)}`)) {
    category = EMAIL_CATEGORIES.JOB_DIGEST_OR_RECOMMENDATION;
    score += 4;
    reasons.push("signal:job_digest");
  } else if (APP_UPDATE_RE.test(subject) || (APP_UPDATE_RE.test(combined) && isAts)) {
    category = EMAIL_CATEGORIES.APPLICATION_UPDATE;
    score += 4;
    reasons.push("signal:application_update");
  } else if (
    DIRECT_OPPORTUNITY_RE.test(combined) ||
    (isBoard && ROLE_NOUN_RE.test(combined)) ||
    (isPlacementSender && ROLE_NOUN_RE.test(combined)) ||
    (isRecruitingMailbox && ROLE_NOUN_RE.test(combined))
  ) {
    category = EMAIL_CATEGORIES.NEW_JOB_OPPORTUNITY;
    score += 3;
    reasons.push("signal:new_opportunity");
  }

  if (isAts) { score += 2; reasons.push("sender:ats"); }
  if (isBoard) { score += 2; reasons.push("sender:job_board"); }
  if (isRecruitingMailbox) { score += 2; reasons.push("sender:recruiting_mailbox"); }
  if (isPlacementSender) { score += 2; reasons.push("sender:placement"); }
  if (ROLE_NOUN_RE.test(combined)) { score += 1; reasons.push("role_keyword"); }
  if (/\b(?:apply now|apply here|view job|view opportunity|stipend|salary|ctc|deadline|apply by|location|remote|work from home)\b/i.test(combined)) {
    score += 1;
    reasons.push("job_metadata_terms");
  }

  const company = extractCompany({ subject, snippet, bodyText, from: msg.from });
  const role = extractRole({ subject, snippet, bodyText });
  if (company) { score += 1; reasons.push("company_found"); }
  if (role) { score += 1; reasons.push("role_found"); }

  // Require real hiring signal + sufficient score to avoid casual conversation false positives
  const relevant = category !== EMAIL_CATEGORIES.IRRELEVANT && score >= 4;
  if (!relevant) {
    return out({ score, reject: "not_job_related" });
  }

  const confidence = Math.min(99, 45 + score * 8);
  const kind = mapLegacyKind(category);

  return out({
    relevant: true,
    category,
    kind,
    score,
    confidence,
    company,
    role,
    status: detectStatus(category, subject, combined),
    contactEmail: extractContactEmail(headers, msg.from),
    isOpportunity: OPPORTUNITY_CATEGORIES.has(category),
    isApplicationStatus: APPLICATION_STATUS_CATEGORIES.has(category),
  });
}

const BROAD_HIRING_TERMS = [
  "job", "jobs", "internship", "intern", "hiring", "career", "careers",
  "opportunity", "opportunities", "opening", "openings", "vacancy", "vacancies",
  "recruitment", "recruiter", "placement", "shortlisted", "interview",
  "assessment", '"coding challenge"', '"offer letter"', '"job offer"',
  '"your application"', '"application received"', '"application submitted"',
  '"application update"', '"thank you for applying"', '"apply now"',
];

/**
 * Inclusive 30-day Gmail API search query (never drops promotions/forums or
 * locks out unknown recruiters, placement cells, or new platforms).
 */
function buildGmailQuery({ days = 30 } = {}) {
  const d = Math.min(Math.max(Number(days) || 30, 1), 365);
  return [
    `newer_than:${d}d`,
    "-in:spam",
    "-in:trash",
    "-in:drafts",
    "-in:sent",
    "-category:social",
    `(${BROAD_HIRING_TERMS.join(" OR ")})`,
  ].join(" ");
}

/**
 * Classifies a batch of emails while supporting both opportunity emails and application updates.
 * Note: Unlike the legacy implementation, job digests / recommendations and multiple messages in
 * an opportunity thread are NOT blindly dropped by promotions filters.
 */
function filterJobEmails(messages, ctx = {}) {
  const imported = ctx.importedIds || new Set();
  const stats = {
    scanned: messages.length,
    relevant: 0,
    skipped: { notJobRelated: 0, promotional: 0, transactional: 0, social: 0, alreadyImported: 0, duplicate: 0 },
  };
  const keptByThreadStatus = new Map();
  const seenSig = new Set();
  const kept = [];

  for (const m of messages) {
    const c = classifyEmail(m);
    if (!c.relevant) {
      const k = c.reject;
      if (k === "transactional") stats.skipped.transactional += 1;
      else if (k === "social") stats.skipped.social += 1;
      else if (k === "digest_or_promo" || k === "promotions" || k === "promotional") stats.skipped.promotional += 1;
      else stats.skipped.notJobRelated += 1;
      continue;
    }
    if (imported.has(m.id)) {
      stats.skipped.alreadyImported += 1;
      continue;
    }

    const item = {
      ...m,
      classification: {
        kind: c.kind,
        category: c.category,
        score: c.score,
        confidence: c.confidence,
        reasons: c.reasons,
        isOpportunity: c.isOpportunity,
        isApplicationStatus: c.isApplicationStatus,
      },
      category: c.category,
      company: c.company,
      role: c.role,
      status: c.status,
      contactEmail: c.contactEmail,
      senderEmail: c.senderEmail,
    };
    delete item.headers;
    delete item.labelIds;

    // For application status threads with identical status, keep latest update per thread;
    // opportunity digests/announcements keep distinct opportunities cleanly.
    if (c.isApplicationStatus) {
      const tKey = `${m.threadId || m.id}|${c.status}`;
      if (keptByThreadStatus.has(tKey)) {
        stats.skipped.duplicate += 1;
        continue;
      }
      const sig = c.company && c.role ? `${c.company.toLowerCase()}|${c.role.toLowerCase()}|${c.status}` : null;
      if (sig && seenSig.has(sig)) {
        stats.skipped.duplicate += 1;
        continue;
      }
      keptByThreadStatus.set(tKey, true);
      if (sig) seenSig.add(sig);
    }

    kept.push(item);
  }
  stats.relevant = kept.length;
  return { messages: kept, stats };
}

module.exports = {
  EMAIL_CATEGORIES,
  OPPORTUNITY_CATEGORIES,
  APPLICATION_STATUS_CATEGORIES,
  ATS_DOMAINS,
  JOB_BOARD_DOMAINS,
  buildGmailQuery,
  classifyEmail,
  filterJobEmails,
  extractCompany,
  extractRole,
  extractContactEmail,
  parseFrom,
};

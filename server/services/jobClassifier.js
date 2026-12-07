const { findSkillMentions } = require("./resumeTailoring/skillTaxonomy");
const { parseSafeDate, escapeRegex } = require("./textUtils");

// Curated technical, domain, and professional skills beyond core code taxonomy.
// Ordered longest-first at match time; every entry is matched with strict word boundaries.
const EXTRA_SKILLS = [
  ["data structures", "Data Structures", ["data structure", "dsa", "data structures and algorithms", "data structures & algorithms"]],
  ["algorithms", "Algorithms", ["algorithm", "algorithmic problem solving"]],
  ["problem solving", "Problem Solving", ["problem-solving", "analytical problem solving"]],
  ["communication", "Communication", ["communication skills", "verbal communication", "written communication"]],
  ["object oriented programming", "Object-Oriented Programming", ["oop", "oops", "object-oriented programming", "object oriented design"]],
  ["system design", "System Design", ["systems design", "distributed systems", "low level design", "high level design", "lld", "hld"]],
  ["ui/ux design", "UI/UX Design", ["ui/ux", "ui ux", "ux design", "ui design", "user experience", "user interface design", "wireframing", "prototyping"]],
  ["figma", "Figma", []],
  ["adobe xd", "Adobe XD", []],
  ["photoshop", "Adobe Photoshop", ["adobe photoshop"]],
  ["illustrator", "Adobe Illustrator", ["adobe illustrator"]],
  ["canva", "Canva", []],
  ["excel", "Microsoft Excel", ["ms excel", "microsoft excel", "advanced excel", "google sheets", "spreadsheets"]],
  ["power bi", "Power BI", ["powerbi"]],
  ["tableau", "Tableau", []],
  ["data analysis", "Data Analysis", ["data analytics", "exploratory data analysis", "eda", "statistical analysis"]],
  ["data science", "Data Science", ["data modeling", "predictive modeling"]],
  ["generative ai", "Generative AI", ["gen ai", "genai", "large language models", "llms", "llm", "langchain", "rag", "prompt engineering", "openai api"]],
  ["computer vision", "Computer Vision", ["opencv", "image processing"]],
  ["deep learning", "Deep Learning", ["neural networks"]],
  ["reinforcement learning", "Reinforcement Learning", []],
  ["devops", "DevOps", ["sre", "site reliability"]],
  ["cloud computing", "Cloud Computing", []],
  ["cybersecurity", "Cybersecurity", ["information security", "infosec", "network security", "penetration testing", "owasp"]],
  ["networking", "Computer Networking", ["tcp/ip", "http", "dns", "computer networks"]],
  ["blockchain", "Blockchain", ["web3", "solidity", "smart contracts", "ethereum"]],
  ["android", "Android Development", ["android studio", "jetpack compose", "android sdk"]],
  ["ios", "iOS Development", ["swiftui", "xcode", "uikit"]],
  ["embedded systems", "Embedded Systems", ["microcontrollers", "arduino", "raspberry pi", "rtos", "firmware"]],
  ["product management", "Product Management", ["product strategy", "product roadmap", "user research"]],
  ["project management", "Project Management", ["jira", "trello", "notion", "asana"]],
  ["agile", "Agile", ["scrum", "kanban"]],
  ["business analysis", "Business Analysis", ["requirements gathering", "stakeholder management"]],
  ["financial modeling", "Financial Modeling", ["financial analysis", "valuation", "accounting", "tally"]],
  ["market research", "Market Research", ["competitive analysis", "go-to-market", "gtm"]],
  ["digital marketing", "Digital Marketing", ["social media marketing", "performance marketing", "meta ads", "google ads"]],
  ["seo", "SEO", ["search engine optimization", "sem"]],
  ["content writing", "Content Writing", ["copywriting", "technical writing", "editorial writing"]],
  ["business development", "Business Development", ["b2b sales", "sales", "lead generation", "cold outreach", "crm", "hubspot", "salesforce"]],
  ["leadership", "Leadership", ["team management", "mentoring", "collaboration", "teamwork"]],
  ["time management", "Time Management", []],
  ["critical thinking", "Critical Thinking", []],
  ["attention to detail", "Attention to Detail", []],
  ["prisma", "Prisma", ["prisma orm"]],
  ["drizzle", "Drizzle ORM", []],
  ["supabase", "Supabase", []],
  ["langchain", "LangChain", []],
  ["webrtc", "WebRTC", []],
  ["three.js", "Three.js", ["threejs"]],
  ["webgl", "WebGL", []],
  ["electron", "Electron", []],
  ["playwright", "Playwright", []],
  ["selenium", "Selenium", []],
  ["puppeteer", "Puppeteer", []],
  ["cypress", "Cypress", []],
  ["testing", "Software Testing", ["unit testing", "integration testing", "manual testing", "qa testing", "automation testing"]],
  ["sass", "Sass", ["scss"]],
  ["material ui", "Material UI", ["mui"]],
  ["shadcn/ui", "shadcn/ui", ["shadcn"]],
  ["powerpoint", "Microsoft PowerPoint", ["ms powerpoint"]],
  ["ms word", "Microsoft Word", ["microsoft word", "ms-office", "ms office"]],
  ["english proficiency", "English Proficiency", ["spoken english", "written english", "effective communication"]],
];

function buildExtraMatcher() {
  const entries = [];
  for (const [, canonical, aliases] of EXTRA_SKILLS) {
    const terms = [canonical, ...aliases];
    for (const term of terms) {
      const body = escapeRegex(term.trim()).replace(/\s+/g, "\\s+");
      const re = new RegExp(`(?<![A-Za-z0-9_+#.])${body}(?![A-Za-z0-9_]|[+#](?![A-Za-z0-9]))`, "i");
      entries.push({ canonical, re, len: term.length });
    }
  }
  entries.sort((a, b) => b.len - a.len);
  return entries;
}

const EXTRA_SKILL_MATCHERS = buildExtraMatcher();

// Patterns that are NEVER real skills, even if found in a legacy skills[] column or Internshala badges.
const NON_SKILL_BLOCKLIST_RE =
  /^(?:certific(?:ate|ation)s?(?:\s+provided|\s+of\s+completion)?|letter\s+of\s+recommendation(?:\s+(?:provided|required))?|lor(?:\s+(?:provided|required))?|work\s*from\s*home|wfh|remote|hybrid|on-?site|in-?office|flexible\s+(?:work(?:ing)?\s+)?hours|5\s+days\s+a\s+week|five\s+days\s+a\s+week|informal\s+dress\s+code|free\s+snacks(?:\s*&?\s*beverages)?|health\s+insurance|paid\s+training|mentorship|pre-?placement\s+offer|ppo|job\s+offer|perks?|benefits?|other\s+benefits?|resume(?:\s+required)?|cv(?:\s+required)?|cover\s+letter(?:\s+required)?|portfolio(?:\s+required)?|transcripts?(?:\s+required)?|marksheets?|unpaid|stipend|salary|negotiable|not\s+disclosed|competitive|n\/a|none|null|undefined|freshers?|immediate\s+joiner|available\s+for\s+\d+\s+months?)$/i;

const WORK_ARRANGEMENT_RE = /\b(work\s*from\s*home|wfh|remote(?:\s+first)?|hybrid|on-?site|in-?office|in\s+person)\b/i;

const COMPENSATION_RE =
  /(?:(?:₹|rs\.?|inr|\$|usd|€|eur|£|gbp|aed)\s*\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|lpa|lacs?|lakhs?|cr|crores?))?(?:\s*(?:-|–|—|to)\s*(?:₹|rs\.?|inr|\$|usd|€|eur|£|gbp|aed)?\s*\d[\d,]*(?:\.\d+)?(?:\s?(?:k|m|lpa|lacs?|lakhs?|cr|crores?))?)?(?:\s*(?:\/|per|a)\s*(?:hr|hour|month|mo|yr|year|annum|week|day)|\s*(?:p\.?a\.?|pm|p\.m\.))?|\b\d+(?:\.\d+)?\s*(?:-|–|to)?\s*\d*(?:\.\d+)?\s*(?:lpa|lakhs?\s*(?:per\s*annum|p\.?a\.?)?|per\s*month|\/month)\b|\bunpaid(?:\s+internship)?\b|\bperformance[- ]based\s+(?:incentive|stipend|compensation|pay)\b)/i;

const REQUIRED_DOC_RE =
  /\b(?:resume|curriculum\s+vitae|\bcv\b|cover\s+letter|portfolio|github\s+(?:link|profile|url)|linkedin\s+(?:link|profile|url)|academic\s+transcripts?|transcripts?|marksheets?|id\s+proof|writing\s+sample|work\s+samples?)\b|\b(?:letter\s+of\s+recommendation|lor|certific(?:ate|ation)s?)\s*(?:must\s+be\s+)?(?:required|mandatory|needed|submitted?|attach(?:ed)?|upload(?:ed)?|provided\s+by\s+(?:you|applicant|candidate))\b|\b(?:submit|attach|upload|send|include)\s+(?:your\s+|updated\s+)?(?:resume|cv|cover\s+letter|portfolio|transcripts?|certific(?:ate|ation)s?|letter\s+of\s+recommendation|lor)\b/i;

const EMPLOYER_BENEFIT_RE =
  /\b(?:certificate\s+of\s+completion|certificate\s+provided|letter\s+of\s+recommendation\s+provided|lor\s+provided|5\s+days\s+a\s+week|five\s+days\s+a\s+week|flexible\s+(?:work(?:ing)?\s+)?hours|free\s+snacks|beverages|informal\s+dress\s+code|paid\s+training|mentorship|pre-?placement\s+offer|\bppo\b|job\s+offer(?:\s+on\s+conversion)?|health\s+insurance|medical\s+insurance|travel\s+allowance|relocation\s+(?:assistance|allowance)|esops?|equity\s+options?|performance[- ]based\s+(?:bonus|incentives?)|laptop\s+provided|internet\s+reimbursement|wellness\s+(?:allowance|stipend)|paid\s+time\s+off|pto)\b|^(?:certificate|certification|certifications|letter\s+of\s+recommendation|lor)$/i;

const QUALIFICATION_RE =
  /\b(?:bachelor(?:'s)?|master(?:'s)?|b\.?\s?tech|m\.?\s?tech|b\.?\s?e\.?\b|m\.?\s?e\.?\b|b\.?\s?sc|m\.?\s?sc|\bbca\b|\bmca\b|\bbba\b|\bmba\b|ph\.?\s?d|diploma|undergraduate|postgraduate|any\s+graduate|degree\s+in|currently\s+enrolled|pursuing\s+(?:a\s+)?degree|graduat(?:ing|ion)\s+(?:year|batch|in\s+20\d{2})|\bcgpa\b|\bgpa\b|minimum\s+\d+(?:\.\d+)?%|202[4-9]\s+(?:batch|passout|graduate)|eligible|eligibility|available\s+for\s+(?:full\s+time|in-office|work\s+from\s+home|\d+\s*(?:months?|weeks?))|relevant\s+(?:skills?\s+and\s+interests?|experience)|freshers?\s+(?:can|are\s+welcome|welcome)|\d+\+?\s*(?:-\s*\d+\s*)?(?:years?|yrs?)\s+(?:of\s+)?experience)\b/i;

const DEADLINE_LINE_RE =
  /(?:apply\s+by|application\s+deadline|last\s+date(?:\s+to\s+apply)?|deadline|closing\s+date|apply\s+before|closes?\s+on)\s*[:\-–]?\s*([A-Za-z0-9,'/\-\s]{4,40})/i;

const DURATION_RE = /\b(\d+\s*(?:-|to|–)?\s*\d*\s*(?:months?|weeks?|years?))\s*(?:internship|duration|contract|program)?\b/i;
const OPENINGS_RE = /(?:number\s+of\s+openings?|openings?|vacancies|positions?)\s*[:\-–]?\s*(\d{1,4})/i;
const EMPLOYMENT_TYPE_RE = /\b(full[- ]?time|part[- ]?time|internship|intern\b|contract|freelance|apprenticeship|hackathon|fellowship|temporary|volunteer)\b/i;
const EXP_LEVEL_RE = /\b(entry[- ]?level|junior|mid[- ]?level|senior|lead|staff|principal|fresher|intern|associate|executive)\b/i;

function cleanText(val) {
  return String(val == null ? "" : val).replace(/\s+/g, " ").trim();
}

function normalizeWorkArrangement(val) {
  const s = cleanText(val);
  if (!s) return null;
  if (/\b(?:work\s*from\s*home|wfh)\b/i.test(s)) return "Work from home";
  if (/\bhybrid\b/i.test(s)) return "Hybrid";
  if (/\bremote\b/i.test(s)) return "Remote";
  if (/\b(?:on-?site|in-?office|in\s+person)\b/i.test(s)) return "On-site";
  return null;
}

function normalizeEmploymentType(val) {
  const s = cleanText(val);
  if (!s) return null;
  const low = s.toLowerCase();
  if (/hackathon/i.test(low)) return "Hackathon";
  if (/intern(?:ship)?/i.test(low)) return "Internship";
  if (/full[- ]?time/i.test(low)) return "Full-time";
  if (/part[- ]?time/i.test(low)) return "Part-time";
  if (/contract/i.test(low)) return "Contract";
  if (/apprentice/i.test(low)) return "Apprenticeship";
  if (/fellowship/i.test(low)) return "Fellowship";
  if (/freelance/i.test(low)) return "Freelance";
  return null;
}

const MONTH_INDEX = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
  sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

function parseCalendarDateUtc(rawStr) {
  const s = cleanText(rawStr).replace(/^(?:on|by)\s+/i, "");
  // YYYY-MM-DD
  const iso = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso) {
    const dt = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
    return Number.isNaN(dt.getTime()) ? null : dt;
  }
  // DD Mon YYYY or DD Mon' 26
  const dmy = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})['’]?\s*,?\s*(\d{2,4})$/);
  if (dmy) {
    const mIdx = MONTH_INDEX[dmy[2].toLowerCase()];
    if (mIdx !== undefined) {
      const yRaw = Number(dmy[3]);
      const year = yRaw < 100 ? 2000 + yRaw : yRaw;
      const dt = new Date(Date.UTC(year, mIdx, Number(dmy[1])));
      return Number.isNaN(dt.getTime()) ? null : dt;
    }
  }
  // Mon DD, YYYY
  const mdy = s.match(/^([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(\d{2,4})$/i);
  if (mdy) {
    const mIdx = MONTH_INDEX[mdy[1].toLowerCase()];
    if (mIdx !== undefined) {
      const yRaw = Number(mdy[3]);
      const year = yRaw < 100 ? 2000 + yRaw : yRaw;
      const dt = new Date(Date.UTC(year, mIdx, Number(mdy[2])));
      return Number.isNaN(dt.getTime()) ? null : dt;
    }
  }
  return parseSafeDate(s);
}

function extractDeadlineFromText(text) {
  const src = String(text || "");
  if (!src) return null;
  const m = src.match(DEADLINE_LINE_RE);
  if (!m) return null;
  const parsed = parseCalendarDateUtc(m[1]);
  if (parsed && parsed.getUTCFullYear() >= 2020 && parsed.getUTCFullYear() <= 2035) {
    return parsed.toISOString();
  }
  return null;
}

/**
 * Extract all canonical real skills present inside arbitrary text using
 * both core programming/cloud taxonomy and curated domain/professional skills.
 */
function extractSkillsFromText(text) {
  const src = String(text || "");
  if (!src.trim()) return [];
  const found = [];
  const seen = new Set();
  const push = (name) => {
    const k = name.toLowerCase();
    if (!seen.has(k)) {
      seen.add(k);
      found.push(name);
    }
  };

  for (const mention of findSkillMentions(src)) {
    push(mention.name);
  }
  for (const entry of EXTRA_SKILL_MATCHERS) {
    if (entry.re.test(src)) {
      push(entry.canonical);
    }
  }
  return found;
}

/**
 * Classify a single extracted token or bullet line into one of the canonical categories.
 * Returns { category, normalizedValue, confidence } where category is one of:
 *   "skills" | "workArrangement" | "requiredDocuments" | "benefitsAndPerks" |
 *   "qualificationsAndEligibility" | "compensation" | "jobDetails" | "additionalInformation"
 */
function classifyToken(rawToken, contextHint = null) {
  const token = cleanText(rawToken).replace(/^[•●▪◦‣∙·*\-–—]+\s*/, "");
  if (!token || token.length < 2 || /^(?:null|undefined|n\/a|none|tbd|-+)$/i.test(token)) {
    return null;
  }

  // 1. Work Arrangement (e.g., "Work from home", "Remote", "Hybrid")
  if (WORK_ARRANGEMENT_RE.test(token) && token.length <= 45) {
    const mode = normalizeWorkArrangement(token);
    if (mode && !/\b(?:job|role|internship|developer|engineer)\b/i.test(token)) {
      return { category: "workArrangement", normalizedValue: mode, confidence: 0.96 };
    }
  }

  // 2. Compensation (e.g., "₹20,000/month", "Unpaid", "$100k - $120k")
  if (
    COMPENSATION_RE.test(token) &&
    token.length <= 85 &&
    !/\b(?:years?|experience|openings?|cgpa)\b/i.test(token)
  ) {
    return {
      category: "compensation",
      normalizedValue: /^unpaid$/i.test(token) ? "Unpaid" : token,
      confidence: 0.95,
    };
  }

  // 3. Required Documents vs Employer-Provided Benefits/Perks (must check required FIRST)
  if (REQUIRED_DOC_RE.test(token)) {
    let val = token;
    if (/^(?:resume|cv)$/i.test(val)) val = "Resume required";
    else if (/^cover\s+letter$/i.test(val)) val = "Cover letter required";
    else if (/^portfolio$/i.test(val)) val = "Portfolio required";
    return { category: "requiredDocuments", normalizedValue: val, confidence: 0.95 };
  }

  if (EMPLOYER_BENEFIT_RE.test(token) && !/\brequired\b/i.test(token)) {
    let val = token;
    if (/^(?:certificate|certification|certifications|certificate\s+provided)$/i.test(val)) {
      val = "Certificate provided";
    } else if (/^(?:letter\s+of\s+recommendation|lor)$/i.test(val)) {
      val = "Letter of recommendation provided";
    }
    return { category: "benefitsAndPerks", normalizedValue: val, confidence: 0.94 };
  }

  // 4. Qualifications & Eligibility (degrees, CGPA, batch year, years of experience)
  if (QUALIFICATION_RE.test(token)) {
    return { category: "qualificationsAndEligibility", normalizedValue: token, confidence: 0.92 };
  }

  // 5. Blocklist guard before attempting skill recognition
  if (NON_SKILL_BLOCKLIST_RE.test(token)) {
    return { category: "benefitsAndPerks", normalizedValue: token, confidence: 0.8 };
  }

  // 6. Real Skills: only classify as skill when backed by taxonomy/curated domain list OR
  // crisp tech-identifier inside an explicit skills context without non-skill words.
  if (token.length <= 60) {
    const matched = extractSkillsFromText(token);
    if (matched.length === 1 && token.split(/\s+/).length <= 5) {
      return { category: "skills", normalizedValue: matched[0], confidence: 0.98 };
    }
    // Compound skill token like "React.js / Node.js" or "HTML & CSS"
    if (matched.length > 1 && token.split(/\s+/).length <= 8 && !/[.!?]$/.test(token)) {
      return { category: "skills", normalizedValue: matched, multiple: true, confidence: 0.92 };
    }
  }

  // 7. Job Details metadata tokens (e.g., "3 months duration", "5 openings", "Full-time")
  if (token.length <= 50) {
    if (OPENINGS_RE.test(token) || DURATION_RE.test(token) || DEADLINE_LINE_RE.test(token)) {
      return { category: "jobDetails", normalizedValue: token, confidence: 0.85 };
    }
    if (/^(?:full[- ]?time|part[- ]?time|internship|contract|apprenticeship|freelance)$/i.test(token)) {
      return { category: "jobDetails", normalizedValue: normalizeEmploymentType(token) || token, confidence: 0.9 };
    }
  }

  // 8. Context-guided crisp skill token (only if explicitly tagged under Required Skills AND looks like a short skill tag, not prose/perks)
  if (
    contextHint === "skills" &&
    token.length >= 2 &&
    token.length <= 36 &&
    token.split(/\s+/).length <= 3 &&
    !/[!?]|offer|bonus|stipend|salary|free|dress|days|certificate|letter|remote|hybrid|office|home|degree|cgpa|resume|apply|openings|perk|benefit|month|year|deadline/i.test(token) &&
    !/^\d+$/.test(token)
  ) {
    return { category: "skills", normalizedValue: token, confidence: 0.72 };
  }

  // 9. Preserve unclassified tokens cleanly rather than silently discarding them!
  return { category: "additionalInformation", normalizedValue: token, confidence: 0.5 };
}

function dedupeStrings(arr, max = 50) {
  const out = [];
  const seen = new Set();
  for (const item of arr || []) {
    const v = cleanText(item);
    if (!v) continue;
    const key = v.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(v);
    if (out.length >= max) break;
  }
  return out;
}

const SECTION_HEADINGS = [
  { key: "skills", re: /^(?:required\s+skills?|skills?\s+required|skill\(s\)\s+required|technical\s+skills?|core\s+skills?|key\s+skills?|must[- ]have\s+skills?|skills?)$/i },
  { key: "qualifications", re: /^(?:who\s+can\s+apply|eligibility(?:\s+criteria)?|qualifications?|minimum\s+qualifications?|preferred\s+qualifications?|education|requirements?|what\s+you\s+need|requirements?\s+(?:&|and)\s+qualifications?)$/i },
  { key: "responsibilities", re: /^(?:key\s+responsibilities|responsibilities|selected\s+intern(?:'s|s')?\s+day-to-day\s+responsibilities\s+include|day-to-day\s+responsibilities|what\s+you(?:'ll|\s+will)\s+do|role\s+responsibilities|duties|about\s+the\s+(?:role|internship|job|work\s+from\s+home\s+(?:job|internship)))$/i },
  { key: "documents", re: /^(?:required\s+documents?|documents?\s+required|application\s+materials|what\s+to\s+submit)$/i },
  { key: "benefits", re: /^(?:perks?|benefits?|benefits?\s+(?:&|and)\s+perks?|what\s+we\s+offer|rewards?\s+(?:&|and)\s+benefits?)$/i },
  { key: "compensation", re: /^(?:stipend|salary|compensation|pay(?:\s+package)?)$/i },
  { key: "openings", re: /^(?:number\s+of\s+openings?|openings?|vacancies)$/i },
  { key: "overview", re: /^(?:about\s+the\s+company|company\s+overview|overview|about\s+us|summary|job\s+summary)$/i },
  { key: "ignoreAds", re: /^(?:earn\s+certifications\s+in\s+these\s+skills|other\s+requirements?)$/i },
];

function matchHeading(line) {
  const t = cleanText(line)
    .replace(/^#+\s*/, "")
    .replace(/\*\*/g, "")
    .replace(/[:：]\s*$/, "")
    .trim();
  if (!t || t.length > 85 || /^[•●▪◦‣∙·*\-–—]\s/.test(line)) return null;
  for (const h of SECTION_HEADINGS) {
    if (h.re.test(t)) return h.key;
  }
  return null;
}

const SKIP_PROMO_LINE_RE = /^(?:learn\s+[A-Za-z0-9.+# ]{2,30}|earn\s+certifications?\s+in\s+these\s+skills|only\s+those\s+candidates\s+can\s+apply\s+who:?)$/i;

/**
 * Comprehensive job classification across all 9 UI & API sections.
 * Accepts raw DB rows, extension payloads, email-extracted blocks, or manual form inputs.
 */
function classifyJobInformation(input = {}) {
  const rawSkills = Array.isArray(input.skills) ? [...input.skills] : [];
  const existingStructured =
    input.structuredDetails && typeof input.structuredDetails === "object"
      ? input.structuredDetails
      : input.structured_details && typeof input.structured_details === "object"
        ? input.structured_details
        : null;

  const buckets = {
    requiredSkills: [],
    qualificationsAndEligibility: [],
    responsibilities: [],
    requiredDocuments: [],
    benefitsAndPerks: [],
    additionalInformation: [],
  };

  let workArrangement = normalizeWorkArrangement(
    input.workArrangement || input.remoteType || input.remote_type || existingStructured?.workArrangement
  );
  if (!workArrangement && WORK_ARRANGEMENT_RE.test(cleanText(input.location))) {
    workArrangement = normalizeWorkArrangement(input.location);
  }
  if (!workArrangement && WORK_ARRANGEMENT_RE.test(cleanText(input.title))) {
    workArrangement = normalizeWorkArrangement(input.title);
  }

  let compensation = cleanText(
    input.compensation || input.salaryText || input.salary_text || existingStructured?.compensation
  ) || null;
  if (compensation && /not\s+disclosed|null|undefined|^n\/a$/i.test(compensation)) {
    compensation = null;
  }

  let employmentType = normalizeEmploymentType(
    input.employmentType || input.jobType || input.job_type || existingStructured?.jobDetails?.employmentType
  );
  if (!employmentType) {
    const titleLow = cleanText(input.title);
    if (/hackathon/i.test(titleLow)) employmentType = "Hackathon";
    else if (/\bintern(?:ship)?\b/i.test(titleLow)) employmentType = "Internship";
  }

  let experienceLevel = cleanText(
    input.experienceLevel || input.experience_level || existingStructured?.jobDetails?.experienceLevel
  ) || null;
  let duration = cleanText(input.duration || existingStructured?.jobDetails?.duration) || null;
  let openings = cleanText(input.openings || existingStructured?.jobDetails?.openings) || null;
  let department = cleanText(input.department || existingStructured?.jobDetails?.department) || null;
  let startDate = cleanText(input.startDate || existingStructured?.jobDetails?.startDate) || null;
  let location = cleanText(input.location || existingStructured?.jobDetails?.location) || null;

  let applicationDeadline = null;
  const rawDeadline =
    input.applicationDeadline ||
    input.application_deadline ||
    input.validThrough ||
    existingStructured?.jobDetails?.applicationDeadline;
  if (rawDeadline) {
    const d = parseSafeDate(rawDeadline);
    if (d) applicationDeadline = d.toISOString();
  }

  // Carry over pre-classified structuredDetails arrays (still re-validating skills cleanly)
  if (existingStructured) {
    for (const s of existingStructured.requiredSkills || []) rawSkills.push(s);
    for (const q of existingStructured.qualificationsAndEligibility || []) buckets.qualificationsAndEligibility.push(q);
    for (const r of existingStructured.responsibilities || []) buckets.responsibilities.push(r);
    for (const d of existingStructured.requiredDocuments || []) buckets.requiredDocuments.push(d);
    for (const b of existingStructured.benefitsAndPerks || []) buckets.benefitsAndPerks.push(b);
    for (const a of existingStructured.additionalInformation || []) buckets.additionalInformation.push(a);
  }

  const routeClassified = (res, rawOriginal) => {
    if (!res) return;
    if (res.category === "skills") {
      if (res.multiple && Array.isArray(res.normalizedValue)) {
        buckets.requiredSkills.push(...res.normalizedValue);
      } else {
        buckets.requiredSkills.push(res.normalizedValue);
      }
    } else if (res.category === "workArrangement") {
      if (!workArrangement) workArrangement = res.normalizedValue;
    } else if (res.category === "compensation") {
      if (!compensation) compensation = res.normalizedValue;
      else if (compensation.toLowerCase() !== String(res.normalizedValue).toLowerCase()) {
        buckets.additionalInformation.push(res.normalizedValue);
      }
    } else if (res.category === "requiredDocuments") {
      buckets.requiredDocuments.push(res.normalizedValue);
    } else if (res.category === "benefitsAndPerks") {
      buckets.benefitsAndPerks.push(res.normalizedValue);
    } else if (res.category === "qualificationsAndEligibility") {
      buckets.qualificationsAndEligibility.push(res.normalizedValue);
    } else if (res.category === "jobDetails") {
      const mOpen = String(rawOriginal || res.normalizedValue).match(OPENINGS_RE);
      const mDur = String(rawOriginal || res.normalizedValue).match(DURATION_RE);
      const mEmp = normalizeEmploymentType(res.normalizedValue);
      if (mOpen && !openings) openings = mOpen[1];
      else if (mDur && !duration) duration = cleanText(mDur[1]);
      else if (mEmp && !employmentType) employmentType = mEmp;
      else buckets.additionalInformation.push(cleanText(rawOriginal || res.normalizedValue));
    } else {
      buckets.additionalInformation.push(res.normalizedValue);
    }
  };

  // Reclassify all raw skill tags (cleans old corrupted DB records cleanly without losing info)
  for (const raw of rawSkills) {
    if (typeof raw !== "string") continue;
    const res = classifyToken(raw, "skills");
    routeClassified(res, raw);
  }

  // Parse description sections & extract structured facts
  const desc = String(input.description || "").replace(/\r\n?/g, "\n").trim();
  const overviewLines = [];
  if (desc) {
    if (!applicationDeadline) {
      applicationDeadline = extractDeadlineFromText(desc);
    }
    if (!workArrangement) {
      const m = desc.slice(0, 1000).match(WORK_ARRANGEMENT_RE);
      if (m) workArrangement = normalizeWorkArrangement(m[1]);
    }
    if (!compensation) {
      const m = desc.slice(0, 1500).match(COMPENSATION_RE);
      if (m) compensation = cleanText(m[0]).slice(0, 120);
    }
    if (!openings) {
      const m = desc.match(OPENINGS_RE);
      if (m) openings = m[1];
    }
    if (!duration) {
      const m = desc.match(/\b(?:duration|internship\s+duration)\s*[:\-–]?\s*(\d+\s*(?:-|to|–)?\s*\d*\s*(?:months?|weeks?|years?))/i);
      if (m) duration = cleanText(m[1]);
    }
    if (!employmentType) {
      const m = desc.slice(0, 600).match(EMPLOYMENT_TYPE_RE);
      if (m) employmentType = normalizeEmploymentType(m[1]);
    }

    const lines = desc.split("\n");
    let section = "preamble";

    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i];
      const trimmed = cleanText(rawLine);
      if (!trimmed) continue;

      const heading = matchHeading(trimmed);
      if (heading) {
        section = heading;
        continue;
      }

      if (SKIP_PROMO_LINE_RE.test(trimmed)) continue;

      // Openings line right below an "Openings" heading or inline
      if (section === "openings" && /^\d{1,4}$/.test(trimmed)) {
        if (!openings) openings = trimmed;
        continue;
      }

      const isBullet = /^[•●▪◦‣∙·*\-–—]\s*/.test(rawLine.trim()) || /^\d{1,2}[.)]\s+/.test(rawLine.trim());
      const contentLine = trimmed.replace(/^[•●▪◦‣∙·*\-–—]+\s*/, "").replace(/^\d{1,2}[.)]\s+/, "").trim();
      if (!contentLine) continue;

      if (section === "ignoreAds") {
        // Skip Internshala course upsells ("Learn Python"), keep genuine info otherwise
        if (!/^learn\s+/i.test(contentLine)) {
          routeClassified(classifyToken(contentLine), contentLine);
        }
        continue;
      }

      if (section === "skills") {
        // Split comma/pipe-separated skill lists on a line
        const parts = contentLine.includes(",") || contentLine.includes("|")
          ? contentLine.split(/[,|•]/).map(cleanText).filter(Boolean)
          : [contentLine];
        for (const p of parts) {
          routeClassified(classifyToken(p, "skills"), p);
        }
        continue;
      }

      if (section === "benefits") {
        const parts = contentLine.includes(",") && !/\d,\d/.test(contentLine)
          ? contentLine.split(/[,•]/).map(cleanText).filter(Boolean)
          : [contentLine];
        for (const p of parts) {
          const res = classifyToken(p);
          if (res && res.category === "requiredDocuments") buckets.requiredDocuments.push(res.normalizedValue);
          else if (res && res.category === "workArrangement") {
            if (!workArrangement) workArrangement = res.normalizedValue;
          } else {
            buckets.benefitsAndPerks.push(p);
          }
        }
        continue;
      }

      if (section === "documents") {
        const res = classifyToken(contentLine);
        buckets.requiredDocuments.push(
          res && res.category === "requiredDocuments" ? res.normalizedValue : contentLine
        );
        continue;
      }

      if (section === "qualifications") {
        const res = classifyToken(contentLine);
        if (res && res.category === "requiredDocuments") {
          buckets.requiredDocuments.push(res.normalizedValue);
        } else if (res && res.category === "skills") {
          buckets.requiredSkills.push(...(Array.isArray(res.normalizedValue) ? res.normalizedValue : [res.normalizedValue]));
        } else {
          buckets.qualificationsAndEligibility.push(contentLine);
        }
        continue;
      }

      if (section === "responsibilities") {
        if (isBullet || contentLine.length >= 12) {
          buckets.responsibilities.push(contentLine);
        } else {
          overviewLines.push(contentLine);
        }
        // Also extract real skills mentioned inside responsibilities without polluting with non-skills
        for (const skill of extractSkillsFromText(contentLine)) {
          buckets.requiredSkills.push(skill);
        }
        continue;
      }

      if (section === "compensation") {
        if (!compensation && COMPENSATION_RE.test(contentLine)) {
          compensation = contentLine.slice(0, 120);
        }
        continue;
      }

      // Preamble / overview / unsectioned prose
      if (isBullet) {
        if (REQUIRED_DOC_RE.test(contentLine)) {
          const res = classifyToken(contentLine);
          buckets.requiredDocuments.push(res?.normalizedValue || contentLine);
        } else if (EMPLOYER_BENEFIT_RE.test(contentLine)) {
          const res = classifyToken(contentLine);
          buckets.benefitsAndPerks.push(res?.normalizedValue || contentLine);
        } else if (QUALIFICATION_RE.test(contentLine)) {
          buckets.qualificationsAndEligibility.push(contentLine);
        } else {
          buckets.responsibilities.push(contentLine);
        }
      } else {
        overviewLines.push(contentLine);
      }

      // Pull confirmed technical skills from JD text (safe word-boundary match only)
      for (const skill of extractSkillsFromText(contentLine)) {
        buckets.requiredSkills.push(skill);
      }
    }
  }

  // Fallback experienceLevel from qualifications if still empty
  if (!experienceLevel && employmentType === "Internship") {
    experienceLevel = "Internship";
  }

  const requiredSkills = dedupeStrings(buckets.requiredSkills, 30);
  const qualificationsAndEligibility = dedupeStrings(buckets.qualificationsAndEligibility, 25);
  const responsibilities = dedupeStrings(buckets.responsibilities, 25);
  const requiredDocuments = dedupeStrings(buckets.requiredDocuments, 20);
  const benefitsAndPerks = dedupeStrings(buckets.benefitsAndPerks, 25);
  const additionalInformation = dedupeStrings(buckets.additionalInformation, 25);

  let overview = cleanText(existingStructured?.overview);
  if (!overview && overviewLines.length) {
    overview = overviewLines.join("\n").slice(0, 1500).trim();
  }
  if (!overview && desc && !responsibilities.length && !qualificationsAndEligibility.length) {
    overview = desc.slice(0, 1500).trim();
  }

  const structuredDetails = {
    overview: overview || null,
    requiredSkills,
    qualificationsAndEligibility,
    responsibilities,
    requiredDocuments,
    benefitsAndPerks,
    workArrangement: workArrangement || null,
    compensation: compensation || null,
    jobDetails: {
      employmentType: employmentType || null,
      duration: duration || null,
      openings: openings || null,
      experienceLevel: experienceLevel || null,
      department: department || null,
      location: location || null,
      applicationDeadline: applicationDeadline || null,
      startDate: startDate || null,
    },
    additionalInformation,
  };

  return {
    skills: requiredSkills,
    workArrangement: structuredDetails.workArrangement,
    compensation: structuredDetails.compensation,
    employmentType,
    experienceLevel,
    applicationDeadline,
    structuredDetails,
  };
}

/**
 * Convenience helper to sanitize a raw skills array cleanly (used on write & read paths).
 */
function normalizeSkillsList(rawSkills = [], description = "") {
  return classifyJobInformation({ skills: rawSkills, description }).skills;
}

/**
 * Map a persisted SQL/Prisma job row (snake_case or camelCase) into
 * classifyJobInformation while allowing field overrides.
 */
function classifyJobRecord(job = {}, overrides = {}) {
  return classifyJobInformation({
    title: job.title,
    company:
      overrides.company !== undefined
        ? overrides.company
        : (job.companies?.name ?? job.company),
    location: job.location,
    remoteType: job.remote_type ?? job.workArrangement,
    salaryText: job.salary_text ?? job.compensation,
    jobType: job.job_type ?? job.employmentType,
    experienceLevel: job.experience_level ?? job.experienceLevel,
    skills: job.skills,
    description: job.description,
    structuredDetails: job.structured_details ?? job.structuredDetails,
    applicationDeadline: job.application_deadline ?? job.applicationDeadline,
    ...overrides,
  });
}

function serializeClassifiedJob(job, overrides = {}) {
  const classified = classifyJobRecord(job, overrides);
  return {
    ...job,
    skills: classified.skills,
    workArrangement: classified.workArrangement,
    compensation: classified.compensation,
    employmentType: classified.employmentType,
    applicationDeadline: classified.applicationDeadline,
    structuredDetails: classified.structuredDetails,
    visibility: job.visibility || (job.owner_user_id ? "PRIVATE" : "GLOBAL"),
    createdByRole: job.created_by_role || (job.owner_user_id ? "USER" : "ADMIN"),
  };
}

module.exports = {
  classifyToken,
  classifyJobInformation,
  classifyJobRecord,
  serializeClassifiedJob,
  normalizeSkillsList,
  extractSkillsFromText,
  extractDeadlineFromText,
  normalizeWorkArrangement,
  normalizeEmploymentType,
  NON_SKILL_BLOCKLIST_RE,
  WORK_ARRANGEMENT_RE,
  COMPENSATION_RE,
  REQUIRED_DOC_RE,
  EMPLOYER_BENEFIT_RE,
  QUALIFICATION_RE,
};

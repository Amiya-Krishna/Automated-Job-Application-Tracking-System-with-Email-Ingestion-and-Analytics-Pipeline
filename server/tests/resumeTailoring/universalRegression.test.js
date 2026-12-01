// Comprehensive regression suite for the universal hyperlink engine,
// ATS-friendly PDF/DOCX/HTML formatting, intelligent pagination, and
// evidence-preserving content condensation & traceability.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const zlib = require("zlib");
const { pathToFileURL } = require("url");
const PDFDocument = require("pdfkit");

const { extractResumeText } = require("../../services/resumeTailoring/fileExtract");
const { parseResume } = require("../../services/resumeTailoring/resumeParser");
const {
  bindLinks,
  normalizeHref,
  classifyLinkType,
  resolveTextLinkSpans,
  resolveContactLinks,
} = require("../../services/resumeTailoring/linkBinding");
const { analyzeJobDescription } = require("../../services/resumeTailoring/jdAnalyzer");
const { matchRequirements } = require("../../services/resumeTailoring/matcher");
const { buildTailoring, resolveProfile, verifyResult } = require("../../services/resumeTailoring/engine");
const { AIProvider } = require("../../services/resumeTailoring/providers/base");
const { exportProfile, selectLayoutPreset } = require("../../services/resumeTailoring/resumeRenderer");
const { RESUME_FORMAT_CONFIG } = require("../../services/resumeTailoring/constants");
const { FakeLlm, LONG_TAIL } = require("./helpers");
const fx = require("./fixtures");

const STD = pathToFileURL(path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts")).href + "/";

function unzipDocx(buf) {
  const eocdSig = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i -= 1) {
    if (buf.readUInt32LE(i) === eocdSig) { eocd = i; break; }
  }
  assert.ok(eocd !== -1, "valid DOCX zip EOCD");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  const out = {};
  for (let i = 0; i < count; i += 1) {
    const cm = buf.readUInt16LE(off + 10);
    const cs = buf.readUInt32LE(off + 20);
    const nl = buf.readUInt16LE(off + 28);
    const el = buf.readUInt16LE(off + 30);
    const cl = buf.readUInt16LE(off + 32);
    const lo = buf.readUInt32LE(off + 42);
    const name = buf.toString("utf8", off + 46, off + 46 + nl);
    const lnl = buf.readUInt16LE(lo + 26);
    const lel = buf.readUInt16LE(lo + 28);
    const ds = lo + 30 + lnl + lel;
    const raw = buf.subarray(ds, ds + cs);
    out[name] = cm === 8 ? zlib.inflateRawSync(raw) : raw;
    off += 46 + nl + el + cl;
  }
  return out;
}

function inspectDocxStructure(buf) {
  const entries = unzipDocx(buf);
  const relsXml = entries["word/_rels/document.xml.rels"]?.toString("utf8") || "";
  const docXml = entries["word/document.xml"]?.toString("utf8") || "";
  const stylesXml = entries["word/styles.xml"]?.toString("utf8") || "";
  const rels = {};
  for (const m of relsXml.matchAll(/<Relationship\b[^>]*>/g)) {
    const tag = m[0];
    if (!/relationships\/hyperlink/.test(tag)) continue;
    const id = tag.match(/\bId="([^"]+)"/)?.[1];
    const target = tag.match(/\bTarget="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
    const mode = tag.match(/\bTargetMode="([^"]+)"/)?.[1];
    if (id && target) rels[id] = { target, mode };
  }
  const hyperlinks = [];
  for (const m of docXml.matchAll(/<w:hyperlink\b[^>]*r:id="([^"]+)"[^>]*>([\s\S]*?)<\/w:hyperlink>/g)) {
    const rId = m[1];
    const inner = m[2];
    const text = [...inner.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map((t) => t[1]).join("");
    const color = inner.match(/<w:color\b[^>]*w:val="([^"]+)"/)?.[1] || null;
    const boldExplicitFalse = /<w:b\b[^>]*w:val="false"/.test(inner) || !/<w:b\b(?![^>]*w:val="false")/.test(inner);
    const font = inner.match(/<w:rFonts\b[^>]*w:ascii="([^"]+)"/)?.[1] || null;
    hyperlinks.push({ rId, url: rels[rId]?.target || null, mode: rels[rId]?.mode || null, text, color, boldExplicitFalse, font });
  }
  const paragraphs = [...docXml.matchAll(/<w:p\b[^>]*>[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
  const pgSz = docXml.match(/<w:pgSz\b([^>]+)\/>/)?.[1] || "";
  const pgMar = docXml.match(/<w:pgMar\b([^>]+)\/>/)?.[1] || "";
  return { rels, hyperlinks, paragraphs, pgSz, pgMar, docXml, stylesXml };
}

async function inspectPdfFull(buf) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), standardFontDataUrl: STD, verbosity: 0 }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    const [annots, content, ops] = await Promise.all([
      page.getAnnotations(),
      page.getTextContent({ disableCombineTextItems: true }),
      page.getOperatorList(),
    ]);
    const items = content.items
      .filter((it) => it.str && it.str.trim())
      .map((it) => ({
        str: it.str,
        x: it.transform[4],
        y: it.transform[5],
        w: it.width || 0,
        size: Math.hypot(it.transform[0], it.transform[1]),
      }));
    const links = annots
      .filter((a) => a.subtype === "Link" && (a.url || a.unsafeUrl))
      .map((a) => {
        const [x1, y1, x2, y2] = a.rect;
        const hit = items.filter((i) => i.y >= y1 - 1 && i.y <= y2 + 1 && i.x < x2 && i.x + i.w > x1).sort((p, q) => p.x - q.x);
        return { url: a.url || a.unsafeUrl, label: hit.map((h) => h.str).join("").trim(), rect: a.rect, page: n };
      });
    const colors = new Set();
    for (let i = 0; i < ops.fnArray.length; i += 1) {
      if (ops.fnArray[i] === pdfjs.OPS.setFillRGBColor) {
        colors.add(String(ops.argsArray[i][0]).replace("#", "").toLowerCase());
      }
    }
    pages.push({ page: n, width: vp.width, height: vp.height, items, links, colors });
  }
  const numPages = doc.numPages;
  await doc.destroy();
  return { numPages, pages, allLinks: pages.flatMap((p) => p.links) };
}

/** Synthesize a realistic uploaded PDF with prefixed contact handles and multi-project links (like Ts_original.pdf). */
function buildPrefixedContactResumePdf() {
  const lines = [
    "PRIYA SHARMA",
    "Full-Stack Software Engineer | React, Next.js, Node.js, PostgreSQL",
    "Bengaluru, India | +91 98765 12345 | priya.sharma@example.com",
    "Portfolio: priyasharma.dev | LinkedIn: /in/priya-sharma | GitHub: /priya-sharma | LeetCode",
    "PROFESSIONAL SUMMARY",
    "Software engineer experienced in Node.js, TypeScript, React, and PostgreSQL backend pipelines.",
    "TECHNICAL SKILLS",
    "Languages: TypeScript, JavaScript, Python, SQL",
    "Backend: Node.js, Express, PostgreSQL, Redis, Docker",
    "EXPERIENCE",
    "Backend Intern — CloudNine Systems Certificate May 2025 - Aug 2025",
    "• Built REST APIs with Node.js and PostgreSQL.",
    "PROJECTS",
    "PulseTrack — Workflow Automation Engine GitHub | Live Demo",
    "Node.js, TypeScript, PostgreSQL, Redis",
    "• Developed a system using Node.js and Express that was responsible for processing different incoming job listings and checking whether similar job listings already existed in the database before inserting them.",
    "• Added structured telemetry and retry policies across worker queues.",
    "MetricBoard — Real-Time Analytics Suite GitHub | Live Demo",
    "React, TypeScript, Express, PostgreSQL",
    "• Implemented filterable dashboards and CSV export endpoints.",
    "EDUCATION",
    "Institute of Technology — B.Tech in Computer Science | CGPA: 8.6/10 Expected 2026",
    "CERTIFICATIONS / ACHIEVEMENTS",
    "• Certified in Cloud Systems & Backend Engineering Certificate | Certificate",
    "• Solved 120+ problems on LeetCode using C++ and Python. LeetCode",
  ];
  const linksMap = {
    "Bengaluru, India": [["priya.sharma@example.com", "mailto:priya.sharma@example.com"]],
    "Portfolio: priyasharma.dev": [
      ["priyasharma.dev", "https://www.priyasharma.dev/"],
      ["/in/priya-sharma", "https://linkedin.com/in/priya-sharma"],
      ["/priya-sharma", "https://github.com/priya-sharma"],
      ["LeetCode", "https://leetcode.com/u/priyasharma/"],
    ],
    "Backend Intern": [["Certificate", "https://certs.example.com/cloudnine"]],
    "PulseTrack": [
      ["GitHub", "https://github.com/priya-sharma/pulsetrack"],
      ["Live Demo", "https://pulsetrack.example.app/"],
    ],
    "MetricBoard": [
      ["GitHub", "https://github.com/priya-sharma/metricboard"],
      ["Live Demo", "https://metricboard.example.app/"],
    ],
    "• Certified in Cloud": [
      ["Certificate", "https://certs.example.com/cloud-1"],
      ["Certificate", "https://certs.example.com/cloud-2"],
    ],
    "• Solved 120+": [["LeetCode", "https://leetcode.com/u/priyasharma/"]],
  };

  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: "A4", margin: 36 });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    let y = 40;
    for (const line of lines) {
      doc.font("Helvetica").fontSize(9);
      const x = 36;
      const rects = [];
      let cursor = 0;
      for (const [prefix, specs] of Object.entries(linksMap)) {
        if (!line.startsWith(prefix)) continue;
        for (const [label, url] of specs) {
          const at = line.indexOf(label, cursor);
          if (at !== -1) {
            cursor = at + label.length;
            rects.push({ x: x + doc.widthOfString(line.slice(0, at)), w: doc.widthOfString(label), url });
          }
        }
      }
      doc.text(line, x, y, { lineBreak: false });
      for (const r of rects) doc.link(r.x, y - 1, r.w, 11, r.url);
      y += 14;
    }
    doc.end();
  });
}

test("universal hyperlink engine: URL normalization, classification, and no-fabrication", () => {
  assert.equal(normalizeHref("priya@example.com", "email"), "mailto:priya@example.com");
  assert.equal(normalizeHref("+91 98765 12345", "phone"), "tel:+919876512345");
  assert.equal(normalizeHref("linkedin.com/in/test-user"), "https://linkedin.com/in/test-user");
  assert.equal(normalizeHref("github.com/test-user/repo"), "https://github.com/test-user/repo");
  assert.equal(normalizeHref("gitlab.com/test-user/repo"), "https://gitlab.com/test-user/repo");
  assert.equal(normalizeHref("leetcode.com/u/test-user/"), "https://leetcode.com/u/test-user/");
  assert.equal(normalizeHref("hackerrank.com/test-user"), "https://hackerrank.com/test-user");
  assert.equal(normalizeHref("codeforces.com/profile/test-user"), "https://codeforces.com/profile/test-user");
  assert.equal(normalizeHref("Portfolio"), null);
  assert.equal(normalizeHref("GitHub"), null);
  assert.equal(normalizeHref("javascript:alert(1)"), null);
  assert.equal(normalizeHref("data:text/html,hi"), null);

  assert.equal(classifyLinkType("https://linkedin.com/in/x", "LinkedIn"), "linkedin");
  assert.equal(classifyLinkType("https://github.com/u/repo", "GitHub"), "github");
  assert.equal(classifyLinkType("https://gitlab.com/u/repo", "GitLab"), "gitlab");
  assert.equal(classifyLinkType("https://leetcode.com/u/x", "LeetCode"), "leetcode");
  assert.equal(classifyLinkType("https://hackerrank.com/x", "HackerRank"), "hackerrank");
  assert.equal(classifyLinkType("https://codeforces.com/profile/x", "Codeforces"), "codeforces");
  assert.equal(classifyLinkType("https://priya.dev", "Portfolio: priya.dev"), "portfolio");
  assert.equal(classifyLinkType("https://certs.example.com/1", "Certificate"), "certificate");
  assert.equal(classifyLinkType("https://demo.example.app", "Live Demo"), "demo");

  const spans = resolveTextLinkSpans("Check gitlab.com/u/app and https://demo.example.app for details.", []);
  assert.equal(spans.length, 2);
  assert.equal(spans[0].href, "https://gitlab.com/u/app");
  assert.equal(spans[1].href, "https://demo.example.app");

  // Phone link setting is configurable
  assert.equal(resolveContactLinks({ type: "phone", text: "+91 98765 12345" }, { phoneEnabled: true }).href, "tel:+919876512345");
  assert.equal(resolveContactLinks({ type: "phone", text: "+91 98765 12345" }, { phoneEnabled: false }).href, null);
});

test("prefixed contact handles (Portfolio, LinkedIn, GitHub, LeetCode) and multi-project/cert links preserve exact mapping across PDF, DOCX, and HTML", async () => {
  const uploadedPdf = await buildPrefixedContactResumePdf();
  const ext = await extractResumeText(uploadedPdf, { fileName: "priya.pdf" });
  const parsed = parseResume(ext.text);
  const report = bindLinks(parsed.profile, ext.links);
  assert.deepEqual(report.unbound, []);
  assert.deepEqual(report.ambiguous, []);
  assert.deepEqual(report.unlinkedLabels, []);
  assert.equal(report.bound, 13);

  // Tailor (with project reorder so MetricBoard moves or stays distinct)
  const jd = "Full-Stack React Engineer\nAcme\nRequirements\n- React, TypeScript, Express, PostgreSQL\n" + LONG_TAIL;
  const jdr = analyzeJobDescription({ title: "Full-Stack React Engineer", company: "Acme", description: jd });
  const match = matchRequirements(jdr.requirements, parsed.facts);
  const t = await buildTailoring({ profile: parsed.profile, facts: parsed.facts, match, resumeText: ext.text, provider: new AIProvider() });
  const { profile: tailored } = resolveProfile(parsed.profile, t.changes, { include: ["pending"] });

  // Export PDF, DOCX, HTML
  const [pdfOut, docxOut, htmlOut] = await Promise.all([
    exportProfile(tailored, "pdf"),
    exportProfile(tailored, "docx"),
    exportProfile(tailored, "html"),
  ]);

  // 1. Inspect PDF
  const pdfInfo = await inspectPdfFull(pdfOut.buffer);
  assert.equal(pdfInfo.numPages, 1);
  const expectedPairs = [
    ["+91 98765 12345", "tel:+919876512345"],
    ["priya.sharma@example.com", "mailto:priya.sharma@example.com"],
    ["priyasharma.dev", "https://www.priyasharma.dev/"],
    ["/in/priya-sharma", "https://linkedin.com/in/priya-sharma"],
    ["/priya-sharma", "https://github.com/priya-sharma"],
    ["LeetCode", "https://leetcode.com/u/priyasharma/"],
    ["Certificate", "https://certs.example.com/cloudnine"],
    ["GitHub", "https://github.com/priya-sharma/pulsetrack"],
    ["Live Demo", "https://pulsetrack.example.app/"],
    ["GitHub", "https://github.com/priya-sharma/metricboard"],
    ["Live Demo", "https://metricboard.example.app/"],
    ["Certificate", "https://certs.example.com/cloud-1"],
    ["Certificate", "https://certs.example.com/cloud-2"],
    ["LeetCode", "https://leetcode.com/u/priyasharma/"],
  ];
  assert.equal(pdfInfo.allLinks.length, expectedPairs.length, "PDF preserves all 14 links (13 uploaded + 1 tel:)");
  for (const [label, url] of expectedPairs) {
    assert.ok(pdfInfo.allLinks.some((l) => l.label === label && l.url === url), `PDF missing ${label} -> ${url}`);
  }
  assert.ok(pdfInfo.pages[0].colors.has(RESUME_FORMAT_CONFIG.linkColorHex.toLowerCase()), "PDF uses muted #365F78 link color");
  assert.ok(!pdfInfo.pages[0].colors.has("0b5cad"), "PDF does not use bright #0B5CAD");
  assert.ok(!pdfInfo.pages[0].colors.has("0563c1"), "PDF does not use bright #0563C1");

  // 2. Inspect DOCX
  const docxInfo = inspectDocxStructure(docxOut.buffer);
  assert.match(docxInfo.pgSz, /w:w="11906"\s+w:h="16838"/, "DOCX uses A4 page size");
  assert.equal(docxInfo.hyperlinks.length, expectedPairs.length, "DOCX preserves all 13 hyperlinks");
  for (const [label, url] of expectedPairs) {
    const matchLink = docxInfo.hyperlinks.find((h) => h.text === label && h.url === url);
    assert.ok(matchLink, `DOCX missing hyperlink ${label} -> ${url}`);
    assert.equal(matchLink.mode, "External");
    assert.equal(matchLink.color, RESUME_FORMAT_CONFIG.linkColorHex, `DOCX hyperlink "${label}" uses muted #365F78`);
    assert.equal(matchLink.boldExplicitFalse, true, `DOCX hyperlink "${label}" is normal weight (not bold)`);
    assert.equal(matchLink.font, "Arial", `DOCX hyperlink "${label}" uses Arial`);
  }
  // Ensure headings have keepNext and bottom border, and body bullets use numbering
  const headingPara = docxInfo.paragraphs.find((p) => p.includes("PROFESSIONAL SUMMARY"));
  assert.ok(headingPara && /<w:keepNext\/>/.test(headingPara) && /<w:pBdr>/.test(headingPara), "DOCX headings keepNext + bottom border");
  assert.ok(docxInfo.paragraphs.some((p) => /<w:numPr>/.test(p)), "DOCX uses real bullet numbering");
  assert.ok(docxInfo.paragraphs.some((p) => /<w:jc w:val="both"\/>/.test(p)), "DOCX justifies long narrative/bullet text");

  // 3. Round-trip DOCX back through upload extraction (must preserve all 13 links!)
  const reExtracted = await extractResumeText(docxOut.buffer, { fileName: "tailored.docx" });
  assert.equal(reExtracted.format, "docx");
  assert.equal(reExtracted.links.length, expectedPairs.length, "DOCX upload extraction recovers all hyperlinks");
  const reParsed = parseResume(reExtracted.text);
  const reReport = bindLinks(reParsed.profile, reExtracted.links);
  assert.deepEqual(reReport.unbound, []);
  assert.deepEqual(reReport.ambiguous, []);

  // 4. Inspect HTML
  const html = htmlOut.buffer.toString("utf8");
  for (const [, url] of expectedPairs) {
    assert.ok(html.includes(`href="${url}"`), `HTML missing link ${url}`);
  }
  assert.ok(html.includes(`color:${RESUME_FORMAT_CONFIG.linkColor}`), "HTML uses muted #365F78 link color");

  // 5. Phone links configurable off
  const noPhoneDocx = inspectDocxStructure((await exportProfile(tailored, "docx", { phoneLinks: false })).buffer);
  assert.ok(!noPhoneDocx.hyperlinks.some((h) => h.url.startsWith("tel:")), "phone link omitted when phoneLinks:false");
  const noPhonePdf = await inspectPdfFull((await exportProfile(tailored, "pdf", { phoneLinks: false })).buffer);
  assert.ok(!noPhonePdf.allLinks.some((l) => l.url.startsWith("tel:")), "PDF phone link omitted when phoneLinks:false");
});

test("two-page pagination in PDF and DOCX preserves headings with content and keeps all links valid across pages", async () => {
  const mkBullets = (n, prefix) => Array.from({ length: n }, (_, i) =>
    `• ${prefix} item ${i + 1}: implemented structured backend ingestion services with PostgreSQL, Redis, and automated test suites for multi-tenant reliability.`,
  ).join("\n");

  const twoPageResume = `Ananya Deshmukh
ananya@example.com | linkedin.com/in/ananya-d | github.com/ananya-d

PROFESSIONAL SUMMARY
Backend software engineer building distributed services, REST APIs, event pipelines, and analytics dashboards.

TECHNICAL SKILLS
Languages: Python, TypeScript, JavaScript, SQL, Go
Backend: Node.js, Express, FastAPI, PostgreSQL, Redis, Docker, BullMQ

EXPERIENCE
Software Engineer — Alpha Cloud Systems | Jan 2024 - Present
${mkBullets(16, "Alpha")}

Backend Intern — Beta Data Labs | May 2023 - Dec 2023
${mkBullets(14, "Beta")}

PROJECTS
Workflow Engine — Distributed Queue Platform | Python, FastAPI, Redis
${mkBullets(12, "Workflow")}

Analytics Hub — Telemetry & Reporting Portal | TypeScript, Node.js, PostgreSQL
${mkBullets(12, "Analytics")}

EDUCATION
B.Tech in Computer Science, National Institute of Technology | 2020 - 2024

CERTIFICATIONS
• Cloud Architecture Certificate
`;

  const parsed = parseResume(twoPageResume);
  const [pdfOut, docxOut] = await Promise.all([
    exportProfile(parsed.profile, "pdf"),
    exportProfile(parsed.profile, "docx"),
  ]);

  const pdfInfo = await inspectPdfFull(pdfOut.buffer);
  assert.equal(pdfInfo.numPages, 2, "genuinely lengthy resume renders cleanly on 2 pages");
  // Page 1 and page 2 both have links (header links on p1; or all links preserved)
  assert.ok(pdfInfo.allLinks.some((l) => l.url === "mailto:ananya@example.com"));
  assert.ok(pdfInfo.allLinks.some((l) => l.url === "https://linkedin.com/in/ananya-d"));
  assert.ok(pdfInfo.allLinks.some((l) => l.url === "https://github.com/ananya-d"));
  // Verify no heading sits orphaned at bottom of page 1 without content below it
  const p1Items = pdfInfo.pages[0].items;
  const minYOnP1 = Math.min(...p1Items.map((i) => i.y));
  const bottomItemsP1 = p1Items.filter((i) => Math.abs(i.y - minYOnP1) <= 2).map((i) => i.str).join(" ");
  for (const h of ["PROFESSIONAL SUMMARY", "TECHNICAL SKILLS", "EXPERIENCE", "PROJECTS", "EDUCATION", "CERTIFICATIONS"]) {
    assert.notEqual(bottomItemsP1.trim(), h, `heading "${h}" must not be orphaned at the bottom of page 1`);
  }

  // DOCX keeps headings with content via keepNext and preserves all content + links
  const docxInfo = inspectDocxStructure(docxOut.buffer);
  assert.ok(docxInfo.hyperlinks.some((h) => h.url === "mailto:ananya@example.com"));
  assert.ok(docxInfo.docXml.includes("Cloud Architecture Certificate"));
  const presetInfo = await selectLayoutPreset(parsed.profile, { maxPages: 2 });
  assert.equal(presetInfo.pageTarget, 2);
});

test("intelligent content condensation shortens verbose bullets without fabricating facts and produces full traceability", async () => {
  const verboseResume = `Rohan Kulkarni
rohan@example.com | github.com/rohan-k

TECHNICAL SKILLS
Languages: JavaScript, TypeScript, SQL
Backend: Node.js, Express, PostgreSQL

PROJECTS
Job Ingestion Pipeline | Node.js, Express, PostgreSQL
• Developed a system using Node.js and Express that was responsible for processing different incoming job listings and checking whether similar job listings already existed in the database before inserting them.
• Built REST API endpoints.

EDUCATION
B.Tech Computer Science, State University | 2022 - 2026
`;
  const { profile, facts } = parseResume(verboseResume);
  const jd = "Backend Engineer\nAcme\nRequirements\n- Node.js, Express, PostgreSQL\n" + LONG_TAIL;
  const jdr = analyzeJobDescription({ title: "Backend Engineer", company: "Acme", description: jd });
  const match = matchRequirements(jdr.requirements, facts);

  // 1. Deterministic condensation (no LLM)
  const det = await buildTailoring({ profile, facts, match, resumeText: verboseResume, provider: new AIProvider() });
  const condensedChange = det.changes.find((c) => c.unitId === "prj1.b1" && c.op === "rewrite");
  assert.ok(condensedChange, "verbose bullet is deterministically condensed");
  assert.ok(condensedChange.proposedText.length < condensedChange.originalText.length);
  assert.match(condensedChange.proposedText, /Node\.js/);
  assert.match(condensedChange.proposedText, /Express/);
  assert.ok(det.traceability.condensedCount >= 1);
  assert.equal(det.traceability.preservedUnits, det.traceability.totalSourceUnits);
  assert.deepEqual(det.traceability.droppedSections, []);

  const resolved = resolveProfile(profile, det.changes, { include: ["pending"] });
  const verdict = verifyResult({ source: profile, result: resolved.profile, applied: resolved.applied, resumeText: verboseResume, forbiddenTerms: det.forbiddenTerms });
  assert.equal(verdict.ok, true, "condensed output passes strict structural + evidence verification");

  // 2. LLM condensation (with FakeLlm)
  const spy = new FakeLlm(({ units }) => ({
    rewrites: units
      .filter((u) => u.id === "prj1.b1")
      .map((u) => ({
        unitId: u.id,
        proposed: "Built a Node.js and Express system for processing incoming job listings and checking whether similar job listings existed in the database before inserting them.",
      })),
  }));
  const aiOut = await buildTailoring({ profile, facts, match, resumeText: verboseResume, provider: spy });
  assert.ok(aiOut.changes.some((c) => c.unitId === "prj1.b1" && c.source === "ai"));
  assert.ok(aiOut.traceability.units.find((u) => u.unitId === "prj1.b1").status === "condensed");
});

test("missing optional sections and empty fields export cleanly to PDF, DOCX, and HTML", async () => {
  const minimal = `Minimal Candidate
minimal@example.com

SKILLS
Languages: Python

PROJECTS
Tiny Tool
• Built a Python CLI tool for CSV cleanup.
`;
  const { profile } = parseResume(minimal);
  for (const fmt of ["pdf", "docx", "html"]) {
    const out = await exportProfile(profile, fmt);
    assert.ok(out.buffer.length > 200, `${fmt} generated non-empty output`);
  }
  const pdfInfo = await inspectPdfFull((await exportProfile(profile, "pdf")).buffer);
  assert.equal(pdfInfo.numPages, 1);
  assert.equal(pdfInfo.allLinks.length, 1);
  assert.equal(pdfInfo.allLinks[0].url, "mailto:minimal@example.com");

  // Reference fixture regression sanity
  const refParsed = parseResume(fx.REFERENCE_RESUME);
  const refDocx = await exportProfile(refParsed.profile, "docx");
  const refDocxInfo = inspectDocxStructure(refDocx.buffer);
  assert.ok(refDocxInfo.hyperlinks.some((h) => h.url === "mailto:amiyakrishna04@gmail.com"));
  assert.ok(refDocxInfo.hyperlinks.some((h) => h.url === "https://linkedin.com/in/amiya-krishna"));
  assert.ok(refDocxInfo.hyperlinks.some((h) => h.url === "https://github.com/Amiya-Krishna"));
});

test("audit regressions: long URL wrapping without clipping, plain-text prefixed social links, bound link preservation, and XML-safe DOCX", async () => {
  // 1. Plain-text prefixed social handles (GitHub: github.com/..., LinkedIn: linkedin.com/in/...)
  const plainPrefixed = `Dev Patel
+91 99887 76655 | dev@example.com
Portfolio: devpatel.dev | LinkedIn: linkedin.com/in/devpatel | GitHub: github.com/devpatel

SKILLS
Python, TypeScript

EXPERIENCE
Intern — TechCorp | Jun 2025 - Aug 2025
• Built REST APIs with Python.
• Wrote unit tests.
`;
  const pPref = parseResume(plainPrefixed).profile;
  const pdfPref = await inspectPdfFull((await exportProfile(pPref, "pdf")).buffer);
  const docxPref = inspectDocxStructure((await exportProfile(pPref, "docx")).buffer);
  for (const url of ["tel:+919988776655", "mailto:dev@example.com", "https://devpatel.dev", "https://linkedin.com/in/devpatel", "https://github.com/devpatel"]) {
    assert.ok(pdfPref.allLinks.some((l) => l.url.replace(/\/$/, "") === url), `PDF missing prefixed plain URL ${url}`);
    assert.ok(docxPref.hyperlinks.some((h) => h.url.replace(/\/$/, "") === url), `DOCX missing prefixed plain URL ${url}`);
  }

  // 2. Long unbroken URL with query params & fragment wraps inside A4 margins without clipping
  const longUrl = "https://github.com/sid-verma/ultra-long-repository-name-with-many-segments-for-wrapping-test?tab=readme-ov-file#architecture";
  const longUrlResume = `Siddharth Verma
siddharth@example.com

PROJECTS
QueryTool — https://docs.example.com/search?q=node&sort=desc#sec-2.
• Repo: ${longUrl}

EDUCATION
B.Tech CS | 2022 - 2026
`;
  const luProf = parseResume(longUrlResume).profile;
  const luPdfBuf = (await exportProfile(luProf, "pdf")).buffer;
  const luPdf = await inspectPdfFull(luPdfBuf);
  const { PDFParse } = require("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(luPdfBuf) });
  const luText = (await parser.getText()).text;
  await parser.destroy();
  assert.ok(luText.includes("#architecture"), "long URL fragment is not clipped at right margin");
  assert.ok(luPdf.pages[0].items.every((it) => it.x + it.w <= 595.28 - 27), "wrapped URL stays within right page margin");
  assert.ok(luPdf.allLinks.some((l) => l.url === longUrl), "long URL retains exact destination");
  assert.ok(luPdf.allLinks.some((l) => l.url === "https://docs.example.com/search?q=node&sort=desc#sec-2"), "trailing period stripped cleanly");

  // 3. Bound inline hyperlink label on a bullet cannot be silently dropped by an LLM rewrite
  const linkedBulletResume = `Mira Sen
mira@example.com

SKILLS
Node.js, PostgreSQL

PROJECTS
API Service | Node.js, PostgreSQL
• Built backend APIs using Node.js and PostgreSQL with Live Demo.
`;
  const lbParsed = parseResume(linkedBulletResume);
  lbParsed.profile.projects[0].bullets[0].links = [{ label: "Live Demo", occurrence: 0, href: "https://demo.example.app/" }];
  const jd = "Backend Engineer\nAcme\nRequirements\n- Node.js, PostgreSQL\n" + LONG_TAIL;
  const jdr = analyzeJobDescription({ title: "Backend Engineer", company: "Acme", description: jd });
  const match = matchRequirements(jdr.requirements, lbParsed.facts);
  const droppingLlm = new FakeLlm(({ units }) => ({
    rewrites: units.map((u) => ({ unitId: u.id, proposed: "Built backend APIs using Node.js and PostgreSQL." })),
  }));
  const tailOut = await buildTailoring({ profile: lbParsed.profile, facts: lbParsed.facts, match, resumeText: linkedBulletResume, provider: droppingLlm });
  assert.equal(tailOut.changes.filter((c) => c.source === "ai").length, 0, "rewrite dropping bound link label is rejected");
  assert.ok(tailOut.unsupportedClaims.some((u) => u.violations.some((v) => v.code === "dropped_link_label")));

  // 4. Direct exportProfile(..., "docx") strips XML 1.0 illegal control characters & handles missing sectionTitles
  const rawProfile = {
    personalInfo: { name: "Control\u0001 Char\u0007 User", contactItems: [{ type: "email", text: "ctrl@example.com" }], otherLines: [] },
    experience: [{ id: "exp1", headerLines: [{ id: "exp1.h1", text: "Engineer — Co\u0002 | 2025" }], tech: null, bullets: [{ id: "exp1.b1", text: "Built\u0003 API." }] }],
    projects: [],
    skills: [],
    education: [],
    certifications: [],
    achievements: [],
    extraSections: [{ id: "ext1", title: "EMPTY", lines: [{ id: "ext1.l1", text: "   " }] }],
    sectionOrder: ["experience", "ext1"],
  };
  const safeDocx = inspectDocxStructure((await exportProfile(rawProfile, "docx")).buffer);
  assert.equal(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(safeDocx.docXml), false, "no illegal XML control chars in DOCX");
  assert.equal(safeDocx.docXml.includes("EMPTY"), false, "empty extra section heading omitted");

  // 5. DOCX entryHeader scales to readable smaller size for Word Arial width & preserves ATS spaces in dates
  const refParsed2 = parseResume(fx.REFERENCE_RESUME);
  const refDocx2 = inspectDocxStructure((await exportProfile(refParsed2.profile, "docx")).buffer);
  assert.ok(refDocx2.docXml.includes("Expected 2028"), "date keeps standard ASCII space for ATS literal text extraction");
  assert.ok(!refDocx2.docXml.includes('<w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr><w:t xml:space="preserve">Institute of Engineering'),
    "long education header steps down below 9.5pt to fit flush-right Expected 2028 on 1 line in Word Arial");
});

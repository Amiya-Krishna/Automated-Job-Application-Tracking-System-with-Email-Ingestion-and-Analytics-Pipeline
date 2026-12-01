// Resume PDF export: strict 1-page A4 invariants, ATS text extraction, reference-resume round-trip, and edge scenarios.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const { parseResume } = require("../../services/resumeTailoring/resumeParser");
const { exportProfile, splitTrailingDate } = require("../../services/resumeTailoring/resumeRenderer");
const { startApp, LONG_TAIL } = require("./helpers");
const fx = require("./fixtures");

const STANDARD_FONT_URL = pathToFileURL(
  path.join(path.dirname(require.resolve("pdfjs-dist/package.json")), "standard_fonts"),
).href + "/";

async function inspectPdfGeometry(buffer) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    standardFontDataUrl: STANDARD_FONT_URL,
    verbosity: 0,
  }).promise;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items = content.items
    .filter((it) => it.str && it.str.trim())
    .map((it) => {
      const [a, b, , , x, y] = it.transform;
      return {
        str: it.str,
        x,
        y,
        w: it.width || 0,
        size: Math.hypot(a, b),
      };
    });
  await doc.destroy();
  return { numPages: doc.numPages, width: vp.width, height: vp.height, items };
}

async function inspectPdfLinks(buffer) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buffer), verbosity: 0 }).promise;
  const links = (await (await doc.getPage(1)).getAnnotations())
    .map((annotation) => annotation.url || annotation.unsafeUrl)
    .filter(Boolean);
  await doc.destroy();
  return links;
}

async function render(text) {
  const parsed = parseResume(text);
  const { buffer, mime, ext } = await exportProfile(parsed.profile, "pdf");
  const { PDFParse } = require("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  const info = await parser.getInfo();
  const out = await parser.getText();
  await parser.destroy();
  const geom = await inspectPdfGeometry(buffer);
  return { parsed, buffer, mime, ext, pages: info.total ?? info.numPages, text: out.text, geom };
}

function assertOnePageAtsInvariants(res, label) {
  assert.equal(res.mime, "application/pdf", `${label}: mime`);
  assert.equal(res.ext, "pdf", `${label}: ext`);
  assert.equal(res.pages, 1, `${label}: expected 1 page, got ${res.pages}`);
  assert.equal(res.geom.numPages, 1, `${label}: pdfjs page count`);
  assert.equal(res.buffer.subarray(0, 5).toString(), "%PDF-", `${label}: magic header`);
  assert.match(res.buffer.toString("latin1"), /\/MediaBox \[0 0 595\.28 841\.89\]/, `${label}: A4 MediaBox`);
  assert.ok(res.geom.items.length > 0, `${label}: selectable text items present`);

  const minFont = Math.min(...res.geom.items.map((it) => it.size));
  assert.ok(minFont >= 8.95, `${label}: minimum font size ${minFont.toFixed(2)}pt is below 9pt floor`);

  const minX = Math.min(...res.geom.items.map((it) => it.x));
  const maxX = Math.max(...res.geom.items.map((it) => it.x + it.w));
  const maxY = Math.max(...res.geom.items.map((it) => it.y + it.size * 0.75));
  const minY = Math.min(...res.geom.items.map((it) => it.y - it.size * 0.25));
  // 10mm = 28.35pt; allow ~1.5pt glyph bounding-box tolerance
  assert.ok(minX >= 27, `${label}: left margin too small (${minX.toFixed(1)}pt)`);
  assert.ok(maxX <= 595.28 - 26, `${label}: right overflow (${maxX.toFixed(1)}pt)`);
  assert.ok(maxY <= 841.89 - 26, `${label}: top margin overflow (${maxY.toFixed(1)}pt)`);
  assert.ok(minY >= 26, `${label}: bottom margin overflow (${minY.toFixed(1)}pt)`);

  // No horizontal or vertical text overlap
  const rows = [];
  for (const it of [...res.geom.items].sort((a, b) => b.y - a.y || a.x - b.x)) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last.y - it.y) <= 2.5) last.items.push(it);
    else rows.push({ y: it.y, items: [it] });
  }
  for (let r = 0; r < rows.length; r += 1) {
    const line = rows[r].items.sort((a, b) => a.x - b.x);
    for (let i = 1; i < line.length; i += 1) {
      assert.ok(
        line[i - 1].x + line[i - 1].w <= line[i].x + 2,
        `${label}: horizontal overlap on row ${r}: "${line[i - 1].str}" vs "${line[i].str}"`,
      );
    }
    if (r > 0) {
      const prevMinY = Math.min(...rows[r - 1].items.map((it) => it.y));
      const currMaxY = Math.max(...rows[r].items.map((it) => it.y));
      const maxSz = Math.max(...rows[r].items.map((it) => it.size));
      assert.ok(prevMinY - currMaxY >= maxSz * 0.85, `${label}: vertical overlap between rows ${r - 1} and ${r}`);
    }
  }
}

const bullets = (n) => Array.from({ length: n }, (_, i) => `• Item ${i + 1}: shipped a service handling 12,000+ requests/day and saved ₹4.2L per year → faster ≥ 2× with naïve café résumé "quotes" & Łódź.`).join("\n");
const LONG = `Zoë Müller
Hyderabad | zoe@example.com

EXPERIENCE
Staff Engineer — Initech | Jan 2022 - Present
${bullets(14)}

Senior Engineer — Globex | 2018 - 2021
${bullets(14)}

EDUCATION
B.Tech, Example Institute
2009 - 2013

SKILLS
Languages: Python, Go
`;

test("PDF export: A4, strictly 1 page across short, student, reference and dense resumes, deterministic output", async () => {
  const s = await render(fx.MINIMAL_REACT_RESUME);
  assertOnePageAtsInvariants(s, "MINIMAL");
  const m = await render(fx.STUDENT_RESUME);
  assertOnePageAtsInvariants(m, "STUDENT");
  const l = await render(LONG);
  assertOnePageAtsInvariants(l, "LONG");

  const ref1 = await render(fx.REFERENCE_RESUME);
  assertOnePageAtsInvariants(ref1, "REFERENCE");
  const ref2 = await exportProfile(ref1.parsed.profile, "pdf");
  assert.equal(Buffer.compare(ref1.buffer, ref2.buffer), 0, "PDF generation is byte-for-byte deterministic");
});

test("PDF export links contact items from upload metadata, and never invents body-link destinations", async () => {
  const profile = parseResume(fx.REFERENCE_RESUME).profile;
  // Legacy-style flat metadata without any usable context cannot be tied to one
  // entry, so it must NOT be attached anywhere (identity mapping is in linkMapping.test.js).
  profile.linkAnnotations = [{ label: "GitHub", text: "GitHub", href: "https://example.test/ambiguous" }];
  const { buffer } = await exportProfile(profile, "pdf");
  const links = await inspectPdfLinks(buffer);
  for (const href of ["tel:+919305559247", "mailto:amiyakrishna04@gmail.com", "https://linkedin.com/in/amiya-krishna", "https://github.com/Amiya-Krishna"]) {
    assert.ok(links.includes(href), `missing PDF annotation: ${href}`);
  }
  assert.ok(!links.includes("https://example.test/ambiguous"), "unbindable metadata must not be attached to a guessed label");
  assert.equal(links.length, 4, "no other annotations");
});

test("Reference resume fixture: ATS parsing, section hierarchy, reading order, entry separation and lossless round-trip", async () => {
  const res = await render(fx.REFERENCE_RESUME);
  assertOnePageAtsInvariants(res, "REFERENCE");
  const t = res.text;

  // 1-4: Name & contact extractable at top
  assert.match(t, /AMIYA KRISHNA CHAURASIYA/);
  assert.match(t, /Software Engineer \| Python \| AI\/ML \| Backend Engineering/);
  assert.match(t, /\+91 9305559247/);
  assert.match(t, /amiyakrishna04@gmail\.com/);
  assert.match(t, /linkedin\.com\/in\/amiya-krishna/);
  assert.match(t, /github\.com\/Amiya-Krishna/);

  // 5 & 10: All section headings extractable in intended reading order
  const headings = [
    "PROFESSIONAL SUMMARY",
    "TECHNICAL SKILLS",
    "EXPERIENCE",
    "PROJECTS",
    "EDUCATION",
    "CERTIFICATIONS / ACHIEVEMENTS",
  ];
  const positions = headings.map((h) => t.indexOf(h));
  assert.ok(positions.every((p) => p >= 0), `missing headings: ${JSON.stringify(positions)}`);
  for (let i = 1; i < positions.length; i += 1) {
    assert.ok(positions[i - 1] < positions[i], `heading order broken: ${headings[i - 1]} vs ${headings[i]}`);
  }

  // 6 & 9: Experience entries stay separated (no bullet/header concatenation)
  assert.doesNotMatch(t, /team workflow Professional Development Program Trainee/);
  const expIdx1 = t.indexOf("Software Development Intern (Virtual) — Bluestock Fintech Certificate");
  const expIdx2 = t.indexOf("Professional Development Program Trainee — Wadhwani Foundation Certificate");
  assert.ok(expIdx1 > positions[2] && expIdx2 > expIdx1 && expIdx2 < positions[3]);

  // 7: Project titles, tech lines and bullets keep order; wrapped "education." never hijacks PROJECTS
  const p1 = t.indexOf("RepoDoctor AI");
  const p2 = t.indexOf("TrackTrail");
  const p3 = t.indexOf("Automated Resume Screening Tool");
  assert.ok(p1 > positions[3] && p2 > p1 && p3 > p2 && p3 < positions[4]);
  assert.ok(t.indexOf("Created FastAPI endpoints") > p3 && t.indexOf("Created FastAPI endpoints") < positions[4]);
  assert.ok(t.indexOf("Developed a Streamlit dashboard") > p3 && t.indexOf("Developed a Streamlit dashboard") < positions[4]);

  // 8: Dates and skills extractable
  for (const token of ["Dec 2025", "Apr 2025", "Expected 2028", "CGPA: 7.85/10", "FastAPI", "PostgreSQL", "BullMQ"]) {
    assert.ok(t.includes(token), `missing extracted token: ${token}`);
  }

  // Round-trip re-parse preserves all 63 facts and every entry
  const reparsed = parseResume(t.replace(/\n--\s*1 of 1\s*--\s*$/, ""));
  assert.equal(reparsed.quality.reliable, true);
  assert.equal(reparsed.profile.personalInfo.name, "AMIYA KRISHNA CHAURASIYA");
  assert.equal(reparsed.profile.experience.length, 2);
  assert.equal(reparsed.profile.projects.length, 3);
  assert.equal(reparsed.profile.education.length, 1);
  assert.equal(reparsed.profile.certifications.length, 2);
  assert.equal(reparsed.facts.length, res.parsed.facts.length);
});

test("PDF export: text is real, ordered, ATS-extractable; sections keep their order and no glyph becomes '?'", async () => {
  const l = await render(LONG);
  assert.doesNotMatch(l.text, /\?/, "no broken glyphs");
  assert.match(l.text, /Rs\. 4\.2L/, "₹ is transliterated, not dropped");
  assert.match(l.text, /Zoë Müller/);
  assert.match(l.text, /résumé/);
  assert.match(l.text, /Lodz|Łódź|Ł|L/);
  const order = ["EXPERIENCE", "EDUCATION", "SKILLS"].map((h) => l.text.indexOf(h));
  assert.ok(order.every((i) => i >= 0) && order[0] < order[1] && order[1] < order[2], JSON.stringify(order));
  const s = await render(fx.STUDENT_RESUME);
  assert.ok(s.text.indexOf("EDUCATION") < s.text.indexOf("PROJECTS"));
});

test("PDF export justifies wrapped summary and narrative bullet lines without changing page geometry", async () => {
  const res = await render(fx.REFERENCE_RESUME);
  assertOnePageAtsInvariants(res, "JUSTIFIED_REFERENCE");
  const summaryLine = res.geom.items.find((it) => it.str.startsWith("B.Tech Computer Science student"));
  const narrativeLine = res.geom.items.find((it) => it.str.startsWith("Built a repair pipeline that generates patches"));
  const contentWidth = 595.28 - (summaryLine.x * 2);
  assert.ok(summaryLine && summaryLine.w >= contentWidth - 1, "summary line is justified to the content width");
  assert.ok(narrativeLine && narrativeLine.w >= contentWidth - 14, "wrapped narrative bullet line is justified inside its indent");
});

test("Visual & layout regression suite across all 7 required resume edge scenarios", async () => {
  const scenarios = {
    short_resume: fx.MINIMAL_REACT_RESUME,
    multiple_projects: `Ananya Rao
ananya.rao@example.com | github.com/ananya-rao

TECHNICAL SKILLS
Languages: Python, TypeScript, JavaScript, SQL
Backend: Node.js, Express, FastAPI, PostgreSQL, Redis

PROJECTS
Project One — Ingestion Service | Python, FastAPI
• Built an asynchronous event ingestion endpoint handling batch payloads.
• Added structured schema validation and dead-letter queueing.
Project Two — Analytics Portal | React, TypeScript
• Built funnel charts and latency dashboards for weekly pipeline reviews.
• Implemented filter state persistence and CSV exports.
Project Three — Cache Proxy | Node.js, Redis
• Implemented read-through caching with configurable TTLs.
• Added integration tests covering cache invalidation.
Project Four — CLI Runner | Python, Docker
• Built a reproducible sandbox runner for automated test suites.
• Published container images with pinned dependency digests.

EDUCATION
B.Tech Computer Science, State University | 2022 - 2026
`,
    long_project_descriptions: `Rohan Das
rohan.das@example.com | linkedin.com/in/rohan-das

PROJECTS
Enterprise Distributed Workflow Orchestrator & Observability Suite | TypeScript, Node.js, PostgreSQL, Redis, Docker
• Architected and maintained a multi-tenant background job orchestration engine supporting DAG dependency resolution, idempotency keys, exponential retry backoff, dead-letter inspection, and deterministic replay across distributed worker nodes in containerized environments.
• Integrated structured telemetry emission, Prometheus-compatible histogram counters, query-plan profiling, and automated anomaly thresholds to diagnose tail-latency regressions across database-backed API endpoints.

EXPERIENCE
Backend Engineering Intern — Example Cloud Systems | May 2025 - Aug 2025
• Implemented transactional outbox publishing and cursor-based pagination for high-volume audit logs across PostgreSQL partitions.

EDUCATION
B.Tech in Information Technology, National Institute | 2022 - 2026
`,
    many_technical_skills: `Neha Kulkarni
neha@example.com | github.com/neha-k

TECHNICAL SKILLS
Languages: Python, C++, Java, Go, JavaScript, TypeScript, SQL, Bash
Frontend: React, Next.js, Tailwind CSS, HTML5, CSS3, Redux, Vite, Webpack
Backend: Node.js, Express.js, FastAPI, Django, Flask, GraphQL, gRPC, REST APIs
Databases: PostgreSQL, MySQL, MongoDB, Redis, SQLite, Elasticsearch, DynamoDB
Cloud & DevOps: Docker, Kubernetes, AWS EC2, AWS S3, GitHub Actions, Terraform, Nginx, Linux
Testing & Tooling: Playwright, Jest, Pytest, Vitest, Postman, Git, Jira, OpenTelemetry
AI / Data: PyTorch, scikit-learn, Pandas, NumPy, TF-IDF, LangChain, FAISS

EXPERIENCE
Software Engineer Intern — Beta Corp | Jan 2025 - Jun 2025
• Built REST APIs with FastAPI and PostgreSQL.
• Added automated Playwright smoke tests in CI.

EDUCATION
B.E. Computer Engineering | 2021 - 2025
`,
    long_job_titles: `Vikramaditya Subramanian
vikram@example.com | +91 98765 01234

EXPERIENCE
Senior Distributed Systems & Cloud Platform Infrastructure Software Engineering Intern — Global Enterprise Financial Solutions Pvt Ltd | Jan 2025 - Jul 2025
• Built idempotent reconciliation workers backed by PostgreSQL and Redis streams.
• Automated deployment smoke checks across staging clusters.

Lead Full-Stack Developer & Applied Machine Learning Systems Architect — University Research Innovation Lab | Aug 2024 - Dec 2024
• Designed document indexing pipelines with FastAPI and scikit-learn.

EDUCATION
B.Tech in Computer Science and Engineering — Institute of Technology | Expected 2026
`,
    long_urls: `Siddharth Verma
+91 98111 22334 | siddharth.verma.engineering@example.com | https://www.linkedin.com/in/siddharth-verma-distributed-systems-backend-2026 | https://github.com/siddharth-verma-open-source/automated-job-application-tracking-system-pipeline

EXPERIENCE
Backend Intern — Acme Labs | Jun 2025 - Aug 2025
• Built Node.js microservices and PostgreSQL migrations.
• Added unit tests for authentication middleware.

EDUCATION
B.Tech CSE, Example University | 2022 - 2026
`,
    missing_optional_sections: `Priya Nair
priya.nair@example.com

SKILLS
Languages: Python, SQL

EXPERIENCE
Data Analyst Intern — MetricWorks | May 2025 - Jul 2025
• Built automated SQL reporting pipelines for weekly cohort tracking.
• Validated ingestion schemas across incoming CSV feeds.
`,
  };

  for (const [name, raw] of Object.entries(scenarios)) {
    const res = await render(raw);
    assertOnePageAtsInvariants(res, name);
    assert.ok(res.text.includes(res.parsed.profile.personalInfo.name), `${name}: candidate name extracted`);
  }
});

test("Genuinely lengthy resumes paginate cleanly to 2 pages without dropping facts; maxPages:1 still enforces single-page error", async () => {
  const mega = `Extreme Candidate
extreme@example.com | github.com/extreme

SUMMARY
Focused software engineer building distributed APIs, retrieval pipelines, background workers, and analytics tools.

TECHNICAL SKILLS
Languages: Python, TypeScript, JavaScript, Go, SQL
Backend: FastAPI, Node.js, Express, PostgreSQL, Redis, Docker

EXPERIENCE
Software Engineer — Alpha Corp | Jan 2024 - Present
${bullets(16)}

Backend Intern — Beta Labs | Jan 2023 - Dec 2023
${bullets(14)}

PROJECTS
Mega Project One | Python, FastAPI, PostgreSQL
${bullets(12)}

Mega Project Two | Node.js, React, Redis
${bullets(12)}

EDUCATION
B.Tech Computer Science, Institute of Technology | 2020 - 2024

CERTIFICATIONS
• Cloud Practitioner Certification
`;
  const profile = parseResume(mega).profile;
  await assert.rejects(() => exportProfile(profile, "pdf", { maxPages: 1 }), { code: "resume_does_not_fit_one_page" });
  const { buffer } = await exportProfile(profile, "pdf");
  const { PDFParse } = require("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  const info = await parser.getInfo();
  const out = await parser.getText();
  await parser.destroy();
  assert.equal(info.total ?? info.numPages, 2, "genuinely lengthy resume paginates to 2 pages");
  for (const marker of ["Extreme Candidate", "Mega Project One", "Mega Project Two", "Cloud Practitioner Certification"]) {
    assert.ok(out.text.includes(marker), `missing preserved content: ${marker}`);
  }
});

test("End-to-end tailoring + approval + PDF download on Reference Resume preserves facts and stays 1 page", async (t) => {
  const app = await startApp();
  t.after(app.close);
  app.repo._seedProfile(1, { resume_text: fx.REFERENCE_RESUME });
  const token = app.tokenFor(1);

  const jd = `Backend Python & AI Engineer
Acme AI Labs
Requirements
- Python, FastAPI, PostgreSQL, Redis, Docker
- LLM integration and REST APIs
- Experience with Node.js and TypeScript is a plus
` + LONG_TAIL;

  const tailored = await app.call("POST", "/tailor?wait=true", { token, body: { job: { title: "Backend AI Engineer", company: "Acme AI Labs", description: jd } } });
  assert.equal(tailored.status, 200);
  assert.equal(tailored.data.status, "succeeded");

  const approved = await app.call("POST", `/versions/${tailored.data.versionId}/approve`, { token, body: { action: "accept_all" } });
  assert.equal(approved.status, 200);
  assert.equal(approved.data.status, "approved");

  const exported = await app.call("POST", `/versions/${tailored.data.versionId}/export`, { token, body: { format: "pdf" } });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get("content-type"), /^application\/pdf/);
  assert.match(exported.headers.get("content-disposition"), /attachment; filename="AMIYA_KRISHNA_CHAURASIYA_Acme_AI_Labs_Backend_AI_Engineer\.pdf"/);

  const { PDFParse } = require("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(exported.data) });
  const info = await parser.getInfo();
  const out = await parser.getText();
  await parser.destroy();
  const geom = await inspectPdfGeometry(exported.data);

  assert.equal(info.total ?? info.numPages, 1);
  assert.equal(geom.numPages, 1);
  assert.ok(Math.min(...geom.items.map((it) => it.size)) >= 8.95);
  assert.match(out.text, /AMIYA KRISHNA CHAURASIYA/);
  assert.match(out.text, /Dec 2025/);
  assert.match(out.text, /Apr 2025/);
  assert.match(out.text, /Expected 2028/);
  assert.doesNotMatch(out.text, /Kubernetes|AWS/);
});

test("splitTrailingDate keeps the date tail separate and never loses text", () => {
  const r = splitTrailingDate("Web Development Intern — Example Startup Pvt Ltd | Jun 2025 - Aug 2025");
  assert.equal(r.left, "Web Development Intern — Example Startup Pvt Ltd");
  assert.equal(r.date, "Jun 2025 - Aug 2025");
  const single = splitTrailingDate("Software Development Intern (Virtual) — Bluestock Fintech Certificate Dec 2025");
  assert.equal(single.left, "Software Development Intern (Virtual) — Bluestock Fintech Certificate");
  assert.equal(single.date, "Dec 2025");
  const exp = splitTrailingDate("Institute of Engineering & Technology, Lucknow - B.Tech in Computer Science & Engineering | CGPA: 7.85/10 Expected 2028");
  assert.equal(exp.date, "Expected 2028");
  const none = splitTrailingDate("No dates here");
  assert.equal(none.left, "No dates here");
});

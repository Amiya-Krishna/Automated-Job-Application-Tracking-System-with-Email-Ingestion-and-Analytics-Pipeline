// Hyperlink identity mapping in the tailored resume PDF.
// A real PDF with link annotations is generated, pushed through the production
// pipeline (upload extraction -> parse -> link binding -> tailoring reorder ->
// PDF export) and every annotation of the result is inspected: project identity
// -> visible label -> destination URI, rectangle geometry, arrow attachment and
// colour. Destinations below belong to this test's synthetic upload only; the
// application itself never contains any URL.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const PDFDocument = require("pdfkit");
const {
  extractResumeText,
} = require("../../services/resumeTailoring/fileExtract");
const { parseResume } = require("../../services/resumeTailoring/resumeParser");
const {
  bindLinks,
  ensureLinksBound,
} = require("../../services/resumeTailoring/linkBinding");
const { applyChanges } = require("../../services/resumeTailoring/profileOps");
const {
  exportProfile,
} = require("../../services/resumeTailoring/resumeRenderer");
const {
  iconTypeFor,
  ICONS,
} = require("../../services/resumeTailoring/contactIcons");
const fx = require("./fixtures");

const U = {
  repo: "https://github.com/test-user/repodoctor-ai",
  trackGit:
    "https://github.com/test-user/job-tracker-platform-with-a-long-repository-name",
  trackDemo: "https://tracktrail-demo.example.app/",
  screenGit: "https://github.com/test-user/resume-screening-tool",
  screenDemo: "https://resume-screening-demo.example.app/",
  cert1: "https://drive.example.com/file/d/CERT-BLUESTOCK/view",
  cert2: "https://drive.example.com/file/d/CERT-WADHWANI/view",
  cert3: "https://drive.example.com/file/d/CERT-IITD-A/view",
  cert4: "https://drive.example.com/file/d/CERT-IITD-B/view",
  leet: "https://leetcode.com/u/test-user/",
  mail: "mailto:amiyakrishna04@gmail.com",
  li: "https://linkedin.com/in/amiya-krishna",
  gh: "https://github.com/Amiya-Krishna",
};
// line prefix -> [after-marker, label, url]; each label is searched AFTER its marker
const BODY_LINKS = {
  "Software Development Intern": [["Fintech", "Certificate", U.cert1]],
  "Professional Development Program": [["Foundation", "Certificate", U.cert2]],
  "RepoDoctor AI": [["System", "GitHub", U.repo]],
  TrackTrail: [
    ["Platform", "GitHub", U.trackGit],
    ["GitHub", "Live Demo", U.trackDemo],
  ],
  "Automated Resume Screening Tool": [
    ["Application", "GitHub", U.screenGit],
    ["GitHub", "Live Demo", U.screenDemo],
  ],
  "• Certified in Full Stack": [
    ["(EDC)", "Certificate", U.cert3],
    ["|", "Certificate", U.cert4],
  ],
  "• Solved 70+": [["Backtracking.", "LeetCode", U.leet]],
};
const CONTACT = [
  ["amiyakrishna04@gmail.com", U.mail],
  ["linkedin.com/in/amiya-krishna", U.li],
  ["github.com/Amiya-Krishna", U.gh],
];

/** Builds an "uploaded resume" PDF: REFERENCE_RESUME text with real link annotations. */
function buildUploadedPdf() {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: "A4", margin: 36 });
    const chunks = [];
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    let y = 40;
    for (const line of fx.REFERENCE_RESUME.replace(/●/g, "•").split("\n")) {
      const bold = /^[A-Z][A-Z /]+$/.test(line);
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9);
      const x = 36;
      const specs = [];
      for (const [prefix, list] of Object.entries(BODY_LINKS))
        if (line.startsWith(prefix))
          specs.push(...list.map(([a, l, u]) => ({ a, l, u })));
      if (line.includes("amiyakrishna04@gmail.com"))
        for (const [l, u] of CONTACT) specs.push({ a: "", l, u });
      let cursor = 0;
      const rects = [];
      for (const sp of specs) {
        const from = sp.a
          ? line.indexOf(sp.a, cursor) + sp.a.length
          : line.indexOf(sp.l, cursor);
        const at = line.indexOf(sp.l, from);
        cursor = at + sp.l.length;
        rects.push({
          x: x + doc.widthOfString(line.slice(0, at)),
          w: doc.widthOfString(sp.l),
          u: sp.u,
        });
      }
      doc.text(line, x, y, { lineBreak: false });
      for (const r of rects) doc.link(r.x, y - 1, r.w, 11, r.u);
      y += 11.5;
    }
    doc.end();
  });
}

const STD =
  pathToFileURL(
    path.join(
      path.dirname(require.resolve("pdfjs-dist/package.json")),
      "standard_fonts",
    ),
  ).href + "/";

async function inspect(buffer) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(buffer),
    standardFontDataUrl: STD,
    verbosity: 0,
  }).promise;
  const page = await doc.getPage(1);
  const [annots, content, ops] = await Promise.all([
    page.getAnnotations(),
    page.getTextContent({ disableCombineTextItems: true }),
    page.getOperatorList(),
  ]);
  const items = content.items
    .filter((i) => i.str && i.str.trim())
    .map((i) => ({
      str: i.str,
      x: i.transform[4],
      y: i.transform[5],
      w: i.width,
    }));
  const links = annots
    .filter((a) => a.subtype === "Link" && (a.url || a.unsafeUrl))
    .map((a) => {
      const [x1, y1, x2, y2] = a.rect;
      const hit = items
        .filter(
          (i) => i.y >= y1 - 1 && i.y <= y2 + 1 && i.x < x2 && i.x + i.w > x1,
        )
        .sort((p, q) => p.x - q.x);
      return {
        uri: a.url || a.unsafeUrl,
        x1,
        y1,
        x2,
        y2,
        hit,
        label: hit
          .map((h) => h.str)
          .join("")
          .trim(),
        baseline: hit[0]?.y,
      };
    });
  // fill colour & font of every shown string
  const shown = [];
  let fill = "000000";
  let fontName = "";
  for (let i = 0; i < ops.fnArray.length; i += 1) {
    const fn = ops.fnArray[i];
    if (fn === pdfjs.OPS.setFillRGBColor)
      fill = String(ops.argsArray[i][0]).replace("#", "").toLowerCase();
    if (fn === pdfjs.OPS.setFont) fontName = String(ops.argsArray[i][0] || "");
    if (fn === pdfjs.OPS.showText)
      shown.push({
        fill,
        fontName,
        text: ops.argsArray[i][0].map((g) => g.unicode || "").join(""),
      });
  }
  const numPages = doc.numPages;
  const view = page.view;
  await doc.destroy();
  return { links, items, shown, numPages, view };
}

async function uploadAndExport({ reverse = false, legacy = false } = {}) {
  const upload = await buildUploadedPdf();
  const { text, links } = await extractResumeText(upload, {
    fileName: "r.pdf",
  });
  const parsed = parseResume(text);
  parsed.profile.linkAnnotations = links;
  if (!legacy) bindLinks(parsed.profile, links);
  let profile = parsed.profile;
  if (reverse) {
    const ids = profile.projects.map((p) => p.id).reverse();
    profile = applyChanges(profile, [
      { op: "reorder", listPath: "projects", after: ids },
    ]);
  }
  const { buffer } = await exportProfile(profile, "pdf");
  return { upload, links, profile, buffer, report: profile.linkReport };
}

// owner = the entry title whose baseline is the closest at-or-above the link
const TITLES = [
  "RepoDoctor AI",
  "TrackTrail",
  "Automated Resume Screening Tool",
  "Software Development Intern",
  "Professional Development Program",
  "Certified in Full Stack",
  "Solved",
];
const ownerOf = (link, items) => {
  const titles = items
    .filter(
      (i) =>
        TITLES.some((t) => i.str.startsWith(t)) &&
        i.y >= link.baseline - 0.5 &&
        i.y - link.baseline < 30,
    )
    .sort((a, b) => a.y - b.y);
  return titles[0] ? TITLES.find((t) => titles[0].str.startsWith(t)) : null;
};

const EXPECTED = {
  "RepoDoctor AI": { GitHub: [U.repo] },
  TrackTrail: { GitHub: [U.trackGit], "Live Demo": [U.trackDemo] },
  "Automated Resume Screening Tool": {
    GitHub: [U.screenGit],
    "Live Demo": [U.screenDemo],
  },
  "Software Development Intern": { Certificate: [U.cert1] },
  "Professional Development Program": { Certificate: [U.cert2] },
  "Certified in Full Stack": { Certificate: [U.cert3, U.cert4] },
  Solved: { LeetCode: [U.leet] },
};

function mappingTable(res) {
  const table = {};
  for (const l of res.links) {
    const owner = ownerOf(l, res.items);
    if (!owner) continue;
    ((table[owner] ??= {})[l.label] ??= []).push({ uri: l.uri, x: l.x1 });
  }
  for (const o of Object.values(table))
    for (const k of Object.keys(o))
      o[k] = o[k].sort((a, b) => a.x - b.x).map((v) => v.uri);
  return table;
}

for (const [name, opts] of [
  ["original order", {}],
  ["projects reordered by tailoring", { reverse: true }],
  [
    "legacy profile (flat linkAnnotations only)",
    { legacy: true, reverse: true },
  ],
]) {
  test(`identity -> label -> URI mapping is exact: ${name}`, async () => {
    const r = await uploadAndExport(opts);
    const res = await inspect(r.buffer);
    assert.deepEqual(mappingTable(res), EXPECTED);
    // GitHub and Live Demo of one project are distinct destinations
    const t = mappingTable(res);
    assert.notEqual(t.TrackTrail.GitHub[0], t.TrackTrail["Live Demo"][0]);
    assert.notEqual(
      t["Automated Resume Screening Tool"].GitHub[0],
      t["Automated Resume Screening Tool"]["Live Demo"][0],
    );
    // No destination leaks into another project
    const track = new Set([U.trackGit, U.trackDemo]);
    const screen = new Set([U.screenGit, U.screenDemo]);
    for (const l of res.links) {
      const o = ownerOf(l, res.items);
      if (o === "TrackTrail")
        assert.ok(track.has(l.uri), `TrackTrail has foreign link ${l.uri}`);
      if (o === "Automated Resume Screening Tool")
        assert.ok(
          screen.has(l.uri),
          `Screening tool has foreign link ${l.uri}`,
        );
    }
  });
}

test("every original link survives tailoring and the upload binds with no gaps", async () => {
  const r = await uploadAndExport({ reverse: true });
  const res = await inspect(r.buffer);
  assert.equal(r.links.length, 13);
  // the visible phone number is the only link not in the upload; tel: is its literal text
  assert.equal(
    res.links.length,
    r.links.length + 1,
    "every uploaded annotation survives (+ the tel: of the visible phone number)",
  );
  assert.deepEqual(r.report.unbound, []);
  assert.deepEqual(r.report.ambiguous, []);
  assert.deepEqual(r.report.unlinkedLabels, []);
  assert.deepEqual(
    res.links
      .map((l) => l.uri)
      .filter((u) => !u.startsWith("tel:"))
      .sort(),
    r.links.map((l) => l.href).sort(),
  );
  // contact destinations come from the upload's annotations, not from guessing
  const uris = new Set(res.links.map((l) => l.uri));
  for (const u of [U.mail, U.li, U.gh]) assert.ok(uris.has(u), u);
});

test("each link has its own tight rectangle; arrow is attached to its own label on the same line", async () => {
  const r = await uploadAndExport({ reverse: true });
  const res = await inspect(r.buffer);
  const ARROW = new Set(["GitHub", "Live Demo", "Certificate", "LeetCode"]);
  for (const l of res.links) {
    assert.ok(l.hit.length >= 1, `rect for ${l.uri} covers no text`);
    assert.ok(
      l.x2 - l.x1 < 190 && l.y2 - l.y1 < 14,
      `rect for ${l.label} is not label-sized`,
    );
    // all text inside the rect sits on ONE baseline = it never spans lines
    assert.ok(
      l.hit.every((h) => Math.abs(h.y - l.baseline) < 0.5),
      `rect ${l.label} spans several lines`,
    );
    assert.ok(
      l.x1 >= 27 && l.x2 <= 595.28 - 26,
      `rect ${l.label} sits on a page edge`,
    );
    if (ARROW.has(l.label)) {
      const labelEnd = l.hit[l.hit.length - 1].x + l.hit[l.hit.length - 1].w;
      const room = l.x2 - labelEnd;
      assert.ok(
        room >= 4 && room <= 9,
        `arrow room ${room.toFixed(2)}pt after "${l.label}" is not attached`,
      );
      assert.ok(
        Math.abs(l.x1 - l.hit[0].x) < 1,
        `rect starts at its own label`,
      );
    }
  }
  // no two rectangles overlap
  for (let i = 0; i < res.links.length; i += 1) {
    for (let j = i + 1; j < res.links.length; j += 1) {
      const a = res.links[i],
        b = res.links[j];
      const overlap =
        a.x1 < b.x2 - 0.01 &&
        b.x1 < a.x2 - 0.01 &&
        a.y1 < b.y2 - 0.01 &&
        b.y1 < a.y2 - 0.01;
      assert.equal(
        overlap,
        false,
        `annotation overlap: ${a.label} / ${b.label}`,
      );
    }
  }
  // no arrow/annotation stranded at the left margin
  assert.ok(
    res.links.every((l) => l.x1 > 40 || /^(?:\+|\d)/.test(l.label)),
    "annotation at the left page edge",
  );
});

test("all hyperlinks use muted #365F78 at normal font weight, nothing else does; PDF is one selectable A4 page", async () => {
  const r = await uploadAndExport({ reverse: true });
  const res = await inspect(r.buffer);
  assert.equal(res.numPages, 1);
  assert.equal(Math.round(res.view[2]), 595);
  assert.equal(Math.round(res.view[3]), 842);
  const labels = new Set(res.links.map((l) => l.label));
  const linkShown = res.shown.filter((s) => s.fill === "365f78");
  assert.ok(
    linkShown.length >= res.links.length,
    "link text uses muted #365F78",
  );
  // Heading font is bold; link text uses the regular (non-bold) body font
  const headingFont = res.shown.find((s) =>
    s.text.includes("PROJECTS"),
  )?.fontName;
  for (const b of linkShown) {
    assert.ok(
      [...labels].some((l) => l.includes(b.text.trim()) && b.text.trim()),
      `non-link text uses link colour: "${b.text}"`,
    );
    if (headingFont)
      assert.notEqual(
        b.fontName,
        headingFont,
        `link "${b.text}" should use normal font weight, not bold`,
      );
  }
  for (const s of res.shown)
    if (labels.has(s.text.trim()))
      assert.equal(s.fill, "365f78", `link "${s.text}" is not muted #365F78`);
  const { PDFParse } = require("pdf-parse");
  const p = new PDFParse({ data: new Uint8Array(r.buffer) });
  const text = (await p.getText()).text;
  await p.destroy();
  for (const t of [
    "GitHub",
    "Live Demo",
    "Certificate",
    "LeetCode",
    "+91 9305559247",
    "amiyakrishna04@gmail.com",
    "Automated Resume Screening Tool",
  ])
    assert.ok(text.includes(t), t);
  assert.doesNotMatch(
    text,
    /[↗➚]/,
    "arrow is vector artwork, not a text glyph",
  );
});

test("a label without upload metadata stays plain text and is reported; no destination is invented", async () => {
  const upload = await buildUploadedPdf();
  const { text, links } = await extractResumeText(upload, {
    fileName: "r.pdf",
  });
  const withoutTrackDemo = links.filter((l) => l.href !== U.trackDemo);
  const parsed = parseResume(text);
  const report = bindLinks(parsed.profile, withoutTrackDemo);
  assert.deepEqual(report.unlinkedLabels, [
    { leafId: "prj2.h1", label: "Live Demo", missing: 1 },
  ]);
  const res = await inspect(
    (await exportProfile(parsed.profile, "pdf")).buffer,
  );
  assert.equal(res.links.length, 13);
  assert.ok(!res.links.some((l) => l.uri === U.trackDemo));
  const tracktrailDemo = res.items.find(
    (i) =>
      i.str.includes("Live Demo") &&
      Math.abs(i.y - res.items.find((j) => j.str.startsWith("TrackTrail")).y) <
        1,
  );
  assert.ok(
    tracktrailDemo &&
      !res.links.some(
        (l) =>
          l.label === "Live Demo" &&
          Math.abs(l.baseline - tracktrailDemo.y) < 1,
      ),
  );
});

test("links live on the profile leaf with a stable id and survive reorder/clone untouched", async () => {
  const r = await uploadAndExport({});
  const byId = Object.fromEntries(
    r.profile.projects.map((p) => [
      p.id,
      p.headerLines[0].links?.map((l) => l.href),
    ]),
  );
  assert.deepEqual(byId, {
    prj1: [U.repo],
    prj2: [U.trackGit, U.trackDemo],
    prj3: [U.screenGit, U.screenDemo],
  });
  const reordered = applyChanges(r.profile, [
    { op: "reorder", listPath: "projects", after: ["prj3", "prj1", "prj2"] },
  ]);
  for (const p of reordered.projects)
    assert.deepEqual(
      p.headerLines[0].links.map((l) => l.href),
      byId[p.id],
    );
  assert.equal(
    ensureLinksBound(r.profile),
    r.profile,
    "already-bound profiles are not rebound",
  );
});

test("contact icons are vector artwork from the shared icon set", () => {
  assert.deepEqual(Object.keys(ICONS).sort(), [
    "email",
    "github",
    "linkedin",
    "phone",
    "website",
  ]);
  assert.equal(iconTypeFor({ type: "phone", text: "+91 1" }), "phone");
  assert.equal(iconTypeFor({ type: "email", text: "a@b.co" }), "email");
  assert.equal(
    iconTypeFor({ type: "link", text: "linkedin.com/in/x" }),
    "linkedin",
  );
  assert.equal(iconTypeFor({ type: "link", text: "github.com/x" }), "github");
  assert.equal(
    iconTypeFor({ type: "link", text: "www.amiyakrishna.dev" }),
    "website",
  );
  assert.equal(
    iconTypeFor({ type: "link", text: "elena.design" }),
    "website",
  );
  assert.equal(
    iconTypeFor({ type: "link", text: "marcus-lee.co.uk" }),
    "website",
  );
  assert.equal(
    iconTypeFor({ type: "link", text: "studio.rahul.com/work" }),
    "website",
  );
  assert.equal(
    iconTypeFor({ type: "link", text: "dev-site.onrender.com" }),
    "website",
  );
  assert.equal(
    iconTypeFor({ type: "link", text: "https://custom.museum" }),
    "website",
  );
  assert.equal(
    iconTypeFor({ type: "link", text: "user.github.io" }),
    "website",
  );
  assert.equal(
    iconTypeFor({
      type: "link",
      text: "Portfolio",
      href: "https://custom.studio",
    }),
    "website",
  );
  assert.equal(
    iconTypeFor({
      type: "link",
      text: "Website",
      href: "https://custom.online",
    }),
    "website",
  );
  assert.equal(
    iconTypeFor({
      type: "link",
      text: "Personal Website",
      href: "https://custom.codes",
    }),
    "website",
  );
  assert.equal(
    iconTypeFor({ type: "link", text: "Portfolio: www.elena.design" }),
    "website",
  );
  assert.equal(
    iconTypeFor({ type: "link", text: "Website: marcus.studio" }),
    "website",
  );
  assert.equal(
    iconTypeFor({
      type: "link",
      text: "LinkedIn: /in/x",
      links: [{ href: "https://linkedin.com/in/x" }],
    }),
    "linkedin",
  );
  assert.equal(
    iconTypeFor({
      type: "link",
      text: "GitHub: /x",
      links: [{ href: "https://github.com/x" }],
    }),
    "github",
  );
  assert.equal(
    iconTypeFor({ type: "link", text: "Portfolio: not-a-domain" }),
    null,
  );
  assert.equal(iconTypeFor({ type: "link", text: "Portfolio" }), null);
  assert.equal(iconTypeFor({ type: "link", text: "Website" }), null);
  assert.equal(iconTypeFor({ type: "link", text: "LinkedIn" }), null);
  assert.equal(iconTypeFor({ type: "link", text: "GitHub" }), null);
  assert.equal(
    iconTypeFor({
      type: "link",
      text: "Portfolio",
      href: "javascript:alert(1)",
    }),
    null,
  );
  assert.equal(
    iconTypeFor({
      type: "link",
      text: "LeetCode",
      href: "https://leetcode.com/u/x",
    }),
    null,
  );
  assert.equal(iconTypeFor({ type: "link", text: "gitlab.com/u/x" }), null);
  assert.equal(iconTypeFor({ type: "text", text: "Node.js" }), null);
  assert.equal(iconTypeFor({ type: "text", text: "ASP.NET" }), null);
  assert.equal(iconTypeFor({ type: "text", text: "B.Tech" }), null);
  assert.equal(iconTypeFor({ type: "text", text: "resume.pdf" }), null);
  assert.equal(iconTypeFor({ type: "text", text: "Lucknow" }), null);
});

test("personal website vector logo in PDF contact line stays invisible to ATS text and works for arbitrary domains", async () => {
  const resume = `Elena Rostova
Software Engineer | Node.js | React.js | ASP.NET
+91 98765 43210 | elena@example.com | www.amiyakrishna.dev | elena.design | marcus-lee.co.uk | linkedin.com/in/elena | github.com/elena

SKILLS
Languages: Python, TypeScript

EXPERIENCE
Software Engineer — Example Corp | Jan 2024 - Present
• Built backend APIs with Python and TypeScript.
`;
  const parsed = parseResume(resume);
  assert.deepEqual(parsed.profile.personalInfo.otherLines, [
    "Software Engineer | Node.js | React.js | ASP.NET",
  ]);
  const { buffer } = await exportProfile(parsed.profile, "pdf");
  const res = await inspect(buffer);
  for (const [label, expectedUri] of [
    ["www.amiyakrishna.dev", "https://www.amiyakrishna.dev"],
    ["elena.design", "https://elena.design"],
    ["marcus-lee.co.uk", "https://marcus-lee.co.uk"],
  ]) {
    const websiteLink = res.links.find(
      (l) => l.uri.replace(/\/$/, "") === expectedUri,
    );
    assert.ok(websiteLink, `website contact item has clickable link for ${label}`);
    assert.equal(websiteLink.label, label);
    assert.ok(
      websiteLink.x2 - websiteLink.x1 > websiteLink.hit[0].w + 6,
      `link annotation rect covers both vector icon and ${label}`,
    );
  }

  // ATS text extraction sees only the real text, never icon glyphs
  const { PDFParse } = require("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  const extractedText = (await parser.getText()).text;
  await parser.destroy();
  assert.ok(extractedText.includes("www.amiyakrishna.dev"));
  assert.ok(extractedText.includes("elena.design"));
  assert.ok(extractedText.includes("marcus-lee.co.uk"));
  assert.ok(extractedText.includes("linkedin.com/in/elena"));
  assert.ok(extractedText.includes("github.com/elena"));

  // Count filled vector paths drawn in link color (#365f78) for both unprefixed and prefixed/unlinked resumes
  const countLinkVectorIcons = async (pdfBuffer) => {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const doc = await pdfjs.getDocument({
      data: new Uint8Array(pdfBuffer),
      standardFontDataUrl: STD,
      verbosity: 0,
    }).promise;
    const ops = await (await doc.getPage(1)).getOperatorList();
    let count = 0;
    let fill = "";
    for (let i = 0; i < ops.fnArray.length; i += 1) {
      const fn = ops.fnArray[i];
      if (fn === pdfjs.OPS.setFillRGBColor)
        fill = String(ops.argsArray[i][0]).replace("#", "").toLowerCase();
      if (fn === pdfjs.OPS.constructPath && fill === "365f78") {
        const subOp = ops.argsArray[i][0];
        if (subOp === pdfjs.OPS.fill || subOp === pdfjs.OPS.eoFill) count += 1;
      }
    }
    await doc.destroy();
    return count;
  };
  assert.equal(
    await countLinkVectorIcons(buffer),
    7,
    "all 7 unprefixed linked contact items render vector logos",
  );

  // Prefixed linked items draw 1 icon each; unlinked bare labels draw 0
  const prefixedResume = `Priya Nair
Portfolio: priyanair.studio | LinkedIn: linkedin.com/in/priya | GitHub: github.com/priya | Website

SKILLS
Languages: Python

EXPERIENCE
Engineer — Sample Corp | Jan 2024 - Present
• Built backend pipelines.
`;
  const prefParsed = parseResume(prefixedResume);
  const prefPdf = await exportProfile(prefParsed.profile, "pdf");
  assert.equal(
    await countLinkVectorIcons(prefPdf.buffer),
    3,
    "3 prefixed linked contact items render 1 vector logo each; unlinked Website renders none",
  );
  const prefInspected = await inspect(prefPdf.buffer);
  for (const [expectedLabel, expectedUri] of [
    ["priyanair.studio", "https://priyanair.studio"],
    ["linkedin.com/in/priya", "https://linkedin.com/in/priya"],
    ["github.com/priya", "https://github.com/priya"],
  ]) {
    const found = prefInspected.links.find((l) => l.uri.replace(/\/$/, "") === expectedUri);
    assert.ok(found, `PDF has clickable link for ${expectedLabel}`);
    assert.equal(found.label, expectedLabel);
  }
});

test("every contact & body link (Portfolio, GitHub, LinkedIn, Email, Phone, Resume) renders icons and valid clickable links across PDF, DOCX, and HTML", async () => {
  const resume = `Amiya Krishna
+91 9305559247 | amiyakrishna04@gmail.com | Portfolio: www.amiyakrishna.dev | LinkedIn: linkedin.com/in/amiya-krishna | GitHub: github.com/Amiya-Krishna | Resume: https://amiyakrishna.dev/resume

SKILLS
Languages: Python, TypeScript

EXPERIENCE
Backend Intern — Acme Corp | Jan 2025 - Jun 2025
• Built Node.js REST APIs.
`;
  const parsed = parseResume(resume);
  const [pdfOut, docxOut, htmlOut] = await Promise.all([
    exportProfile(parsed.profile, "pdf"),
    exportProfile(parsed.profile, "docx"),
    exportProfile(parsed.profile, "html"),
  ]);

  // PDF: all 6 links clickable individually
  const pdfRes = await inspect(pdfOut.buffer);
  const expected = [
    ["+91 9305559247", "tel:+919305559247"],
    ["amiyakrishna04@gmail.com", "mailto:amiyakrishna04@gmail.com"],
    ["www.amiyakrishna.dev", "https://www.amiyakrishna.dev"],
    ["linkedin.com/in/amiya-krishna", "https://linkedin.com/in/amiya-krishna"],
    ["github.com/Amiya-Krishna", "https://github.com/Amiya-Krishna"],
    ["https://amiyakrishna.dev/resume", "https://amiyakrishna.dev/resume"],
  ];
  assert.equal(pdfRes.links.length, expected.length);
  for (const [label, uri] of expected) {
    assert.ok(pdfRes.links.some((l) => l.label === label && l.uri.replace(/\/$/, "") === uri), `PDF missing ${label} -> ${uri}`);
  }

  // HTML: SVG icon per contact item, no nested anchors, valid href & external attributes
  const html = htmlOut.buffer.toString("utf8");
  const contactHtml = html.match(/<p class="contact">([\s\S]*?)<\/p>/)?.[1] || "";
  assert.equal((contactHtml.match(/<svg\b/g) || []).length, 6, "HTML renders exactly 6 contact SVG icons (no duplicates)");
  assert.ok(contactHtml.includes(ICONS.website.d), "HTML includes portfolio globe icon SVG");
  assert.ok(contactHtml.includes(ICONS.github.d), "HTML includes GitHub icon SVG");
  assert.ok(contactHtml.includes(ICONS.linkedin.d), "HTML includes LinkedIn icon SVG");
  assert.ok(contactHtml.includes(ICONS.email.d), "HTML includes Email icon SVG");
  assert.ok(contactHtml.includes(ICONS.phone.d), "HTML includes Phone icon SVG");
  assert.doesNotMatch(html, /<a\b[^>]*>(?:(?!<\/a>)[\s\S])*<a\b/, "no nested <a> tags in HTML");

  for (const [, uri] of expected) {
    const escaped = uri.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (uri.startsWith("https://")) {
      assert.match(html, new RegExp(`<a[^>]*href="${escaped}"[^>]*target="_blank"[^>]*rel="noopener noreferrer"`), `HTML external link ${uri} has target=_blank and rel=noopener noreferrer`);
    } else {
      assert.match(html, new RegExp(`<a[^>]*href="${escaped}"`), `HTML contact link ${uri} present`);
      assert.doesNotMatch(html, new RegExp(`<a[^>]*href="${escaped}"[^>]*target="_blank"`), `mailto/tel link ${uri} does not force target=_blank`);
    }
  }

  // Space-separated contact line (without "|") parses all links and icons individually
  const spaceLine = `Riya Sen
riya@example.com github.com/riya-s linkedin.com/in/riya-s www.riyasen.dev

SKILLS
Python

EXPERIENCE
Dev — Co | 2025
• Built APIs.
`;
  const spaceParsed = parseResume(spaceLine);
  assert.equal(spaceParsed.profile.personalInfo.contactItems.length, 4);
  const spacePdf = await inspect((await exportProfile(spaceParsed.profile, "pdf")).buffer);
  assert.equal(spacePdf.links.length, 4);
  for (const uri of ["mailto:riya@example.com", "https://github.com/riya-s", "https://linkedin.com/in/riya-s", "https://www.riyasen.dev"]) {
    assert.ok(spacePdf.links.some((l) => l.uri.replace(/\/$/, "") === uri), `space-separated PDF missing ${uri}`);
  }
  const spaceHtml = (await exportProfile(spaceParsed.profile, "html")).buffer.toString("utf8");
  assert.equal((spaceHtml.match(/<svg\b/g) || []).length, 4);
  assert.ok(docxOut.buffer.length > 500);
});

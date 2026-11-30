// Renders a ResumeProfile to plain text / Markdown / HTML / DOCX / PDF.
// Layout is deliberately a simple single column with standard headings and
// real bullets: that is what ATS parsers read best. Rendering only ever
// prints what is in the profile; it has no way to add content.

const EXPORT_FORMATS = {
  txt: { mime: "text/plain; charset=utf-8", ext: "txt" },
  md: { mime: "text/markdown; charset=utf-8", ext: "md" },
  html: { mime: "text/html; charset=utf-8", ext: "html" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx" },
  pdf: { mime: "application/pdf", ext: "pdf" },
};

const BULLET_PREFIX = /^\s*(?:[•●▪◦‣∙·▸►➢➤✓✔■□○*]|[-–—](?=\s)|\d{1,2}[.)](?=\s))\s*/;

/** Profile -> ordered list of typed blocks; every exporter walks this. */
function toBlocks(p) {
  const B = [];
  const push = (type, text) => { if (text && String(text).trim()) B.push({ type, text: String(text).trim() }); };
  const info = p.personalInfo || {};
  push("name", info.name);
  for (const l of info.otherLines || []) push("subtitle", l);
  const contact = (info.contactItems || []).map((c) => c.text).join(" | ");
  push("contact", contact);

  for (const key of p.sectionOrder || []) {
    if (key === "summary" && p.summary?.text) { push("heading", p.sectionTitles.summary); push("text", p.summary.text); }
    else if (key === "education" && p.education?.length) {
      push("heading", p.sectionTitles.education);
      p.education.forEach((e, i) => {
        e.lines.forEach((l, li) => push(li === 0 ? "entryHeader" : "line", l.text));
        if (i < p.education.length - 1) B.push({ type: "gap", text: "" });
      });
    } else if ((key === "experience" || key === "projects") && p[key]?.length) {
      push("heading", p.sectionTitles[key]);
      for (const e of p[key]) {
        e.headerLines.forEach((h, i) => push(i === 0 ? "entryHeader" : "line", h.text));
        if (e.tech) push("line", e.tech.text);
        e.bullets.forEach((b) => push("bullet", b.text));
      }
    } else if (key === "skills" && p.skills?.length) {
      push("heading", p.sectionTitles.skills);
      for (const g of p.skills) push("line", `${g.category ? `${g.category}: ` : ""}${g.items.map((i) => i.text).join(", ")}`);
    } else if ((key === "certifications" || key === "achievements") && p[key]?.length) {
      push("heading", p.sectionTitles[key]);
      for (const c of p[key]) push("bullet", c.text);
    } else {
      const ex = (p.extraSections || []).find((s) => s.id === key);
      if (ex && ex.lines?.length) {
        push("heading", ex.title);
        ex.lines.forEach((l) => {
          const t = String(l.text || "").trim();
          if (!t) return;
          if (BULLET_PREFIX.test(t)) push("bullet", t.replace(BULLET_PREFIX, "").trim());
          else push("line", t);
        });
      }
    }
  }
  return B;
}

function toText(p) {
  return toBlocks(p).map((b) => {
    switch (b.type) {
      case "name": return `${b.text}`;
      case "heading": return `\n${b.text.toUpperCase()}`;
      case "bullet": return `• ${b.text}`;
      case "gap": return "";
      default: return b.text;
    }
  }).join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

function toMarkdown(p) {
  return toBlocks(p).map((b) => {
    switch (b.type) {
      case "name": return `# ${b.text}`;
      case "heading": return `\n## ${b.text}`;
      case "entryHeader": return `\n**${b.text}**`;
      case "bullet": return `- ${b.text}`;
      case "gap": return "";
      default: return b.text;
    }
  }).join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function toHtml(p, { title } = {}) {
  const blocks = toBlocks(p);
  let html = "";
  let inList = false;
  const closeList = () => { if (inList) { html += "</ul>\n"; inList = false; } };
  for (const b of blocks) {
    if (b.type !== "bullet") closeList();
    if (b.type === "name") html += `<h1>${esc(b.text)}</h1>\n`;
    else if (b.type === "subtitle") html += `<p class="subtitle"><strong>${esc(b.text)}</strong></p>\n`;
    else if (b.type === "contact") html += `<p class="contact">${esc(b.text)}</p>\n`;
    else if (b.type === "heading") html += `<h2>${esc(b.text)}</h2>\n`;
    else if (b.type === "entryHeader") html += `<p class="entry"><strong>${esc(b.text)}</strong></p>\n`;
    else if (b.type === "bullet") { if (!inList) { html += "<ul>\n"; inList = true; } html += `<li>${esc(b.text)}</li>\n`; }
    else if (b.type === "gap") html += "";
    else html += `<p>${esc(b.text)}</p>\n`;
  }
  closeList();
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${esc(title || p.personalInfo?.name || "Resume")}</title>
<style>
body{font-family:Arial,Helvetica,sans-serif;font-size:11pt;line-height:1.35;color:#111;max-width:780px;margin:24px auto;padding:0 16px}
h1{font-size:20pt;margin:0 0 4px}h2{font-size:12pt;border-bottom:1px solid #999;margin:16px 0 6px;padding-bottom:2px;text-transform:uppercase}
p{margin:2px 0}.subtitle{color:#1f2937}.contact{color:#333}.entry{margin-top:8px}ul{margin:2px 0 6px 20px;padding:0}li{margin:1px 0}
@media print{body{margin:0;max-width:none}}
</style></head><body>
${html}</body></html>
`;
}

async function toDocx(p) {
  const docx = require("docx");
  const { Document, Packer, Paragraph, TextRun } = docx;
  const kids = toBlocks(p).map((b) => {
    switch (b.type) {
      case "name": return new Paragraph({ children: [new TextRun({ text: b.text, bold: true, size: 36 })] });
      case "subtitle": return new Paragraph({ children: [new TextRun({ text: b.text, bold: true })] });
      case "heading": return new Paragraph({ spacing: { before: 240, after: 60 }, children: [new TextRun({ text: b.text.toUpperCase(), bold: true, size: 24 })] });
      case "entryHeader": return new Paragraph({ spacing: { before: 100 }, children: [new TextRun({ text: b.text, bold: true })] });
      case "bullet": return new Paragraph({ text: b.text, bullet: { level: 0 } });
      case "gap": return new Paragraph({ text: "" });
      default: return new Paragraph({ children: [new TextRun(b.text)] });
    }
  });
  const doc = new Document({ sections: [{ properties: {}, children: kids }] });
  return Packer.toBuffer(doc);
}

// ---- PDF -------------------------------------------------------------------
// Single-column, ATS-friendly A4 layout using the built-in Helvetica family (real,
// selectable text; no images, tables or text boxes). Fits strictly on 1 A4 page
// with 10-14 mm margins and readable typography (>= 9 pt body).
const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\\.?";
const DATE_TAIL = new RegExp(
  `^(.*?)[\\s|,\\u2013\\u2014-]*((?:${MONTH}\\s+)?\\d{4}\\s*(?:[\\u2013\\u2014-]|to)\\s*(?:Present|Current|Now|Ongoing|(?:${MONTH}\\s+)?\\d{4})|(?:Expected\\s+)?${MONTH}\\s+\\d{4}|Expected\\s+(?:19|20)\\d{2}|(?:19|20)\\d{2})\\s*$`,
  "i",
);

/** "Acme Corp, Pune   Jan 2021 – Present" -> { left, date }; no trailing date -> { left: text }. */
function splitTrailingDate(text) {
  const m = String(text).match(DATE_TAIL);
  if (m && m[1].trim().length >= 2) {
    const left = m[1].trimEnd();
    return { left, date: m[2].trim(), tail: String(text).slice(left.length) };
  }
  return { left: String(text) };
}

/** Splits non-dated entry headers into bold title + muted link/stack suffix when applicable. */
function splitEntryAccent(text) {
  const s = String(text);
  const linkTail = s.match(/^(.+?)(\s+(?:GitHub|Live Demo|Demo|Code|Repo|Link|Certificate|Portfolio)(?:\s*\|\s*(?:GitHub|Live Demo|Demo|Code|Repo|Link|Certificate|Portfolio))*)$/i);
  if (linkTail) return { main: linkTail[1], suffix: linkTail[2] };
  const pipeTail = s.match(/^(.+?)(\s+\|\s+.+)$/);
  if (pipeTail) return { main: pipeTail[1], suffix: pipeTail[2] };
  return { main: s, suffix: "" };
}

// Progressive single-page layout presets (margins 10.0-12.7 mm, body >= 9.0 pt, headings 10-11 pt, name 16-17.5 pt).
const PDF_PRESETS = [
  { mx: 36, my: 34, name: 17.5, subtitle: 10.2, contact: 9.4, heading: 10.8, entry: 10.0, date: 9.4, body: 9.8, sub: 9.3, lead: 1.5, secGap: 9.0, ruleGap: 4.0, entryGap: 5.0, bulletGap: 1.5, indent: 12.0 },
  { mx: 33, my: 31, name: 17.0, subtitle: 10.0, contact: 9.2, heading: 10.5, entry: 9.7, date: 9.2, body: 9.5, sub: 9.1, lead: 1.1, secGap: 7.5, ruleGap: 3.5, entryGap: 4.0, bulletGap: 1.1, indent: 11.5 },
  { mx: 31, my: 29.8, name: 16.5, subtitle: 9.8, contact: 9.0, heading: 10.2, entry: 9.5, date: 9.0, body: 9.2, sub: 9.0, lead: 0.8, secGap: 6.0, ruleGap: 3.0, entryGap: 3.0, bulletGap: 0.7, indent: 11.0 },
  { mx: 29.5, my: 29.0, name: 16.2, subtitle: 9.6, contact: 9.0, heading: 10.1, entry: 9.4, date: 9.0, body: 9.1, sub: 9.0, lead: 0.65, secGap: 5.5, ruleGap: 2.8, entryGap: 2.8, bulletGap: 0.55, indent: 10.5 },
  { mx: 28.35, my: 28.35, name: 16.0, subtitle: 9.5, contact: 9.0, heading: 10.0, entry: 9.3, date: 9.0, body: 9.0, sub: 9.0, lead: 0.45, secGap: 4.8, ruleGap: 2.4, entryGap: 2.2, bulletGap: 0.4, indent: 10.5 },
  { mx: 28.35, my: 28.35, name: 16.0, subtitle: 9.2, contact: 9.0, heading: 10.0, entry: 9.1, date: 9.0, body: 9.0, sub: 9.0, lead: 0.15, secGap: 3.6, ruleGap: 2.0, entryGap: 1.6, bulletGap: 0.15, indent: 10.0 },
];

const FIXED_PDF_DATE = new Date(0);

function renderPdf(p, T) {
  const PDFDocument = require("pdfkit");
  return new Promise((resolve, reject) => {
    const M = { top: T.my, bottom: T.my, left: T.mx, right: T.mx };
    // bottom: 0 inside PDFKit prevents phantom empty overflow pages caused by trailing lineGap;
    // actual vertical overflow against `page.height - T.my` is tracked explicitly via `maxBottomY`.
    const doc = new PDFDocument({
      size: "A4",
      margins: { top: M.top, bottom: 0, left: M.left, right: M.right },
      bufferPages: false,
      info: {
        Title: p.personalInfo?.name ? `${p.personalInfo.name} - Resume` : "Resume",
        Author: p.personalInfo?.name || "TrackTrail",
        Creator: "TrackTrail",
        CreationDate: FIXED_PDF_DATE,
        ModDate: FIXED_PDF_DATE,
      },
    });
    const chunks = [];
    let pages = 1;
    doc.on("pageAdded", () => { pages += 1; });
    doc.on("data", (c) => chunks.push(c));
    doc.on("end", () => resolve({ buffer: Buffer.concat(chunks), pages, overflowed, maxBottomY }));
    doc.on("error", reject);

    // Built-in fonts are WinAnsi (Windows-1252). Characters outside it are transliterated
    // (₹ -> "Rs.", arrows, minus signs, zero-width marks, accented Latin letters) and only
    // truly unrepresentable ones become "?", so the file stays valid and readable.
    const WINANSI = /[\u0009 -~ -ÿ–—‘’‚“”„†‡•…‰‹›€™]/;
    const MAP = { "₹": "Rs. ", "→": "->", "←": "<-", "↔": "<->", "−": "-", "‐": "-", "‑": "-", "‒": "-", "≥": ">=", "≤": "<=", "≈": "~", "●": "•", "▪": "•", "◦": "•", "■": "•", "▶": ">", "★": "*", "✓": "v", "✔": "v", "​": "", "‌": "", "‍": "", "﻿": "", " ": " ", " ": " ", "ł": "l", "Ł": "L", "đ": "d", "Đ": "D", "ı": "i" };
    const safe = (s) => Array.from(String(s)).map((ch) => {
      if (WINANSI.test(ch)) return ch;
      if (MAP[ch] !== undefined) return MAP[ch];
      const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
      return base && WINANSI.test(base) ? base : "?";
    }).join("");

    const W = doc.page.width - M.left - M.right;
    const bottomLimit = doc.page.height - M.bottom;
    let maxBottomY = M.top;
    let overflowed = false;
    const track = (yVal) => {
      if (yVal > maxBottomY) maxBottomY = yVal;
      if (maxBottomY > bottomLimit) overflowed = true;
    };

    const INK = "#111827", SUBTLE = "#1F2937", MUTED = "#4B5563", ACCENT = "#1F3A5F";
    const font = (f, size, color) => doc.font(f).fontSize(size).fillColor(color);
    const textH = (t, width, opts = {}) => doc.heightOfString(safe(t), { width, ...opts });
    const gap = (pts) => { doc.y += pts; };

    const blocks = toBlocks(p);
    let afterEntry = false;
    let hasPrintedHeading = false;

    const wrapContact = (raw) => {
      const parts = String(raw).split(" | ").map((x) => x.trim()).filter(Boolean);
      if (parts.length <= 1) return [String(raw)];
      font("Helvetica", T.contact, MUTED);
      const sepW = doc.widthOfString(" | ");
      const lines = [];
      let cur = "";
      let curW = 0;
      for (const part of parts) {
        const pw = doc.widthOfString(safe(part));
        if (!cur) { cur = part; curW = pw; }
        else if (curW + sepW + pw <= W) { cur += ` | ${part}`; curW += sepW + pw; }
        else { lines.push(cur); cur = part; curW = pw; }
      }
      if (cur) lines.push(cur);
      return lines;
    };

    blocks.forEach((b) => {
      switch (b.type) {
        case "name": {
          font("Helvetica-Bold", T.name, INK);
          const h = textH(b.text, W, { lineGap: 0 });
          const startY = doc.y;
          doc.text(safe(b.text), M.left, startY, { width: W, align: "center", lineGap: 0 });
          track(startY + h);
          doc.y = startY + h + 1.5;
          break;
        }
        case "subtitle": {
          font("Helvetica-Bold", T.subtitle, SUBTLE);
          const h = textH(b.text, W, { lineGap: 0.5 });
          const startY = doc.y;
          doc.text(safe(b.text), M.left, startY, { width: W, align: "center", lineGap: 0.5 });
          track(startY + h);
          doc.y = startY + h + 1.5;
          break;
        }
        case "contact": {
          font("Helvetica", T.contact, MUTED);
          for (const line of wrapContact(b.text)) {
            const h = textH(line, W, { lineGap: 0.5 });
            const startY = doc.y;
            doc.text(safe(line), M.left, startY, { width: W, align: "center", lineGap: 0.5 });
            track(startY + h);
            doc.y = startY + h + 1;
          }
          break;
        }
        case "heading": {
          afterEntry = false;
          gap(hasPrintedHeading ? T.secGap : Math.max(4, T.secGap * 0.7));
          hasPrintedHeading = true;
          font("Helvetica-Bold", T.heading, ACCENT);
          const lineH = doc.currentLineHeight(false);
          const startY = doc.y;
          doc.text(safe(b.text.toUpperCase()), M.left, startY, { width: W, characterSpacing: 0.3, lineGap: 0 });
          const ruleY = startY + lineH + 1.8;
          doc.moveTo(M.left, ruleY).lineTo(M.left + W, ruleY).lineWidth(0.75).strokeColor(ACCENT).stroke();
          track(ruleY + 0.5);
          doc.y = ruleY + T.ruleGap;
          break;
        }
        case "entryHeader": {
          if (afterEntry) gap(T.entryGap);
          else gap(Math.max(0.5, T.entryGap * 0.25));
          afterEntry = true;
          const { left, date, tail } = splitTrailingDate(b.text);
          if (date) {
            font("Helvetica", T.date, MUTED);
            const dateW = doc.widthOfString(safe(date)) + 1;
            const dateLineH = doc.currentLineHeight(false);
            if (dateW < W * 0.45) {
              const leftW = W - dateW - 8;
              const { main, suffix } = splitEntryAccent(left);
              const measureLeftW = (sz) => {
                doc.font("Helvetica-Bold").fontSize(sz);
                let w = doc.widthOfString(safe(main));
                if (suffix) { doc.font("Helvetica").fontSize(Math.min(sz, T.date)); w += doc.widthOfString(safe(suffix)); }
                return w;
              };
              const minReadable = 9.0;
              const entrySize = measureLeftW(T.entry) <= leftW ? T.entry : measureLeftW(minReadable) <= leftW ? minReadable : T.entry;
              const y = doc.y;
              font("Helvetica-Bold", entrySize, INK);
              const entryLineH = doc.currentLineHeight(false);
              if (suffix) {
                doc.text(safe(main), M.left, y, { width: leftW, continued: true, lineGap: 0.4 });
                font("Helvetica", Math.min(entrySize, T.date), MUTED);
                doc.text(safe(suffix), { lineGap: 0.4 });
              } else {
                doc.text(safe(main), M.left, y, { width: leftW, lineGap: 0.4 });
              }
              const leftEndY = Math.max(doc.y, y + entryLineH);
              const dateY = y + Math.max(0, (entrySize - T.date) * 0.75);
              font("Helvetica", T.date, MUTED);
              doc.text(safe(date), M.left + W - dateW, dateY, { lineBreak: false });
              const endY = Math.max(leftEndY, dateY + dateLineH);
              track(endY);
              doc.y = endY;
            } else {
              font("Helvetica-Bold", T.entry, INK);
              const y = doc.y;
              doc.text(safe(b.text), M.left, y, { width: W, lineGap: 0.4 });
              track(doc.y);
            }
          } else {
            const { main, suffix } = tail ? { main: b.text, suffix: "" } : splitEntryAccent(b.text);
            const y = doc.y;
            font("Helvetica-Bold", T.entry, INK);
            if (suffix) {
              doc.text(safe(main), M.left, y, { width: W, continued: true, lineGap: 0.4 });
              font("Helvetica", T.date, MUTED);
              doc.text(safe(suffix), { lineGap: 0.4 });
            } else {
              doc.text(safe(main), M.left, y, { width: W, lineGap: 0.4 });
            }
            const usedH = Math.max(doc.y - y, doc.currentLineHeight(false));
            track(y + usedH);
            doc.y = y + usedH;
          }
          gap(0.8);
          break;
        }
        case "bullet": {
          const indent = T.indent;
          font("Helvetica", T.body, INK);
          const h = textH(b.text, W - indent, { lineGap: T.lead });
          const y = doc.y;
          doc.text("•", M.left + 2, y, { lineBreak: false });
          doc.text(safe(b.text), M.left + indent, y, { width: W - indent, lineGap: T.lead });
          track(y + h);
          doc.y = y + h + T.bulletGap;
          break;
        }
        case "gap":
          gap(T.entryGap * 0.5);
          break;
        default: {
          const m = !afterEntry && b.text.match(/^([^:]{2,35}):\s+(.+)$/);
          if (m) {
            const y = doc.y;
            font("Helvetica-Bold", T.body, INK);
            doc.text(safe(`${m[1]}: `), M.left, y, { width: W, continued: true, lineGap: T.lead });
            font("Helvetica", T.body, INK);
            doc.text(safe(m[2]), { lineGap: T.lead });
            const usedH = Math.max(doc.y - y, doc.currentLineHeight(false));
            track(y + usedH);
            doc.y = y + usedH + T.bulletGap;
          } else {
            font(afterEntry ? "Helvetica-Oblique" : "Helvetica", afterEntry ? T.sub : T.body, afterEntry ? MUTED : INK);
            const h = textH(b.text, W, { lineGap: T.lead });
            const y = doc.y;
            doc.text(safe(b.text), M.left, y, { width: W, lineGap: T.lead });
            track(y + h);
            doc.y = y + h + T.bulletGap;
          }
        }
      }
    });
    doc.end();
  });
}

// Last-resort compaction ONLY when content genuinely exceeds 1 A4 page even at the tightest
// readable layout (10 mm margins, 9.0 pt body). Never drops an entire section or entry.
function trimLongestEntryBullet(profile) {
  const candidates = [];
  for (let i = (profile.projects || []).length - 1; i >= 0; i -= 1) {
    const p = profile.projects[i];
    if (p.bullets.length > 1) candidates.push({ bullets: p.bullets, rank: i });
  }
  for (let i = (profile.experience || []).length - 1; i >= 0; i -= 1) {
    const e = profile.experience[i];
    if (e.bullets.length > 1) candidates.push({ bullets: e.bullets, rank: i });
  }
  if (!candidates.length) return false;
  candidates.sort((a, b) => b.bullets.length - a.bullets.length);
  candidates[0].bullets.pop();
  return true;
}

async function toPdf(p) {
  for (const preset of PDF_PRESETS) {
    const r = await renderPdf(p, preset);
    if (r.pages === 1 && !r.overflowed) return r.buffer;
  }
  const compact = JSON.parse(JSON.stringify(p));
  const tightest = PDF_PRESETS[PDF_PRESETS.length - 1];
  for (let guard = 0; guard < 80; guard += 1) {
    if (!trimLongestEntryBullet(compact)) break;
    const r = await renderPdf(compact, tightest);
    if (r.pages === 1 && !r.overflowed) return r.buffer;
  }
  // If summary alone is multi-paragraph/long after bullet trimming, keep leading sentences.
  if (compact.summary?.text && compact.summary.text.length > 220) {
    const sentences = compact.summary.text.split(/(?<=[.!?])\s+/).filter(Boolean);
    while (sentences.length > 1) {
      sentences.pop();
      compact.summary.text = sentences.join(" ");
      const r = await renderPdf(compact, tightest);
      if (r.pages === 1 && !r.overflowed) return r.buffer;
    }
  }
  const fallback = await renderPdf(compact, tightest);
  return fallback.buffer;
}

async function exportProfile(profile, format, opts = {}) {
  const f = EXPORT_FORMATS[format];
  if (!f) throw Object.assign(new Error(`Unsupported export format: ${format}`), { status: 400 });
  let body;
  if (format === "txt") body = Buffer.from(toText(profile), "utf8");
  else if (format === "md") body = Buffer.from(toMarkdown(profile), "utf8");
  else if (format === "html") body = Buffer.from(toHtml(profile, opts), "utf8");
  else if (format === "docx") body = await toDocx(profile);
  else body = await toPdf(profile);
  return { buffer: body, mime: f.mime, ext: f.ext };
}

module.exports = { splitTrailingDate, toBlocks, toText, toMarkdown, toHtml, exportProfile, EXPORT_FORMATS };

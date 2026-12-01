// Extracts plain text from an uploaded resume (PDF or DOCX). The file is
// untrusted input, so it is validated BEFORE any parser touches it:
//   * size cap
//   * extension AND magic bytes must agree (a renamed .exe is not a .pdf)
//   * DOCX = ZIP: the central directory is scanned first (entry count, total
//     declared uncompressed size, required word/document.xml) so a
//     decompression bomb is rejected before mammoth inflates anything
//   * PDF: page cap, encrypted PDFs rejected
//   * nothing is ever executed or written to disk

const { LIMITS, MSG } = require("./constants");
const { baseClean } = require("./textSanitize");
const { stripHtml } = require("../textUtils");
const { locateLabel, isSafeHref, normalizeHref } = require("./linkBinding");

class UploadError extends Error {
  constructor(message, code = "invalid_file", status = 400) {
    super(message);
    this.name = "UploadError";
    this.code = code;
    this.status = status;
  }
}

const ext = (name = "") => (name.toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || "";

/** Scan a ZIP's central directory without inflating anything. */
function inspectZip(buf) {
  const eocdSig = 0x06054b50;
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i -= 1) {
    if (buf.readUInt32LE(i) === eocdSig) { eocd = i; break; }
  }
  if (eocd === -1) throw new UploadError("This file is not a valid DOCX document.", "invalid_docx");
  const entries = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  if (entries > LIMITS.MAX_ZIP_ENTRIES) throw new UploadError("This document has too many parts to process safely.", "docx_too_complex");
  let total = 0;
  const names = [];
  for (let i = 0; i < entries; i += 1) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50) throw new UploadError("This file is not a valid DOCX document.", "invalid_docx");
    const uncompressed = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const name = buf.toString("utf8", off + 46, off + 46 + nameLen);
    total += uncompressed;
    if (total > LIMITS.MAX_ZIP_UNCOMPRESSED_BYTES) throw new UploadError("This document expands to an unsafe size.", "docx_too_large");
    if (name.includes("..") || name.startsWith("/")) throw new UploadError("This document contains unsafe paths.", "invalid_docx");
    names.push(name);
    off += 46 + nameLen + extraLen + commentLen;
  }
  if (!names.includes("word/document.xml")) throw new UploadError("This file is not a Word (.docx) document.", "invalid_docx");
  return { entries, total };
}

async function extractPdf(buf) {
  const { PDFParse } = require("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(buf) });
  try {
    const info = await parser.getInfo?.().catch(() => null);
    const pages = info?.total ?? info?.numPages;
    if (pages && pages > LIMITS.MAX_PDF_PAGES) throw new UploadError(`This PDF has ${pages} pages. Resumes longer than ${LIMITS.MAX_PDF_PAGES} pages aren't supported.`, "pdf_too_long");
    const res = await parser.getText();
    return { text: res.text || "", links: await extractPdfLinks(buf) };
  } catch (e) {
    if (e instanceof UploadError) throw e;
    if (/password|encrypt/i.test(e.message)) throw new UploadError("This PDF is password-protected. Remove the password and upload it again.", "pdf_encrypted");
    throw new UploadError(MSG.PARSE_FAILED, "parse_failed", 422);
  } finally {
    await parser.destroy?.().catch(() => {});
  }
}

// PDF text extraction does not expose link annotations. Capture them while the
// original file is available; service.uploadResume binds each one to the profile
// leaf whose text carried it (see linkBinding.js) and the profile JSON keeps the
// raw list for audit (no schema change). Only external destinations are kept.
// Part of one PDF text run that lies between x1 and x2. A cut that lands inside
// a word moves to the nearer edge of that word, so a run holding a whole line
// ("... Platform GitHub | Live Demo") still yields exact per-link labels.
function sliceItem(it, x1, x2) {
  if (!it.w || it.str.length === 1) return it.str;
  const n = it.str.length;
  const mid = (k) => k > 0 && k < n && /\S/.test(it.str[k - 1]) && /\S/.test(it.str[k]);
  const snap = (x) => {
    const i = Math.max(0, Math.min(n, Math.round(((x - it.x) / it.w) * n)));
    if (!mid(i)) return i;
    let l = i; let r = i;
    while (mid(l)) l -= 1;
    while (mid(r)) r += 1;
    return i - l <= r - i ? l : r;
  };
  return it.str.slice(snap(x1), snap(x2));
}

const ZERO_WIDTH_OR_PUA = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\uE000-\uF8FF]/g;

async function extractPdfLinks(buf) {
  let doc = null;
  try {
    const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
    doc = await pdfjs.getDocument({ data: new Uint8Array(buf), verbosity: 0 }).promise;
    const links = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const page = await doc.getPage(n);
      const [annotations, content] = await Promise.all([page.getAnnotations(), page.getTextContent()]);
      const items = content.items
        .filter((item) => item.str && item.transform && item.width >= 0)
        .map((item) => ({ str: item.str, x: item.transform[4], y: item.transform[5], w: item.width }));
      for (const annotation of annotations) {
        if (annotation.subtype && annotation.subtype !== "Link") continue;
        const rawHref = String(annotation.url || annotation.unsafeUrl || "").trim();
        const href = normalizeHref(rawHref) || (isSafeHref(rawHref) ? rawHref : null);
        if (!href || !Array.isArray(annotation.rect)) continue;
        const x1 = Math.min(annotation.rect[0], annotation.rect[2]);
        const x2 = Math.max(annotation.rect[0], annotation.rect[2]);
        const y1 = Math.min(annotation.rect[1], annotation.rect[3]);
        const y2 = Math.max(annotation.rect[1], annotation.rect[3]);
        // Items whose baseline sits inside the rectangle and that overlap it
        // horizontally. Each is sliced to the overlapping part, so one PDF text
        // run holding "GitHub | Live Demo" still yields the right label per link.
        const hits = items
          .filter((it) => it.y >= y1 - 1.5 && it.y <= y2 + 1.5 && it.x < x2 && it.x + it.w > x1)
          .sort((a, b) => a.x - b.x);
        const text = hits.map((it) => sliceItem(it, x1, x2)).join("").replace(ZERO_WIDTH_OR_PUA, "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        // Strip separator bleed ("| Certificate", ": GitHub"); keep leading '/' in handles like '/in/name'.
        const label = text.replace(/^[\s|,:;•·▪●]+|[\s|,:;•·▪●]+$/g, "");
        if (!label) continue;
        const anchor = hits[0];
        // How many copies of this label sit to the LEFT of the link on its own
        // PDF line ("Certificate | Certificate" -> 0 and 1).
        const leftText = items
          .filter((it) => Math.abs(it.y - anchor.y) <= 2 && it.x < x1)
          .sort((a, b) => a.x - b.x)
          .map((it) => sliceItem(it, -Infinity, x1))
          .join("")
          .replace(ZERO_WIDTH_OR_PUA, "");
        const occurrence = locateLabel(leftText, label).length;
        const context = items
          .filter((it) => Math.abs(it.y - anchor.y) <= 2)
          .sort((a, b) => a.x - b.x)
          .map((it) => it.str)
          .join("")
          .replace(ZERO_WIDTH_OR_PUA, "")
          .replace(/\s+/g, " ")
          .trim();
        links.push({ label, text: label, context: context.slice(0, 500), occurrence, href, page: n, rect: annotation.rect.map((v) => Math.round(v * 100) / 100) });
      }
    }
    return links;
  } catch {
    // Links are an enhancement; never make a valid text-based resume upload
    // fail merely because a malformed annotation cannot be inspected.
    return [];
  } finally {
    await doc?.destroy?.().catch(() => {});
  }
}

function decodeEntities(s = "") {
  return String(s)
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function extractDocxLinks(html) {
  try {
    const normalizedHtml = String(html || "")
      .replace(/<t[dh]\b[^>]*>((?:(?!<\/?(?:p|li|h[1-6]|t[dh])\b)[\s\S])*?)<\/t[dh]>/gi, "<p>$1 | </p>")
      .replace(/<\/t[dh]>/gi, " | ")
      .replace(/<\/tr>/gi, "</p>");
    const links = [];
    const blockRe = /<(?:p|li|h[1-6])\b[^>]*>([\s\S]*?)<\/(?:p|li|h[1-6])>/gi;
    let blockMatch;
    while ((blockMatch = blockRe.exec(normalizedHtml))) {
      const blockHtml = blockMatch[1];
      if (!/<a\b/i.test(blockHtml)) continue;
      const context = baseClean(stripHtml(blockHtml)).replace(/\n+/g, " ").trim();
      const anchorRe = /<a\b[^>]*href=(["'])([\s\S]*?)\1[^>]*>([\s\S]*?)<\/a>/gi;
      let aMatch;
      while ((aMatch = anchorRe.exec(blockHtml))) {
        const rawHref = decodeEntities(aMatch[2]).trim();
        const href = normalizeHref(rawHref) || (isSafeHref(rawHref) ? rawHref : null);
        if (!href) continue;
        const label = baseClean(stripHtml(decodeEntities(aMatch[3]))).replace(/^[\s|]+|[\s|]+$/g, "").trim();
        if (!label) continue;
        const beforeText = baseClean(stripHtml(blockHtml.slice(0, aMatch.index)));
        const occurrence = locateLabel(beforeText, label).length;
        links.push({ label, text: label, context: context.slice(0, 500), occurrence, href, page: 1 });
      }
    }
    return links;
  } catch {
    return [];
  }
}

async function extractDocx(buf) {
  inspectZip(buf);
  const mammoth = require("mammoth");
  try {
    // HTML keeps list structure, so bullets survive (raw text drops them), and preserves <a href> hyperlinks.
    const { value } = await mammoth.convertToHtml({ buffer: buf });
    const text = stripHtml(value.replace(/<\/td>/gi, " | ").replace(/<\/tr>/gi, "</p>"));
    const links = extractDocxLinks(value);
    return { text, links };
  } catch {
    throw new UploadError(MSG.PARSE_FAILED, "parse_failed", 422);
  }
}

/**
 * @param {Buffer} buffer
 * @param {{fileName?: string}} meta
 * @returns {Promise<{text:string, format:"pdf"|"docx"}>}
 */
async function extractResumeText(buffer, { fileName = "" } = {}) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new UploadError("The uploaded file is empty.", "empty_file");
  if (buffer.length > LIMITS.MAX_UPLOAD_BYTES) throw new UploadError(`File is too large. The limit is ${Math.round(LIMITS.MAX_UPLOAD_BYTES / 1024 / 1024)} MB.`, "file_too_large", 413);

  const e = ext(fileName);
  const isPdfMagic = buffer.subarray(0, 1024).includes(Buffer.from("%PDF-"));
  const isZipMagic = buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50;

  let format;
  if (e === "pdf") {
    if (!isPdfMagic) throw new UploadError("This file is not a valid PDF.", "invalid_file");
    format = "pdf";
  } else if (e === "docx") {
    if (!isZipMagic) throw new UploadError("This file is not a valid DOCX document.", "invalid_file");
    format = "docx";
  } else if (e === "doc") {
    throw new UploadError("Old .doc files aren't supported. Save it as PDF or DOCX and upload again.", "unsupported_type", 415);
  } else {
    throw new UploadError("Only PDF and DOCX resumes are supported.", "unsupported_type", 415);
  }

  const raw = format === "pdf" ? await extractPdf(buffer) : await extractDocx(buffer);
  const text = baseClean(raw.text);
  if (text.length < LIMITS.MIN_RESUME_CHARS) {
    throw new UploadError(`${MSG.PARSE_FAILED} If your resume is a scanned image, upload a text-based PDF or paste the text instead.`, "parse_failed", 422);
  }
  return { text: text.slice(0, LIMITS.MAX_RESUME_CHARS), format, links: raw.links };
}

module.exports = { extractResumeText, extractPdfLinks, inspectZip, UploadError };

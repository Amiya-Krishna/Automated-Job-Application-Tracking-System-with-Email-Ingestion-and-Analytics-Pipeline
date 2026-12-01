// Vector artwork for the PDF contact line. Icons are drawn as filled vector
// paths (never as text/emoji/font glyphs), so ATS text extraction sees only the
// real contact text.
//
// Source: Bootstrap Icons v1.11.3 (https://icons.getbootstrap.com), MIT License,
// Copyright (c) 2019-2024 The Bootstrap Authors. All five marks live in the
// same 16x16 grid, which keeps size, weight and baseline alignment consistent.
// `github` is the official GitHub mark and `linkedin` is the official LinkedIn
// "in" square; `telephone-fill`, `envelope-fill`, and `globe` are the standard
// handset, envelope, and personal website globe glyphs. Paths were copied
// verbatim from the package's SVG files.
const { resolveContactLinks } = require("./linkBinding");

const VIEWBOX = 16;

const ICONS = {
  phone: {
    rule: "evenodd",
    d: "M1.885.511a1.745 1.745 0 0 1 2.61.163L6.29 2.98c.329.423.445.974.315 1.494l-.547 2.19a.68.68 0 0 0 .178.643l2.457 2.457a.68.68 0 0 0 .644.178l2.189-.547a1.75 1.75 0 0 1 1.494.315l2.306 1.794c.829.645.905 1.87.163 2.611l-1.034 1.034c-.74.74-1.846 1.065-2.877.702a18.6 18.6 0 0 1-7.01-4.42 18.6 18.6 0 0 1-4.42-7.009c-.362-1.03-.037-2.137.703-2.877z",
  },
  email: {
    rule: "nonzero",
    d: "M.05 3.555A2 2 0 0 1 2 2h12a2 2 0 0 1 1.95 1.555L8 8.414zM0 4.697v7.104l5.803-3.558zM6.761 8.83l-6.57 4.027A2 2 0 0 0 2 14h12a2 2 0 0 0 1.808-1.144l-6.57-4.027L8 9.586zm3.436-.586L16 11.801V4.697z",
  },
  linkedin: {
    rule: "nonzero",
    d: "M0 1.146C0 .513.526 0 1.175 0h13.65C15.474 0 16 .513 16 1.146v13.708c0 .633-.526 1.146-1.175 1.146H1.175C.526 16 0 15.487 0 14.854zm4.943 12.248V6.169H2.542v7.225zm-1.2-8.212c.837 0 1.358-.554 1.358-1.248-.015-.709-.52-1.248-1.342-1.248S2.4 3.226 2.4 3.934c0 .694.521 1.248 1.327 1.248zm4.908 8.212V9.359c0-.216.016-.432.08-.586.173-.431.568-.878 1.232-.878.869 0 1.216.662 1.216 1.634v3.865h2.401V9.25c0-2.22-1.184-3.252-2.764-3.252-1.274 0-1.845.7-2.165 1.193v.025h-.016l.016-.025V6.169h-2.4c.03.678 0 7.225 0 7.225z",
  },
  github: {
    rule: "nonzero",
    d: "M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8",
  },
  website: {
    rule: "evenodd",
    d: "M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8zm7.5-6.923c-.67.204-1.335.82-1.887 1.855A7.97 7.97 0 0 0 5.145 4H7.5V1.077zM4.09 4a9.267 9.267 0 0 1 .64-1.539 6.7 6.7 0 0 1 .597-.933A7.025 7.025 0 0 0 2.255 4H4.09zm-.582 3.5c.03-.877.138-1.718.312-2.5H1.674a6.958 6.958 0 0 0-.656 2.5h2.49zM4.847 5a12.5 12.5 0 0 0-.338 2.5H7.5V5H4.847zM8.5 5v2.5h2.99a12.495 12.495 0 0 0-.337-2.5H8.5zM4.51 8.5a12.5 12.5 0 0 0 .337 2.5H7.5V8.5H4.51zm3.99 0V11h2.653c.187-.765.306-1.608.338-2.5H8.5zM5.145 12c.138.386.295.744.468 1.068.552 1.035 1.218 1.65 1.887 1.855V12H5.145zm.182 2.472a6.696 6.696 0 0 1-.597-.933A9.268 9.268 0 0 1 4.09 12H2.255a7.024 7.024 0 0 0 3.072 2.472zM3.82 11a13.652 13.652 0 0 1-.312-2.5h-2.49c.062.89.291 1.733.656 2.5H3.82zm6.853 3.472A7.024 7.024 0 0 0 13.745 12H11.91a9.27 9.27 0 0 1-.64 1.539 6.688 6.688 0 0 1-.597.933zM8.5 12v2.923c.67-.204 1.335-.82 1.887-1.855.173-.324.33-.682.468-1.068H8.5zm3.68-1h2.146c.365-.767.594-1.61.656-2.5h-2.49a13.65 13.65 0 0 1-.312 2.5zm2.802-3.5a6.959 6.959 0 0 0-.656-2.5H12.18c.174.782.282 1.623.312 2.5h2.49zM11.27 2.461c.247.464.462.98.64 1.539h1.835a7.024 7.024 0 0 0-3.072-2.472c.218.284.418.598.597.933zM10.855 4a7.966 7.966 0 0 0-.468-1.068C9.835 1.897 9.17 1.282 8.5 1.077V4h2.355z",
  },
};

const NON_WEBSITE_HOSTS = new Set([
  "gitlab.com",
  "bitbucket.org",
  "leetcode.com",
  "hackerrank.com",
  "codeforces.com",
  "kaggle.com",
  "medium.com",
  "stackoverflow.com",
  "behance.net",
  "dribbble.com",
  "twitter.com",
  "x.com",
]);

function hostOf(href) {
  try {
    return new URL(href).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function matchesHost(host, domain) {
  return host === domain || host.endsWith(`.${domain}`);
}

/** Which icon (if any) a contact item gets. Decided from its type and resolved link(s). */
function iconTypeFor(item, linkInfo = null) {
  const info = linkInfo || resolveContactLinks(item);
  const resolvedHref =
    info?.mode === "whole"
      ? info.href
      : info?.mode === "spans"
        ? info.spans?.[0]?.href || null
        : null;

  if (item?.type === "phone" || /^tel:/i.test(item?.href || "") || /^tel:/i.test(resolvedHref || "")) {
    return "phone";
  }
  if (
    item?.type === "email" ||
    /^mailto:/i.test(item?.href || "") ||
    /^mailto:/i.test(resolvedHref || "")
  ) {
    return "email";
  }
  if (!resolvedHref) return null;

  const host = hostOf(resolvedHref);
  if (!host) return null;
  if (matchesHost(host, "linkedin.com")) return "linkedin";
  if (matchesHost(host, "github.com")) return "github";
  for (const other of NON_WEBSITE_HOSTS) {
    if (matchesHost(host, other)) return null;
  }
  return "website";
}

/** Draws icon `type` with its box's top-left at (x, y), `size` pt square. */
function drawContactIcon(doc, type, x, y, size, color) {
  const icon = ICONS[type];
  if (!icon) return;
  doc.save();
  doc.translate(x, y).scale(size / VIEWBOX);
  doc.path(icon.d).fillColor(color).fill(icon.rule);
  doc.restore();
}

/** Renders inline SVG artwork for HTML exports using the same shared vector paths. */
function svgContactIcon(type, { className = "contact-icon" } = {}) {
  const icon = ICONS[type];
  if (!icon) return "";
  return `<svg class="${className}" viewBox="0 0 ${VIEWBOX} ${VIEWBOX}" width="12" height="12" fill="currentColor" aria-hidden="true" focusable="false"><path fill-rule="${icon.rule}" d="${icon.d}"/></svg>`;
}

module.exports = { ICONS, iconTypeFor, drawContactIcon, svgContactIcon };

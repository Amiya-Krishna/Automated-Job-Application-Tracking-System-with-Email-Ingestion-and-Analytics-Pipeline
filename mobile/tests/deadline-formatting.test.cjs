/**
 * Mobile deadline-formatting regression tests.
 * Verifies deterministic UTC "DD Month YYYY" formatting independent of device locale
 * (including en-US), safe omission of missing/invalid/malformed deadlines, and that
 * all mobile screens displaying application deadlines share utils/format.ts.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, root } = require('./helpers/load-ts.cjs');

const format = loadTs(path.join(root, 'utils/format.ts'));
const readMobile = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

test('formatApplicationDeadline renders UTC "DD Month YYYY" deterministically even under en-US default locale', () => {
  const origToLocaleDateString = Date.prototype.toLocaleDateString;
  Date.prototype.toLocaleDateString = function (locales, options) {
    return origToLocaleDateString.call(this, locales ?? 'en-US', options);
  };

  try {
    assert.equal(format.formatApplicationDeadline('2026-12-20T00:00:00Z'), '20 December 2026');
    assert.equal(format.formatApplicationDeadline('2026-12-20T00:00:00.000Z'), '20 December 2026');
    assert.equal(format.formatApplicationDeadline('2026-12-20'), '20 December 2026');
    assert.equal(format.formatApplicationDeadline('2026-01-05T15:30:00Z'), '5 January 2026');
    assert.equal(format.formatApplicationDeadline('2027-02-01T23:59:59Z'), '1 February 2027');
    assert.equal(format.formatApplicationDeadline(new Date(Date.UTC(2026, 11, 20))), '20 December 2026');
    // Preserves UTC timezone semantics for offset timestamps
    assert.equal(format.formatApplicationDeadline('2026-12-20T00:00:00+05:30'), '19 December 2026');
  } finally {
    Date.prototype.toLocaleDateString = origToLocaleDateString;
  }
});

test('formatApplicationDeadline stays deterministic under non-English default locales too', () => {
  const origToLocaleDateString = Date.prototype.toLocaleDateString;
  Date.prototype.toLocaleDateString = function (locales, options) {
    return origToLocaleDateString.call(this, locales ?? 'de-DE', options);
  };

  try {
    assert.equal(format.formatApplicationDeadline('2026-12-20T00:00:00Z'), '20 December 2026');
  } finally {
    Date.prototype.toLocaleDateString = origToLocaleDateString;
  }
});

test('formatApplicationDeadline safely omits missing, malformed, numeric-only, or calendar-overflow values', () => {
  const invalidInputs = [
    null,
    undefined,
    '',
    '   ',
    'not-a-date',
    'null',
    'undefined',
    'Invalid Date',
    '123',
    '2026-02-31',
    '2026-02-31T00:00:00Z',
    '2026-13-01T00:00:00Z',
    '1899-01-01T00:00:00Z',
    '2101-01-01T00:00:00Z',
    Number.NaN,
    0,
    -1,
    true,
    false,
    {},
    [],
  ];

  for (const input of invalidInputs) {
    const out = format.formatApplicationDeadline(input);
    assert.equal(out, null, `Expected null for ${String(input)}, got ${String(out)}`);
  }

  // Unrelated formatDate helper remains intact
  assert.equal(format.formatDate(null), '—');
  assert.equal(format.formatDate('not-a-date'), '—');
});

test('all mobile user-facing deadline screens use shared formatApplicationDeadline and never leak raw invalid strings', () => {
  const screens = [
    'app/(drawer)/job-history.tsx',
    'app/job/[id].tsx',
    'app/account/gmail.tsx',
  ];

  for (const rel of screens) {
    const src = readMobile(rel);
    assert.match(src, /formatApplicationDeadline/, `${rel} must use shared formatApplicationDeadline`);
    assert.doesNotMatch(src, /toLocaleDateString/, `${rel} must not use locale-dependent toLocaleDateString for deadlines`);
    assert.doesNotMatch(src, /return String\(value\)/, `${rel} must not render raw malformed deadline strings`);
    assert.doesNotMatch(src, /month:\s*['"]short['"]/, `${rel} must not use short month names for deadlines`);
  }
});

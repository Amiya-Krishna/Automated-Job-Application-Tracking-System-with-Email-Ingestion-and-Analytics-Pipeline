const SECRET_URL_RE = /((?:postgres(?:ql)?|rediss?):\/\/[^:\s/]*:)([^@\s]+)(@)/gi;
const SENSITIVE_KEY_RE = /(password|passwd|secret|token|cookie|authorization|api[-_]?key|database_url|direct_url|redis_url|refresh_token)/i;

function redactSecrets(input) {
  if (input == null) return "";
  return String(input)
    .replace(SECRET_URL_RE, "$1***$3")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***");
}

function sanitizeFields(fields = {}) {
  const out = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    if (SENSITIVE_KEY_RE.test(key)) {
      out[key] = "[REDACTED]";
    } else if (typeof value === "string") {
      out[key] = redactSecrets(value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function logEvent(level, scope, event, fields = {}) {
  const entry = {
    ts: new Date().toISOString(),
    level,
    scope,
    event,
    ...sanitizeFields(fields),
  };
  const line = `[${scope}] ${JSON.stringify(entry)}`;
  const fn =
    level === "error"
      ? console.error
      : level === "warn"
        ? console.warn
        : console.info;
  fn(line);
}

module.exports = {
  logEvent,
  redactSecrets,
  sanitizeFields,
};

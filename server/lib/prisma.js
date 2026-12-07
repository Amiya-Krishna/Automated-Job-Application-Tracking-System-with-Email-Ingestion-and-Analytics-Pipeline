const { Pool } = require("pg");
const { PrismaPg } = require("@prisma/adapter-pg");
const { PrismaClient, Prisma } = require("../generated/prisma/client");
const { redactSecrets, logEvent } = require("../utils/structuredLog");

// Prisma returns BigInt columns (jobs.id, applications.id, match_scores.id,
// jobs.canonical_job_id, etc — anything modeled as `BigInt` in schema.prisma
// to avoid precision loss) as native JS BigInt. Neither JSON.stringify nor
// BullMQ's job-data serialization (which also calls JSON.stringify under
// the hood, e.g. matchQueue.add({ jobId })) know how to handle that —
// you'll see "Do not know how to serialize a BigInt" the moment one of
// these ids reaches a res.json(...) call or a queue payload. IDs in this
// app never approach Number.MAX_SAFE_INTEGER (2^53), so converting to a
// plain number here — once, globally, for every file that requires this
// module — is safe and keeps every existing ===/template-literal usage of
// an id working exactly like a normal number.
if (typeof BigInt.prototype.toJSON !== "function") {
  BigInt.prototype.toJSON = function () {
    return Number(this);
  };
}

const TRANSIENT_CODES = new Set([
  "P1001", // Can't reach database server
  "P1002", // Database server timed out
  "P1008", // Operations timed out
  "P1017", // Server has closed the connection
  "P2024", // Timed out fetching a new connection from the pool
  "P2028", // Transaction API error: Unable to start a transaction in the given time
  "ECONNRESET",
  "ETIMEDOUT",
  "EPIPE",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "10054",
  "WSAECONNRESET",
  "57P01",
  "57P02",
  "57P03",
  "08001",
  "08003",
  "08006",
]);

const TRANSIENT_MSG_RE =
  /can't reach database server|server has closed the connection|connection reset|forcibly closed by the remote host|unable to start a transaction in the given time|timed out fetching a new connection|connection terminated unexpectedly|socket hang up|10054|econnreset|etimedout/i;

function buildPoolSafeDatabaseUrl(rawUrl = process.env.DATABASE_URL, env = process.env) {
  if (!rawUrl || !/^postgres(?:ql)?:\/\//i.test(String(rawUrl).trim())) {
    return rawUrl || undefined;
  }
  try {
    const u = new URL(String(rawUrl).trim());
    const connLimit = String(Math.max(1, Number(env.PRISMA_CONNECTION_LIMIT) || 5));
    const poolTimeout = String(Math.max(5, Number(env.PRISMA_POOL_TIMEOUT) || 20));
    const connectTimeout = String(Math.max(5, Number(env.PRISMA_CONNECT_TIMEOUT) || 15));

    if (u.hostname.includes("-pooler.") && !u.searchParams.has("pgbouncer")) {
      u.searchParams.set("pgbouncer", "true");
    }
    if (!u.searchParams.has("connection_limit")) {
      u.searchParams.set("connection_limit", connLimit);
    }
    if (!u.searchParams.has("pool_timeout")) {
      u.searchParams.set("pool_timeout", poolTimeout);
    }
    if (!u.searchParams.has("connect_timeout")) {
      u.searchParams.set("connect_timeout", connectTimeout);
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

function extractErrorCode(err) {
  if (!err) return null;
  return err.code || err.errorCode || err?.meta?.code || err?.cause?.code || null;
}

function sanitizeDbError(err) {
  if (!err) return { code: null, name: "Error", message: "Unknown database error" };
  return {
    code: extractErrorCode(err),
    name: err.name || "Error",
    message: redactSecrets(err.message || String(err)).replace(/\s+/g, " ").trim().slice(0, 400),
  };
}

function isTransientDbError(err) {
  if (!err) return false;
  const code = String(extractErrorCode(err) || "").toUpperCase();
  if (code && TRANSIENT_CODES.has(code)) return true;
  const msg = String(err.message || "");
  return TRANSIENT_MSG_RE.test(msg);
}

function isReadOnlySql(sql) {
  const s = String(sql || "").trim();
  if (!/^(?:SELECT|WITH)\b/i.test(s)) return false;
  if (/\b(?:INSERT|UPDATE|DELETE|FOR\s+UPDATE)\b/i.test(s)) return false;
  return true;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withDbRetry(
  fn,
  {
    maxRetries = 2,
    baseDelayMs = 400,
    maxDelayMs = 4000,
    operation = "db_operation",
    shouldRetry = isTransientDbError,
    log = true,
  } = {},
) {
  let attempt = 0;
  while (true) {
    try {
      return await fn(attempt);
    } catch (err) {
      if (attempt >= maxRetries || !shouldRetry(err)) {
        throw err;
      }
      attempt += 1;
      const jitter = Math.floor(Math.random() * 150);
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1) + jitter);
      if (log) {
        const info = sanitizeDbError(err);
        logEvent("warn", "db-retry", operation, {
          attempt,
          maxRetries,
          delayMs,
          code: info.code,
          failureCategory: "transient_db_error",
          message: info.message,
        });
      }
      await sleep(delayMs);
    }
  }
}

const globalForPrisma = globalThis;

function buildPgPoolConfig(tunedUrl) {
  const isValidUrl = Boolean(tunedUrl && /^postgres(?:ql)?:\/\//i.test(tunedUrl));
  const connectionString = isValidUrl
    ? tunedUrl
    : "postgresql://invalid:invalid@127.0.0.1:1/invalid";

  let max = isValidUrl ? 5 : 1;
  let connectionTimeoutMillis = 15000;
  let idleTimeoutMillis = 30000;

  if (isValidUrl) {
    try {
      const parsed = new URL(tunedUrl);
      const limit = Number.parseInt(parsed.searchParams.get("connection_limit") || "", 10);
      if (Number.isFinite(limit) && limit > 0) max = limit;
      const connectTimeoutSec = Number.parseInt(
        parsed.searchParams.get("connect_timeout") || "",
        10
      );
      if (Number.isFinite(connectTimeoutSec) && connectTimeoutSec > 0) {
        connectionTimeoutMillis = connectTimeoutSec * 1000;
      }
      const poolTimeoutSec = Number.parseInt(
        parsed.searchParams.get("pool_timeout") || "",
        10
      );
      if (Number.isFinite(poolTimeoutSec) && poolTimeoutSec > 0) {
        idleTimeoutMillis = poolTimeoutSec * 1000;
      }
    } catch {
      // Keep safe defaults if URL parsing fails unexpectedly.
    }
  }

  return {
    connectionString,
    max,
    connectionTimeoutMillis,
    idleTimeoutMillis,
  };
}

function createPrismaClient() {
  const tunedUrl = buildPoolSafeDatabaseUrl(process.env.DATABASE_URL);
  const poolConfig = buildPgPoolConfig(tunedUrl);
  const pool = new Pool(poolConfig);

  pool.on("error", (err) => {
    const info = sanitizeDbError(err);
    logEvent("error", "prisma", "pool_error", info);
  });

  const adapter = new PrismaPg(pool, { disposeExternalPool: true });
  return new PrismaClient({
    adapter,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
}

const prisma = globalForPrisma.prisma || createPrismaClient();
globalForPrisma.prisma = prisma;

// Raw-SQL helper used across services/routes.
// Retries ONLY pure read-only SELECT queries on transient connection resets/timeouts
// so writes like non-idempotent INSERTs are never duplicated on retry.
async function query(sql, params = []) {
  const run = async () => {
    const rows = await prisma.$queryRawUnsafe(sql, ...params);
    return { rows };
  };
  if (isReadOnlySql(sql)) {
    return withDbRetry(run, { maxRetries: 2, baseDelayMs: 250, operation: "raw_select" });
  }
  return run();
}

async function connectWithRetry({ maxRetries = 3, baseDelayMs = 750, db = prisma } = {}) {
  return withDbRetry(
    async () => {
      if (typeof db.$connect === "function") {
        await db.$connect();
      }
    },
    { maxRetries, baseDelayMs, operation: "prisma_connect" },
  );
}

async function checkDatabaseHealth(db = prisma, { retry = true } = {}) {
  const start = Date.now();
  try {
    const exec = async () => {
      if (typeof db.$queryRaw === "function") {
        await db.$queryRaw`SELECT 1`;
      } else if (db.user && typeof db.user.count === "function") {
        await db.user.count();
      }
    };
    if (retry) {
      await withDbRetry(exec, { maxRetries: 1, baseDelayMs: 250, operation: "health_check", log: false });
    } else {
      await exec();
    }
    return { ok: true, latencyMs: Date.now() - start, code: null };
  } catch (err) {
    const info = sanitizeDbError(err);
    logEvent("error", "db-health", "check_failed", {
      latencyMs: Date.now() - start,
      code: info.code,
      message: info.message,
    });
    return { ok: false, latencyMs: Date.now() - start, code: info.code, error: info.message };
  }
}

async function disconnectPrisma(db = prisma) {
  try {
    if (db && typeof db.$disconnect === "function") {
      await db.$disconnect();
    }
  } catch (err) {
    const info = sanitizeDbError(err);
    logEvent("warn", "db", "disconnect_error", { code: info.code, message: info.message });
  }
}

module.exports = prisma;
module.exports.Prisma = Prisma;
module.exports.query = query;
module.exports.buildPoolSafeDatabaseUrl = buildPoolSafeDatabaseUrl;
module.exports.isTransientDbError = isTransientDbError;
module.exports.sanitizeDbError = sanitizeDbError;
module.exports.withDbRetry = withDbRetry;
module.exports.connectWithRetry = connectWithRetry;
module.exports.checkDatabaseHealth = checkDatabaseHealth;
module.exports.disconnectPrisma = disconnectPrisma;

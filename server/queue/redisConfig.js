const net = require("net");
const { Queue } = require("bullmq");
const IORedis = require("ioredis");
const { redactSecrets } = require("../utils/structuredLog");

const isTestEnv = Boolean(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === "test");

const DEFAULT_WORKER_REMOVE_ON_COMPLETE = Object.freeze({ count: 0 });
const DEFAULT_WORKER_REMOVE_ON_FAIL = Object.freeze({ count: -1 });
const DEFAULT_JOB_RETENTION_OPTIONS = Object.freeze({
  removeOnComplete: true,
  removeOnFail: false,
});

/**
 * BullMQ WorkerOptions.removeOnComplete / removeOnFail only accept KeepJobs objects
 * (`{ count }` or `{ age, count?, limit? }`), NOT booleans. Passing boolean `true`
 * triggers `RedisQueueBackend.getKeepJobs(undefined, true) -> true`, crashing
 * `moveToFinished-14.lua` (`attempt to index a non-table object(boolean) with key 'count'`).
 */
function normalizeKeepJobsOption(value, fallback = DEFAULT_WORKER_REMOVE_ON_COMPLETE) {
  const safeFallback =
    fallback && typeof fallback === "object" && !Array.isArray(fallback)
      ? { ...fallback }
      : { count: 0 };

  if (value === undefined || value === null) {
    return safeFallback;
  }
  if (typeof value === "boolean") {
    return { count: value ? 0 : -1 };
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? { count: Math.trunc(value) } : safeFallback;
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    const out = {};
    if (typeof value.count === "number" && Number.isFinite(value.count)) {
      out.count = Math.trunc(value.count);
    }
    if (typeof value.age === "number" && Number.isFinite(value.age)) {
      out.age = value.age;
    }
    if (typeof value.limit === "number" && Number.isFinite(value.limit)) {
      out.limit = Math.trunc(value.limit);
    }
    if (out.count !== undefined || out.age !== undefined) {
      return out;
    }
  }
  return safeFallback;
}

function buildWorkerRetentionOptions({
  removeOnComplete = DEFAULT_WORKER_REMOVE_ON_COMPLETE,
  removeOnFail = DEFAULT_WORKER_REMOVE_ON_FAIL,
} = {}) {
  return {
    removeOnComplete: normalizeKeepJobsOption(removeOnComplete, DEFAULT_WORKER_REMOVE_ON_COMPLETE),
    removeOnFail: normalizeKeepJobsOption(removeOnFail, DEFAULT_WORKER_REMOVE_ON_FAIL),
  };
}

function resolveRedisUrl(env = process.env) {
  const raw = typeof env.REDIS_URL === "string" ? env.REDIS_URL.trim() : "";
  if (raw) {
    return raw.replace(/^rediss?:\/\//i, (scheme) => scheme.toLowerCase());
  }
  const host = typeof env.REDIS_HOST === "string" ? env.REDIS_HOST.trim() : "";
  if (host) {
    const port = String(Number(env.REDIS_PORT) || 6379);
    const useTls = String(env.REDIS_TLS || "").toLowerCase() === "true";
    const scheme = useTls ? "rediss" : "redis";
    const user = typeof env.REDIS_USERNAME === "string" && env.REDIS_USERNAME.trim()
      ? encodeURIComponent(env.REDIS_USERNAME.trim())
      : "";
    const pass = typeof env.REDIS_PASSWORD === "string" && env.REDIS_PASSWORD
      ? encodeURIComponent(env.REDIS_PASSWORD)
      : "";
    const auth = pass ? `${user}:${pass}@` : "";
    return `${scheme}://${auth}${host}:${port}`;
  }
  return "redis://127.0.0.1:6379";
}

function isTlsRedisUrl(redisUrl, env = process.env) {
  return /^rediss:\/\//i.test(String(redisUrl || "")) || String(env.REDIS_TLS || "").toLowerCase() === "true";
}

function buildRedisOptions(redisUrl, overrides = {}, env = process.env) {
  const testMode = overrides.testMode ?? isTestEnv;
  const options = {
    maxRetriesPerRequest: null,
    lazyConnect: overrides.lazyConnect ?? testMode,
    enableOfflineQueue: overrides.enableOfflineQueue ?? false,
    retryStrategy: overrides.retryStrategy ?? (testMode ? () => null : (times) => Math.min(times * 1000, 15000)),
  };

  if (typeof overrides.connectTimeout === "number") {
    options.connectTimeout = overrides.connectTimeout;
  } else if (!testMode) {
    options.connectTimeout = 10000;
  }

  if (isTlsRedisUrl(redisUrl, env) || overrides.tls) {
    const tlsConfig = typeof overrides.tls === "object" && overrides.tls !== null ? { ...overrides.tls } : {};
    if (tlsConfig.rejectUnauthorized === undefined && String(env.REDIS_TLS_REJECT_UNAUTHORIZED || "").toLowerCase() === "false") {
      tlsConfig.rejectUnauthorized = false;
    }
    try {
      const parsed = new URL(redisUrl);
      if (parsed.hostname && !net.isIP(parsed.hostname) && !tlsConfig.servername) {
        tlsConfig.servername = parsed.hostname;
      }
    } catch {
      // Leave tlsConfig as-is if URL cannot be parsed.
    }
    options.tls = tlsConfig;
  }

  return options;
}

function attachRedisErrorLogger(client, { silent = isTestEnv } = {}) {
  let lastRedisErrAt = 0;
  client.on("error", (err) => {
    if (silent) return;
    const now = Date.now();
    if (now - lastRedisErrAt > 30000) {
      lastRedisErrAt = now;
      const safeMsg = redactSecrets(err?.code || err?.message || "unknown error");
      console.warn(`[redis] connection unavailable: ${safeMsg}`);
    }
  });
  return client;
}

function createRedisConnection(overrides = {}, env = process.env) {
  const redisUrl = resolveRedisUrl(env);
  const options = buildRedisOptions(redisUrl, overrides, env);
  const client = new IORedis(redisUrl, options);
  attachRedisErrorLogger(client, { silent: overrides.silent ?? isTestEnv });
  return client;
}

function createQueue(name, queueConnection, opts = {}) {
  const { defaultJobOptions, ...restOpts } = opts || {};
  const q = new Queue(name, {
    connection: queueConnection,
    ...restOpts,
    defaultJobOptions: {
      ...DEFAULT_JOB_RETENTION_OPTIONS,
      ...(defaultJobOptions || {}),
    },
  });
  q.on("error", () => {});
  return q;
}

async function closeQueues(queues = [], conn = null) {
  await Promise.allSettled(
    queues
      .filter((q) => q && typeof q.close === "function")
      .map((q) => q.close()),
  );
  if (conn && typeof conn.quit === "function") {
    await conn.quit().catch(() => {
      if (typeof conn.disconnect === "function") conn.disconnect();
    });
  }
}

module.exports = {
  isTestEnv,
  DEFAULT_WORKER_REMOVE_ON_COMPLETE,
  DEFAULT_WORKER_REMOVE_ON_FAIL,
  DEFAULT_JOB_RETENTION_OPTIONS,
  normalizeKeepJobsOption,
  buildWorkerRetentionOptions,
  resolveRedisUrl,
  isTlsRedisUrl,
  buildRedisOptions,
  attachRedisErrorLogger,
  createRedisConnection,
  createQueue,
  closeQueues,
};

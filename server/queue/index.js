const { Queue } = require("bullmq");
const IORedis = require("ioredis");

const isTestEnv = Boolean(process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === "test");

const connection = new IORedis(
  process.env.REDIS_URL || "redis://127.0.0.1:6379",
  {
    maxRetriesPerRequest: null,
    lazyConnect: isTestEnv,
    enableOfflineQueue: false,
    retryStrategy: isTestEnv ? () => null : (times) => Math.min(times * 1000, 15000),
  },
);

let lastRedisErrAt = 0;
connection.on("error", (err) => {
  if (isTestEnv) return;
  const now = Date.now();
  if (now - lastRedisErrAt > 30000) {
    lastRedisErrAt = now;
    console.warn(`[redis] connection unavailable: ${err.code || err.message}`);
  }
});

const ingestQueue = new Queue("ingest", { connection });
const dedupQueue = new Queue("dedup", { connection });
const matchQueue = new Queue("match", { connection });
const applyQueue = new Queue("apply", { connection });
const analyticsQueue = new Queue("analytics", { connection });
const scrapeQueue = new Queue("scrape", { connection });

for (const q of [ingestQueue, dedupQueue, matchQueue, applyQueue, analyticsQueue, scrapeQueue]) {
  q.on("error", () => {});
}

function isQueueReady(q) {
  if (!q) return false;
  // Stub queues in tests have no opts.connection -> treat as usable.
  const conn = q.opts?.connection;
  if (!conn) return true;
  return conn.status === "ready";
}

module.exports = {
  connection,
  ingestQueue,
  dedupQueue,
  matchQueue,
  applyQueue,
  analyticsQueue,
  scrapeQueue,
  isQueueReady,
};

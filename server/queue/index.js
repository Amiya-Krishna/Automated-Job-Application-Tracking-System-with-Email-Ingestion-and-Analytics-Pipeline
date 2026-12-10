const {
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
  createQueue: createQueueWithConnection,
  closeQueues,
} = require("./redisConfig");

const connection = createRedisConnection({ enableOfflineQueue: false });

function createQueue(name, queueConnection = connection, opts = {}) {
  return createQueueWithConnection(name, queueConnection, opts);
}

const ingestQueue = createQueue("ingest");
const dedupQueue = createQueue("dedup");
const matchQueue = createQueue("match");
const applyQueue = createQueue("apply");
const analyticsQueue = createQueue("analytics");
const scrapeQueue = createQueue("scrape");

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
  DEFAULT_WORKER_REMOVE_ON_COMPLETE,
  DEFAULT_WORKER_REMOVE_ON_FAIL,
  DEFAULT_JOB_RETENTION_OPTIONS,
  normalizeKeepJobsOption,
  buildWorkerRetentionOptions,
  resolveRedisUrl,
  isTlsRedisUrl,
  buildRedisOptions,
  createRedisConnection,
  createQueue,
  closeQueues,
};

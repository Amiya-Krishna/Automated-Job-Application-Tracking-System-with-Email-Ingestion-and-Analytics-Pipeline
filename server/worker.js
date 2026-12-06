// Runs the BullMQ workers as a separate process from the API server
// (`npm run worker`), so a Playwright crash or a slow scrape never takes
// the REST API down with it.
require("./config/loadEnv").loadEnv();

const prisma = require("./lib/prisma");
const { connectWithRetry, withDbRetry, sanitizeDbError, disconnectPrisma } = prisma;
const { seedJobSources } = require("./services/seedSources");
const { connection } = require("./queue");

connectWithRetry({ maxRetries: 3, baseDelayMs: 750 })
  .then(() => withDbRetry(() => seedJobSources(), { maxRetries: 2, operation: "worker_seed_job_sources" }))
  .then(() => console.log("job_sources seeded"))
  .catch((err) => {
    const info = sanitizeDbError(err);
    console.error(`[worker-boot] job_sources seed failed code=${info.code || "unknown"} message=${info.message}`);
  });

const workers = [
  require("./workers/ingestWorker"),
  require("./workers/matchWorker"),
  require("./workers/applyWorker"),
  require("./workers/analyticsWorker"),
  require("./workers/scrapeWorker"),
];

console.log("Workers started: ingest, match, apply, analytics, scrape");

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, async () => {
    await Promise.allSettled(workers.map((w) => (typeof w?.close === "function" ? w.close() : Promise.resolve())));
    if (connection && typeof connection.quit === "function") {
      await connection.quit().catch(() => {});
    }
    await disconnectPrisma();
    process.exit(0);
  });
}

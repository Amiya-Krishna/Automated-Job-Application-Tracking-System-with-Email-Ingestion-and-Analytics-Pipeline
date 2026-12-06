// migrate.js
const { Client } = require("pg");
const fs = require("fs");
const { redactSecrets } = require("./utils/structuredLog");
require("./config/loadEnv").loadEnv();

const client = new Client({
  // Prefer a direct non-pooled PostgreSQL URL for DDL migrations when available.
  connectionString: process.env.DIRECT_URL || process.env.DATABASE_URL,
});

async function run() {
  try {
    await client.connect();

    const sql = fs.readFileSync("./db/schema.sql", "utf-8");

    await client.query(sql);

    console.log("Migration done ✅");
  } catch (err) {
    console.error("Migration failed ❌", err?.code || "", redactSecrets(err?.message || err));
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}

run();

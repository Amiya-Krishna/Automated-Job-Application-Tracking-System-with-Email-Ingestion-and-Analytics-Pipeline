const { Client, Pool } = require("pg");

function createClientEndTracker(client) {
  let ended = Boolean(client._ended);
  const endPromise = ended
    ? Promise.resolve()
    : new Promise((resolve) => {
        client.once("end", () => {
          ended = true;
          resolve();
        });
      });

  return {
    async waitForEnd() {
      if (client.connection?._connecting && !ended) {
        await endPromise;
      }
    },
  };
}

function trackPoolClients(pool) {
  const trackedClients = new Set();
  pool.on("connect", (client) => {
    const entry = {
      client,
      ended: client._ended
        ? Promise.resolve()
        : new Promise((resolve) => client.once("end", resolve)),
    };
    trackedClients.add(entry);
    entry.ended.finally(() => trackedClients.delete(entry));
  });
  return trackedClients;
}

async function closePoolAndWait(pool, trackedClients) {
  if (!pool) return;
  try {
    if (!pool.ending && !pool.ended) {
      await pool.end();
    }
  } finally {
    // pg-pool's pool.end() resolves before idle clients finish closing their sockets;
    // wait until every pooled pg.Client emits 'end' before dropping the database.
    while (trackedClients.size > 0) {
      await Promise.all([...trackedClients].map((entry) => entry.ended));
    }
  }
}

/**
 * Creates a throwaway PostgreSQL database and tracked pg.Pool for integration tests,
 * and guarantees all pooled clients finish closing before DROP DATABASE runs.
 */
async function openScratchDatabase(pgUrl, prefix) {
  const adminClient = new Client({ connectionString: pgUrl });
  const adminTracker = createClientEndTracker(adminClient);
  const dbName = `${prefix}_${process.pid}_${Date.now()}`;
  let pool = null;
  let trackedClients = new Set();
  let dbCreated = false;

  try {
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE ${dbName}`);
    dbCreated = true;

    const u = new URL(pgUrl);
    u.pathname = `/${dbName}`;
    pool = new Pool({ connectionString: u.toString() });
    trackedClients = trackPoolClients(pool);

    return {
      dbName,
      pool,
      adminClient,
      async close() {
        try {
          await closePoolAndWait(pool, trackedClients);
          if (dbCreated) {
            await adminClient.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
            dbCreated = false;
          }
        } finally {
          try {
            if (!adminClient._ended) {
              await adminClient.end();
            }
          } finally {
            await adminTracker.waitForEnd();
          }
        }
      },
    };
  } catch (err) {
    try {
      await closePoolAndWait(pool, trackedClients);
      if (dbCreated) {
        await adminClient.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      }
    } catch {
      // Preserve the original setup error.
    } finally {
      try {
        if (adminClient.connection?._connecting && !adminClient._ended) {
          await adminClient.end();
        }
      } catch {
        // Ignore secondary teardown error during failed setup.
      }
      await adminTracker.waitForEnd().catch(() => {});
    }
    throw err;
  }
}

module.exports = {
  trackPoolClients,
  closePoolAndWait,
  openScratchDatabase,
};

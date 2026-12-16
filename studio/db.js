"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { SCHEMA_VERSION, STATEMENTS } = require("./schema");

class DatabaseUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.status = 503;
  }
}

function databaseUrl(env) {
  return String(env.DATABASE_URL || env.POSTGRES_URL || "").trim();
}

// One database handle per process: Neon over HTTPS in production,
// PGlite (embedded Postgres) on this computer and in tests.
const handles = new Map();

async function openDatabase(env) {
  const url = databaseUrl(env);
  if (url) {
    const { neon } = require("@neondatabase/serverless");
    const sql = neon(url);
    return { kind: "neon", query: (text, params = []) => sql.query(text, params) };
  }
  if (env.VERCEL) {
    throw new DatabaseUnavailableError("The Studio database isn't connected yet. Add Neon to this Vercel project (Storage → Neon), then redeploy.");
  }
  let PGlite;
  try {
    ({ PGlite } = await import("@electric-sql/pglite"));
  } catch {
    throw new DatabaseUnavailableError("No DATABASE_URL is set and the local database package isn't installed (npm install).");
  }
  const memory = env.STUDIO_DB_MEMORY === "1";
  const dataDir = memory ? undefined : path.join(__dirname, "..", ".studio-data", "pg");
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  const db = dataDir ? new PGlite(dataDir) : new PGlite();
  return { kind: memory ? "pglite-memory" : "pglite", query: async (text, params = []) => (await db.query(text, params)).rows, close: () => db.close() };
}

// Tables whose rows must survive every upgrade (checked before and after, and copied before the upgrade).
const PROTECTED_TABLES = ["settings", "suppliers", "supplier_products", "supplier_variants", "product_costs", "selected_products", "assets", "designs",
  "design_collections", "collection_designs", "design_licenses", "customized_products", "mockups", "retail_prices", "shopify_mappings", "supplier_templates",
  "approvals", "workflow_runs", "workflow_items", "placement_profiles", "market_comps", "product_offers", "mockup_assets", "mockup_templates", "mockup_jobs", "mockup_renders",
  "personalization_templates", "personalization_assignments", "personalization_products", "personalizations", "personalization_events",
  "customer_files", "personalization_proofs", "personalization_bulk", "quote_requests", "outbox", "orders", "supplier_orders", "order_events"];

async function tableNames(db) {
  return new Set((await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()", [])).map((r) => r.table_name));
}
async function rowCounts(db, names) {
  const counts = {};
  for (const table of PROTECTED_TABLES) if (names.has(table)) counts[table] = Number((await db.query(`SELECT count(*)::int AS n FROM ${table}`, []))[0].n);
  return counts;
}

// Before upgrading an existing database, every protected table is copied to studio_backup_v<old>_<table> (once per
// version) and row counts are compared after the upgrade. The result is kept in settings.migration_log.
async function migrate(db) {
  const before = await tableNames(db);
  let current = null;
  if (before.has("settings")) {
    const row = (await db.query("SELECT value FROM settings WHERE key = 'schema_version'", []))[0];
    current = row ? Number(row.value) : null;
  }
  const upgrading = current !== null && current < SCHEMA_VERSION;
  let backup = null;
  if (upgrading) {
    const countsBefore = await rowCounts(db, before);
    const tables = [];
    for (const table of PROTECTED_TABLES) {
      if (!before.has(table)) continue;
      const copy = `studio_backup_v${current}_${table}`;
      try { await db.query(`CREATE TABLE IF NOT EXISTS ${copy} AS TABLE ${table}`, []); } catch (error) {
        // Another server instance may be creating the same copy at the same moment.
        if (!/already exists/i.test(error.message)) throw error;
      }
      tables.push(copy);
    }
    const copies = await tableNames(db);
    const copied = {};
    for (const table of Object.keys(countsBefore)) copied[table] = Number((await db.query(`SELECT count(*)::int AS n FROM studio_backup_v${current}_${table}`, []))[0].n);
    const complete = Object.keys(countsBefore).every((t) => copies.has(`studio_backup_v${current}_${t}`) && copied[t] >= countsBefore[t]);
    if (!complete) throw new Error("Database backup before the upgrade was incomplete; the upgrade was not applied.");
    backup = { tables, countsBefore };
  }
  for (const statement of STATEMENTS) await db.query(statement);
  if (upgrading) {
    const countsAfter = await rowCounts(db, await tableNames(db));
    const preserved = Object.entries(backup.countsBefore).every(([t, n]) => (countsAfter[t] ?? -1) >= n);
    const log = { from: current, to: SCHEMA_VERSION, at: new Date().toISOString(), backupTables: backup.tables, countsBefore: backup.countsBefore, countsAfter, preserved };
    await db.query(`INSERT INTO settings (key, value) VALUES ('migration_log', $1::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify(log)]);
  }
  await db.query(
    `INSERT INTO settings (key, value) VALUES ('schema_version', $1::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
    [JSON.stringify(SCHEMA_VERSION)]
  );
}

// What kind of failure a database error is, without its text: safe to show publicly and to compare across
// deploys. The full (redacted) message goes to the server log only.
function describeDbError(error) {
  const source = error?.sourceError || error?.cause;
  const text = `${error?.message || ""} ${source?.message || ""} ${source?.code || ""} ${error?.code || ""}`;
  const code = /^[0-9A-Z]{5}$/.test(String(error?.code || "")) ? error.code : null;
  const reason =
    /isn't connected yet|No DATABASE_URL/i.test(text) ? "not_configured"
      : code === "28P01" || code === "28000" || /password authentication failed|authentication failed|invalid password|role .* does not exist/i.test(text) ? "auth_failed"
        : /quota|data transfer limit|compute time|exceeded/i.test(text) ? "quota_exceeded"
          : /endpoint .*(disabled|suspended|not found|does not exist)|project .*(disabled|suspended|not found|deleted)|branch .*(not found|deleted)|database .* does not exist/i.test(text) || code === "3D000" ? "endpoint_unavailable"
            : code === "53300" || /too many connections|remaining connection slots/i.test(text) ? "too_many_connections"
              : /timeout|timed out|ETIMEDOUT|aborted/i.test(text) ? "timeout"
                : /fetch failed|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|network|socket|TLS|certificate/i.test(text) ? "network"
                  : code && /^(42|23|22)/.test(code) ? "query_failed"
                    : "unknown";
  return { reason, code, stage: error?.dbStage || null, status: Number(source?.status || error?.status) || null };
}

async function getDatabase(env = process.env) {
  const key = databaseUrl(env) || (env.STUDIO_DB_MEMORY === "1" ? `memory:${env.STUDIO_DB_INSTANCE || "default"}` : "local");
  if (!handles.has(key)) {
    const ready = (async () => {
      let stage = "connect";
      try {
        const db = await openDatabase(env);
        await db.query("SELECT 1", []);
        stage = "upgrade";
        await migrate(db);
        return db;
      } catch (error) {
        if (error && typeof error === "object") error.dbStage = stage;
        throw error;
      }
    })();
    handles.set(key, ready);
    ready.catch(() => handles.delete(key));
  }
  return handles.get(key);
}

async function closeAll() {
  for (const ready of handles.values()) {
    const db = await ready.catch(() => null);
    if (db?.close) await db.close();
  }
  handles.clear();
}

module.exports = { getDatabase, closeAll, DatabaseUnavailableError, databaseUrl, migrate, describeDbError, PROTECTED_TABLES };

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
  "customer_files", "personalization_proofs", "personalization_bulk", "quote_requests", "outbox"];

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

async function getDatabase(env = process.env) {
  const key = databaseUrl(env) || (env.STUDIO_DB_MEMORY === "1" ? `memory:${env.STUDIO_DB_INSTANCE || "default"}` : "local");
  if (!handles.has(key)) {
    const ready = (async () => {
      const db = await openDatabase(env);
      await migrate(db);
      return db;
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

module.exports = { getDatabase, closeAll, DatabaseUnavailableError, databaseUrl, migrate, PROTECTED_TABLES };

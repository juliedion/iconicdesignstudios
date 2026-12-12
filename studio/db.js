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

async function migrate(db) {
  for (const statement of STATEMENTS) await db.query(statement);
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

module.exports = { getDatabase, closeAll, DatabaseUnavailableError, databaseUrl };

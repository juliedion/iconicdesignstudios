"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { describeDbError } = require("./studio/db");
const { redact } = require("./studio/redact");

test("database errors are classified without exposing their text", () => {
  const e = (message, extra = {}) => Object.assign(new Error(message), extra);
  assert.equal(describeDbError(e("password authentication failed for user 'neondb_owner'", { code: "28P01" })).reason, "auth_failed");
  assert.equal(describeDbError(e("Your account or project has exceeded the compute time quota. Upgrade your plan to increase limits.", { code: "XX000" })).reason, "quota_exceeded");
  assert.equal(describeDbError(e("The endpoint has been disabled. Enable it using Neon API and retry.", { code: "XX000" })).reason, "endpoint_unavailable");
  assert.equal(describeDbError(e("Error connecting to database: fetch failed", { sourceError: e("getaddrinfo ENOTFOUND ep-x.neon.tech") })).reason, "network");
  assert.equal(describeDbError(e("too many connections", { code: "53300" })).reason, "too_many_connections");
  assert.equal(describeDbError(e("The operation was aborted due to timeout")).reason, "timeout");
  assert.equal(describeDbError(e("relation \"x\" does not exist", { code: "42P01", dbStage: "upgrade" })).stage, "upgrade");
  assert.deepEqual(Object.keys(describeDbError(e("x"))).sort(), ["code", "reason", "stage", "status"], "no message is returned");
});

test("connection strings are scrubbed from logs", () => {
  const out = redact("failed: postgresql://neondb_owner:npg_Secret123@ep-cool-1.us-east-2.aws.neon.tech/neondb?sslmode=require");
  assert.ok(!/npg_Secret123|neondb_owner/.test(out), out);
});

test("start-up upgrade can run again on a database holding every asset kind", async () => {
  const crypto = require("node:crypto");
  const { getDatabase, migrate } = require("./studio/db");
  const { createRepo } = require("./studio/repo");
  const db = await getDatabase({ STUDIO_DB_MEMORY: "1", STUDIO_DB_INSTANCE: crypto.randomUUID() });
  const repo = createRepo(db);
  for (const kind of ["mockup_base", "mockup_render", "thumbnail", "license_proof", "upload"]) {
    await repo.createAsset({ kind, storage: "local", key: `studio/${kind}/x.png`, url: `/api/studio/files/studio/${kind}/x.png`, contentType: "image/png" });
  }
  await migrate(db); // every cold start runs this; it must never reject existing rows
  await migrate(db);
  const n = (await db.query("SELECT count(*)::int AS n FROM assets", []))[0].n;
  assert.equal(n, 5, "no rows changed");
});

test("each check constraint is defined once in the start-up statements", () => {
  const { STATEMENTS } = require("./studio/schema");
  const names = STATEMENTS.join("\n").match(/ADD CONSTRAINT (\w+)/g) || [];
  assert.equal(new Set(names).size, names.length, `duplicates: ${names}`);
});

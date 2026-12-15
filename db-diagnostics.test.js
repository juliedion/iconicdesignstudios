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

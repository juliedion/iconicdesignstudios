"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { STATEMENTS, SCHEMA_VERSION } = require("./studio/schema");
const { migrate } = require("./studio/db");

test("upgrading an existing database backs up every table first and keeps every record", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  const db = { query: async (text, params = []) => (await pg.query(text, params)).rows };
  // A version-5 database (everything before the Product Library statements) with real rows.
  const v6Start = STATEMENTS.findIndex((s) => s.includes("suppliers_kind_check"));
  for (const s of STATEMENTS.slice(0, v6Start)) await db.query(s);
  await db.query("INSERT INTO settings (key, value) VALUES ('schema_version', '5'::jsonb)");
  const product = (await db.query("INSERT INTO supplier_products (supplier_id, external_id, name) VALUES ('yoycol', '901', 'Tee') RETURNING id"))[0];
  await db.query("INSERT INTO selected_products (supplier_product_id) VALUES ($1)", [product.id]);
  await db.query("INSERT INTO designs (code, name, kind, status) VALUES ('IDS-000001', 'Anchor', 'artwork', 'approved')");
  await db.query("INSERT INTO design_licenses (name, commercial_use, pod_allowed) VALUES ('Bundle', true, true)");
  await db.query("INSERT INTO design_collections (name) VALUES ('Coastal')");
  await db.query("INSERT INTO customized_products (code, name, supplier_product_id) VALUES ('ICP-000001', 'Anchor Tee', $1)", [product.id]);

  await migrate(db);
  const log = (await db.query("SELECT value FROM settings WHERE key = 'migration_log'"))[0].value;
  assert.equal(log.from, 5);
  assert.equal(log.to, SCHEMA_VERSION);
  assert.equal(log.preserved, true);
  for (const t of ["designs", "design_licenses", "design_collections", "suppliers", "supplier_products", "customized_products"]) {
    assert.ok(log.backupTables.includes(`studio_backup_v5_${t}`), t);
    assert.equal(log.countsAfter[t], log.countsBefore[t], t);
  }
  assert.equal(Number((await db.query("SELECT count(*) n FROM studio_backup_v5_designs"))[0].n), 1);
  assert.equal((await db.query("SELECT in_library FROM supplier_products WHERE id = $1", [product.id]))[0].in_library, true, "selected Yoycol products join the library");
  assert.equal((await db.query("SELECT value FROM settings WHERE key = 'schema_version'"))[0].value, SCHEMA_VERSION);

  // Running again (another server instance, or the next cold start) changes nothing and takes no new backup.
  await migrate(db);
  assert.equal((await db.query("SELECT value FROM settings WHERE key = 'migration_log'"))[0].value.at, log.at);
  await pg.close();
});

test("a brand-new database needs no backup", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const pg = new PGlite();
  const db = { query: async (text, params = []) => (await pg.query(text, params)).rows };
  await migrate(db);
  assert.equal((await db.query("SELECT count(*) n FROM settings WHERE key = 'migration_log'"))[0].n, 0);
  await pg.close();
});

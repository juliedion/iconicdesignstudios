"use strict";

// Design Library helpers that run in the browser: ZIP reading (no upload of the ZIP itself: each image inside is
// read straight from your disk), CSV / Excel spreadsheet parsing, and matching spreadsheet rows to files.

(function () {
  const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml" };
  const extOf = (name) => (String(name).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || "";
  const baseName = (path) => String(path).split(/[\\/]/).pop();
  const stem = (path) => baseName(path).replace(/\.[a-z0-9]+$/i, "").trim().toLowerCase();

  // ---------- ZIP ----------
  async function bytes(file, start, end) { return new DataView(await file.slice(start, end).arrayBuffer()); }

  // Lists a ZIP's entries by reading only its directory, so large archives don't have to fit in memory.
  async function zipEntries(file) {
    const tailSize = Math.min(file.size, 65557);
    const tail = await bytes(file, file.size - tailSize, file.size);
    let eocd = -1;
    for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error(`${file.name} isn't a readable ZIP file.`);
    let count = tail.getUint16(eocd + 10, true);
    let cdSize = tail.getUint32(eocd + 12, true);
    let cdOffset = tail.getUint32(eocd + 16, true);
    if (cdOffset === 0xffffffff || count === 0xffff) {
      // ZIP64 (archives over 4 GB or with 65,535+ files).
      const locator = eocd - 20;
      if (locator < 0 || tail.getUint32(locator, true) !== 0x07064b50) throw new Error(`${file.name}: unsupported ZIP format.`);
      const recordOffset = Number(tail.getBigUint64(locator + 8, true));
      const record = await bytes(file, recordOffset, recordOffset + 56);
      count = Number(record.getBigUint64(32, true));
      cdSize = Number(record.getBigUint64(40, true));
      cdOffset = Number(record.getBigUint64(48, true));
    }
    const cd = await bytes(file, cdOffset, cdOffset + cdSize);
    const decoder = new TextDecoder();
    const entries = [];
    let p = 0;
    for (let n = 0; n < count && p + 46 <= cd.byteLength; n++) {
      if (cd.getUint32(p, true) !== 0x02014b50) break;
      const flags = cd.getUint16(p + 8, true);
      const method = cd.getUint16(p + 10, true);
      let compSize = cd.getUint32(p + 20, true);
      let size = cd.getUint32(p + 24, true);
      const nameLen = cd.getUint16(p + 28, true);
      const extraLen = cd.getUint16(p + 30, true);
      const commentLen = cd.getUint16(p + 32, true);
      let offset = cd.getUint32(p + 42, true);
      const name = decoder.decode(new Uint8Array(cd.buffer, cd.byteOffset + p + 46, nameLen));
      // ZIP64 extra field carries the real sizes / offset.
      let e = p + 46 + nameLen;
      const extraEnd = e + extraLen;
      while (e + 4 <= extraEnd) {
        const id = cd.getUint16(e, true);
        const len = cd.getUint16(e + 2, true);
        if (id === 0x0001) {
          let q = e + 4;
          if (size === 0xffffffff) { size = Number(cd.getBigUint64(q, true)); q += 8; }
          if (compSize === 0xffffffff) { compSize = Number(cd.getBigUint64(q, true)); q += 8; }
          if (offset === 0xffffffff) { offset = Number(cd.getBigUint64(q, true)); }
        }
        e += 4 + len;
      }
      p += 46 + nameLen + extraLen + commentLen;
      if (name.endsWith("/") || /(^|\/)(__MACOSX|\.)/.test(name)) continue;
      entries.push({ path: name, name: baseName(name), size, compSize, method, offset, encrypted: Boolean(flags & 1) });
    }
    return entries;
  }

  async function zipEntryBlob(file, entry, type = "") {
    if (entry.encrypted) throw new Error("Password-protected files aren't supported.");
    const header = await bytes(file, entry.offset, entry.offset + 30);
    if (header.getUint32(0, true) !== 0x04034b50) throw new Error("Damaged ZIP entry.");
    const start = entry.offset + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    const data = file.slice(start, start + entry.compSize);
    if (entry.method === 0) return new Blob([data], { type });
    if (entry.method !== 8) throw new Error("Unsupported compression.");
    const inflated = await new Response(data.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob();
    return new Blob([inflated], { type });
  }

  // Expands dropped files: images pass through; ZIPs become their images (with folder path kept for tags);
  // CSV / Excel files become a manifest. Returns { images: [{ file, path }], sheets: [File], skipped: [names] }.
  async function expand(files) {
    const images = [];
    const sheets = [];
    const skipped = [];
    for (const file of files) {
      const ext = extOf(file.name);
      if (IMAGE_TYPES[ext]) { images.push({ file, path: file.webkitRelativePath || file.name }); continue; }
      if (["csv", "tsv", "xlsx", "txt"].includes(ext)) { sheets.push(file); continue; }
      if (ext === "zip") {
        for (const entry of await zipEntries(file)) {
          const entryExt = extOf(entry.name);
          if (IMAGE_TYPES[entryExt]) {
            images.push({ path: `${file.name.replace(/\.zip$/i, "")}/${entry.path}`, size: entry.size, load: async () => new File([await zipEntryBlob(file, entry, IMAGE_TYPES[entryExt])], entry.name, { type: IMAGE_TYPES[entryExt] }) });
          } else if (["csv", "tsv", "xlsx"].includes(entryExt)) {
            sheets.push(new File([await zipEntryBlob(file, entry)], entry.name));
          } else skipped.push(entry.path);
        }
        continue;
      }
      skipped.push(file.name);
    }
    return { images, sheets, skipped };
  }

  // ---------- spreadsheets ----------
  function parseDelimited(text) {
    const firstLine = text.split(/\r?\n/, 1)[0] || "";
    const delimiter = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
    const rows = [];
    let row = [];
    let cell = "";
    let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === "\"" && text[i + 1] === "\"") { cell += "\""; i++; } else if (c === "\"") quoted = false; else cell += c;
      } else if (c === "\"") quoted = true;
      else if (c === delimiter) { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); rows.push(row); row = []; cell = "";
      } else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter((r) => r.some((v) => String(v).trim()));
  }

  async function parseXlsx(file) {
    const entries = await zipEntries(file);
    const read = async (path) => {
      const entry = entries.find((e) => e.path === path);
      return entry ? new DOMParser().parseFromString(await (await zipEntryBlob(file, entry)).text(), "application/xml") : null;
    };
    const strings = [...((await read("xl/sharedStrings.xml"))?.getElementsByTagName("si") || [])].map((si) => [...si.getElementsByTagName("t")].map((t) => t.textContent).join(""));
    const sheetPath = entries.find((e) => /^xl\/worksheets\/sheet1\.xml$/.test(e.path))?.path || entries.find((e) => /^xl\/worksheets\/.*\.xml$/.test(e.path))?.path;
    const sheet = sheetPath ? await read(sheetPath) : null;
    if (!sheet) throw new Error(`${file.name}: no worksheet found.`);
    const colIndex = (ref) => [...ref.replace(/\d+/g, "")].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    const rows = [];
    for (const r of sheet.getElementsByTagName("row")) {
      const row = [];
      for (const c of r.getElementsByTagName("c")) {
        const type = c.getAttribute("t");
        const v = c.getElementsByTagName("v")[0]?.textContent ?? "";
        const value = type === "s" ? strings[Number(v)] ?? "" : type === "inlineStr" ? [...c.getElementsByTagName("t")].map((t) => t.textContent).join("") : v;
        row[colIndex(c.getAttribute("r") || "A")] = value;
      }
      rows.push(Array.from(row, (v) => v ?? ""));
    }
    return rows.filter((r) => r.some((v) => String(v).trim()));
  }

  // Reads a CSV / TSV / Excel file into objects keyed by normalized header ("File name" → file_name).
  async function readSheet(file) {
    const rows = extOf(file.name) === "xlsx" ? await parseXlsx(file) : parseDelimited((await file.text()).replace(/^﻿/, ""));
    if (rows.length < 2) return [];
    const header = rows[0].map((h) => String(h).trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""));
    return rows.slice(1).map((r) => Object.fromEntries(header.map((key, i) => [key, String(r[i] ?? "").trim()]).filter(([key]) => key)));
  }

  const pick = (row, ...keys) => { for (const k of keys) if (row[k]) return row[k]; return ""; };
  const list = (value) => String(value || "").split(/[,;|]/).map((v) => v.trim()).filter(Boolean);

  // Matches manifest rows to images by file name (with or without extension, case-insensitive).
  function matchRows(images, rows) {
    const byStem = new Map();
    for (const row of rows) {
      const file = pick(row, "file", "filename", "file_name", "image", "image_file");
      if (file) byStem.set(stem(file), row);
    }
    const used = new Set();
    for (const image of images) {
      const row = byStem.get(stem(image.path));
      if (row) { image.row = row; used.add(row); }
    }
    return { unmatchedRows: rows.filter((r) => pick(r, "file", "filename", "file_name", "image", "image_file") && !used.has(r)), codeRows: rows.filter((r) => pick(r, "code", "design_code") && !pick(r, "file", "filename", "file_name", "image", "image_file")) };
  }

  // Design fields from a manifest row.
  function rowFields(row = {}) {
    return {
      name: pick(row, "name", "title"),
      tags: list(pick(row, "tags", "keywords")),
      source: pick(row, "source"),
      license: pick(row, "license", "license_name"),
      collection: pick(row, "collection"),
      attributes: { themes: list(pick(row, "themes", "theme")), recipients: list(pick(row, "recipients", "recipient")), interests: list(pick(row, "interests", "interest")), occasions: list(pick(row, "occasions", "occasion")) }
    };
  }

  // Tags from folder names inside a ZIP ("Coastal/Anchors/anchor-1.png" → coastal, anchors).
  function folderTags(path) {
    return String(path).split("/").slice(0, -1).flatMap((part) => part.toLowerCase().split(/[^a-z0-9]+/)).filter((w) => w.length > 2 && !/^\d+$/.test(w)).slice(-4);
  }

  // A spreadsheet template with every supported column.
  function templateCsv() {
    return "file,name,tags,source,license,collection,themes,recipients,interests,occasions,pattern,pattern_settings,motif\n" +
      "anchor-monogram.png,Anchor Monogram,\"anchor, monogram, for-tote\",licensed,Coastal Bundle 2026,Coastal Club,\"Coastal, Monogram\",Mom,Boating,Summer,,,\n" +
      ",Navy Gingham,\"gingham, for-pillow\",original,,Coastal Club,,,,,gingham,\"background=#FFFFFF; color=#1B3F66; size=22\",\n" +
      ",Anchor Toss,\"for-tumbler\",original,,Coastal Club,,,,,repeat,\"layout=half-drop; spacing=150; motifSize=90; background=#FBF8F3\",anchor-monogram.png\n";
  }

  // ---------- Patterns from a spreadsheet ----------
  // A row with a "pattern" column (and no file) creates a pattern: a Pattern maker type (pinstripe,
  // stripes, gingham, tartan…) or "repeat" for repeat artwork, whose "motif" is a file in the same drop
  // or a library design code. Settings come from "pattern_settings": JSON or "key=value; key=value".
  const REPEAT_WORDS = new Set(["repeat", "motif", "repeat artwork", "repeat_artwork", "toss"]);
  function parseSettings(text) {
    const raw = String(text || "").trim();
    if (!raw) return {};
    if (raw.startsWith("{")) {
      try { const value = JSON.parse(raw); if (value && typeof value === "object" && !Array.isArray(value)) return value; } catch { /* fall through */ }
      throw new Error("pattern_settings isn't valid JSON.");
    }
    const out = {};
    for (const part of raw.split(/[;\n]/)) {
      const at = part.search(/[=:]/);
      if (at < 1) continue;
      const key = part.slice(0, at).trim();
      const value = part.slice(at + 1).trim();
      out[key] = /^(true|yes)$/i.test(value) ? true : /^(false|no)$/i.test(value) ? false : value !== "" && Number.isFinite(Number(value)) ? Number(value) : value;
    }
    return out;
  }
  function patternFields(row = {}) {
    const type = pick(row, "pattern", "pattern_type").trim().toLowerCase();
    if (!type || pick(row, "file", "filename", "file_name", "image", "image_file")) return null;
    const repeat = REPEAT_WORDS.has(type);
    return { ...rowFields(row), patternType: repeat ? "motif" : type, params: parseSettings(pick(row, "pattern_settings", "settings")), motif: repeat ? pick(row, "motif", "motif_file", "artwork") : "" };
  }

  // ---------- Planned pairings ----------
  // Designs tagged "for-tote", "for-mug"… carry the products they were planned for. When applying them,
  // each planned type is matched to one chosen product, and only the planned pairs are built.
  const PLAN_HINTS = {
    tote: [/tote/i], "cosmetic-bag": [/cosmetic|makeup|make-up|zipper pouch/i], pouch: [/pouch|cosmetic/i],
    sweatshirt: [/sweatshirt|crewneck|crew neck/i, /hood/i], hoodie: [/hoodie|hooded/i], tshirt: [/t-?shirt|\btee\b/i],
    tumbler: [/tumbler/i], mug: [/\bmug\b/i, /travel/i], pillow: [/pillow|cushion/i], blanket: [/blanket/i, /pillow/i],
    travel: [/toiletry|travel (bag|pouch|case)|wash bag|dopp/i], phone: [/phone|iphone|samsung/i], notebook: [/notebook|journal|diary/i]
  };
  const plannedKeys = (tags = []) => [...new Set(tags.map((t) => String(t).toLowerCase().trim()).filter((t) => t.startsWith("for-") && t.length > 4).map((t) => t.slice(4)))];
  function guessProduct(key, products = []) {
    const [match, not] = PLAN_HINTS[key] || [new RegExp(key.replace(/[^a-z0-9]+/g, "[^a-z0-9]*"), "i")];
    const hit = products.find((p) => match.test(p.name || "") && !(not && not.test(p.name || "")));
    return hit ? hit.supplierProductId : null;
  }
  // Keeps the pairs whose design was planned for the product type mapped to that product.
  function plannedPairs(pairs, designTags, mapping) {
    return pairs.filter((pair) => plannedKeys(designTags[pair.designId] || []).some((key) => mapping[key] && Number(mapping[key]) === Number(pair.productId)));
  }

  window.StudioLibrary = { zipEntries, zipEntryBlob, expand, readSheet, matchRows, rowFields, folderTags, templateCsv, stem, parseSettings, patternFields, plannedKeys, guessProduct, plannedPairs };
})();

"use strict";

// Store policies. Every policy moves draft → approved → sent:
//   • drafts (edited text) are saved in the Studio and never leave it on their own;
//   • the owner approves each policy individually (approval is tied to that exact text: editing it again
//     returns it to draft);
//   • only an approved policy can be sent to Shopify, one at a time, on confirm:true, and what's sent is the
//     stored approved text.
// Business details are optional (no LLC, EIN or registered name needed). The privacy policy is never edited
// through the API: Shopify manages it, and the owner pastes the approved additions in Shopify admin.
// Needs read/write_legal_policies (API 2026-10: ShopPolicy and shopPolicyUpdate).

const crypto = require("crypto");
const shopify = require("./shopify-admin");
const drafts = require("./policy-drafts");

const DETAILS_SETTING = "policy_details";
const DRAFTS_SETTING = "policy_drafts";
const SCOPES = ["read_legal_policies", "write_legal_policies"];
const EDITABLE = new Set([...Object.keys(drafts.DRAFTS), drafts.PRIVACY_ADDITIONS.type]);

const fail = (status, message) => Object.assign(new Error(message), { status });
const hash = (text) => crypto.createHash("sha256").update(String(text).trim()).digest("hex").slice(0, 16);
const clean = (body) => String(body || "").slice(0, 60000)
  .replace(/<script[\s\S]*?<\/script>/gi, "")
  .replace(/<(iframe|object|embed|style)[\s\S]*?<\/\1>/gi, "")
  .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
  .replace(/(href|src)\s*=\s*(["']?)\s*javascript:[^"'\s>]*\2/gi, "$1=\"#\"");

async function missingScopes(env, fetchImpl) {
  const check = await shopify.connectionCheck(env, fetchImpl);
  return SCOPES.filter((scope) => !shopify.hasScope(check.grantedScopes, scope));
}

async function currentPolicies(env, fetchImpl) {
  const data = await shopify.graphql(env, fetchImpl, "query { shop { shopPolicies { id type title body url updatedAt } } }");
  return data.shop.shopPolicies || [];
}

async function getDetails(repo) {
  return { ...(await repo.getSetting(DETAILS_SETTING, {})) };
}

async function saveDetails(repo, body) {
  const details = {};
  for (const key of Object.keys(drafts.DETAILS)) {
    const value = String(body?.[key] || "").trim().slice(0, 300);
    if (value) details[key] = value;
  }
  await repo.setSetting(DETAILS_SETTING, details);
  return details;
}

async function getStored(repo) {
  return { ...(await repo.getSetting(DRAFTS_SETTING, {})) };
}

function template(type, details) {
  const source = type === drafts.PRIVACY_ADDITIONS.type ? drafts.PRIVACY_ADDITIONS : drafts.DRAFTS[type];
  return drafts.fill(source.body, details);
}

// The text the owner is working on: their saved edit, or the template filled with their details.
function currentText(type, stored, details) {
  return stored[type]?.body ?? template(type, details);
}

function stateOf(type, stored, details, live) {
  const entry = stored[type] || {};
  const text = currentText(type, stored, details);
  const approved = Boolean(entry.approvedHash && entry.approvedHash === hash(text));
  const inShopify = live ? Boolean(String(live.body || "").trim()) : null;
  // Shopify may reformat HTML on save, so a successful send of this exact text also counts.
  const sent = Boolean(live && inShopify && (String(live.body).trim() === text.trim() || entry.sentHash === hash(text)));
  return {
    text, edited: entry.body !== undefined, savedAt: entry.savedAt || null,
    approved, approvedAt: approved ? entry.approvedAt : null,
    status: sent ? "sent" : approved ? "approved" : "draft",
    placeholders: drafts.placeholders(text)
  };
}

async function overview(env, fetchImpl, repo) {
  const [details, stored] = await Promise.all([getDetails(repo), getStored(repo)]);
  let missing = [];
  let current = [];
  let error = null;
  try {
    missing = await missingScopes(env, fetchImpl);
    if (!missing.includes("read_legal_policies")) current = await currentPolicies(env, fetchImpl);
  } catch (e) { error = e.message; }
  const byType = new Map(current.map((policy) => [policy.type, policy]));
  const policies = Object.entries(drafts.DRAFTS).map(([type, draft]) => {
    const live = byType.get(type);
    const state = stateOf(type, stored, details, live);
    return {
      type, title: draft.title, draft: state.text, edited: state.edited, savedAt: state.savedAt,
      status: state.status, approvedAt: state.approvedAt, placeholders: state.placeholders,
      shopify: live ? { exists: Boolean(String(live.body || "").trim()), url: live.url || null, updatedAt: live.updatedAt || null, matchesDraft: state.status === "sent" } : null
    };
  });
  const privacy = byType.get("PRIVACY_POLICY");
  const additions = stateOf(drafts.PRIVACY_ADDITIONS.type, stored, details, null);
  return {
    missingPermissions: missing, error, details, detailFields: drafts.DETAILS, supportEmail: drafts.SUPPORT_EMAIL, policies,
    privacy: {
      exists: Boolean(privacy && String(privacy.body || "").trim()), url: privacy?.url || null, gaps: drafts.PRIVACY_GAPS,
      additions: { type: drafts.PRIVACY_ADDITIONS.type, title: drafts.PRIVACY_ADDITIONS.title, draft: additions.text, edited: additions.edited, status: additions.approved ? "approved" : "draft", approvedAt: additions.approvedAt, includedInShopify: Boolean(privacy && additions.approved && String(privacy.body || "").includes(additions.text.trim().slice(0, 120))) }
    },
    legalNotice: "Not needed for now: a legal notice (\"imprint\") is required mainly for stores selling into the EU, Switzerland and similar markets. You ship only within the US."
  };
}

// Saves an edited draft in the Studio. Saving changed text clears that policy's approval.
async function saveDraft(repo, type, body) {
  if (!EDITABLE.has(type)) throw fail(400, "Unknown policy type.");
  const text = clean(body);
  if (!text.trim()) throw fail(400, "The policy is empty.");
  const stored = await getStored(repo);
  const previous = stored[type] || {};
  stored[type] = { ...previous, body: text, savedAt: new Date().toISOString() };
  if (previous.approvedHash && previous.approvedHash !== hash(text)) { delete stored[type].approvedHash; delete stored[type].approvedAt; }
  await repo.setSetting(DRAFTS_SETTING, stored);
  return stored[type];
}

// Goes back to the template (filled with the current details). Clears the approval.
async function resetDraft(repo, type) {
  if (!EDITABLE.has(type)) throw fail(400, "Unknown policy type.");
  const stored = await getStored(repo);
  delete stored[type];
  await repo.setSetting(DRAFTS_SETTING, stored);
}

// Approves (or withdraws approval of) the exact text currently in the Studio for one policy.
async function setApproval(repo, type, approved) {
  if (!EDITABLE.has(type)) throw fail(400, "Unknown policy type.");
  const [details, stored] = await Promise.all([getDetails(repo), getStored(repo)]);
  const text = currentText(type, stored, details);
  if (approved) {
    const left = drafts.placeholders(text);
    if (left.length) throw fail(400, `Fill in or remove ${left.join(", ")} first.`);
    stored[type] = { ...(stored[type] || {}), body: text, approvedHash: hash(text), approvedAt: new Date().toISOString() };
  } else if (stored[type]) {
    delete stored[type].approvedHash;
    delete stored[type].approvedAt;
  }
  await repo.setSetting(DRAFTS_SETTING, stored);
  if (approved) await repo.logApproval("store_policy", type, "approve_policy_text", "approved", null, { hash: hash(text) });
  return stateOf(type, stored, details, null);
}

// Sends one approved policy to Shopify. What's sent is the stored approved text, never anything else.
async function applyPolicy(env, fetchImpl, repo, { type, confirm }) {
  if (confirm !== true) throw fail(400, "Confirm sending this policy to Shopify.");
  if (!drafts.DRAFTS[type]) throw fail(400, "Unknown policy type.");
  const [details, stored] = await Promise.all([getDetails(repo), getStored(repo)]);
  const state = stateOf(type, stored, details, null);
  if (!state.approved) throw fail(400, "Approve this policy in the Studio before sending it to Shopify.");
  if (state.placeholders.length) throw fail(400, `Fill in or remove ${state.placeholders.join(", ")} first.`);
  const missing = await missingScopes(env, fetchImpl);
  if (missing.length) throw fail(403, `The Shopify app needs ${missing.join(" and ")} to update policies.`);
  const data = await shopify.graphql(env, fetchImpl, `mutation($policy: ShopPolicyInput!) {
    shopPolicyUpdate(shopPolicy: $policy) { shopPolicy { id type title url updatedAt } userErrors { field message } }
  }`, { policy: { type, body: state.text } });
  const out = data.shopPolicyUpdate;
  if (out.userErrors?.length) throw fail(400, `Shopify: ${out.userErrors.map((e) => e.message).join("; ")}`);
  stored[type] = { ...(stored[type] || {}), sentAt: new Date().toISOString(), sentHash: hash(state.text) };
  await repo.setSetting(DRAFTS_SETTING, stored);
  await repo.logApproval("shopify_policy", type, "update_policy", "approved", null, { url: out.shopPolicy?.url || null });
  return out.shopPolicy;
}

module.exports = { SCOPES, DETAILS_SETTING, DRAFTS_SETTING, overview, saveDetails, saveDraft, resetDraft, setApproval, applyPolicy, currentPolicies, hash };

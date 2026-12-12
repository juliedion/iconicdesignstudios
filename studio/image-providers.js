"use strict";

// Pluggable AI image providers. None is active by default: a provider is usable only
// when its API key is set AND it's enabled in Studio → Settings. Every generation is
// priced first and requires the owner's confirmation of that price.
//
// To add a provider: implement { id, label, envKey, quote(env, input, fetch), generate(env, input, fetch) }
// and add it to PROVIDERS. generate() returns { images: [{ url, width, height, hasAlpha }], meta }.

const ideogram = require("./ideogram");

class ProviderError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const SIZES = { "1x1": [1024, 1024], "4x5": [1024, 1280], "3x4": [960, 1280], "2x3": [896, 1344], "5x4": [1280, 1024], "4x3": [1280, 960], "3x2": [1344, 896], "9x16": [768, 1344], "16x9": [1344, 768] };
const count = (input) => Math.min(4, Math.max(1, Number.parseInt(input.count, 10) || 1));
const promptOf = (input) => {
  const prompt = String(input.prompt || "").trim();
  if (prompt.length < 3 || prompt.length > 1500) throw new ProviderError(400, "Describe the design in 3 to 1,500 characters.");
  return `${prompt}\n\nOriginal artwork for premium apparel and home goods, clean professional composition, modern readable typography if lettering is present. No brush script, paint swashes, clip art, logos, trademarks or watermarks.`;
};

const PROVIDERS = {
  ideogram: {
    id: "ideogram",
    label: "Ideogram 3.0",
    envKey: "IDEOGRAM_API_KEY",
    strengths: "Accurate lettering, transparent PNGs. Exact free price quotes.",
    async quote(env, input, fetchImpl) {
      const q = await ideogram.quote(env, input, fetchImpl);
      return { usd: q.usd, qualifier: q.qualifier, count: q.count, transparent: q.mode === "transparent" };
    },
    async generate(env, input, fetchImpl) {
      const result = await ideogram.generate(env, input, fetchImpl);
      return {
        images: result.images.filter((i) => i.safe && i.url).map((i) => {
          const [width, height] = String(i.resolution).split("x").map(Number);
          return { url: i.url, width, height, hasAlpha: result.mode === "transparent" };
        }),
        skipped: result.images.filter((i) => !i.safe || !i.url).length,
        meta: { generationId: result.generationId, prompt: result.prompt }
      };
    }
  },

  recraft: {
    id: "recraft",
    label: "Recraft",
    envKey: "RECRAFT_API_KEY",
    strengths: "Design-oriented illustration; vector models produce SVG. Price is an estimate (no quote API).",
    async quote(env, input) {
      // Published list prices: ~$0.04 per raster image, ~$0.08 per vector image.
      const n = count(input);
      return { usd: n * (input.vector ? 0.08 : 0.04), qualifier: "estimate", count: n, transparent: false };
    },
    async generate(env, input, fetchImpl) {
      const key = String(env.RECRAFT_API_KEY || "").trim();
      if (!key) throw new ProviderError(503, "RECRAFT_API_KEY is not set.");
      const [w, h] = SIZES[input.aspectRatio] || SIZES["1x1"];
      const response = await fetchImpl("https://external.api.recraft.ai/v1/images/generations", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: promptOf(input), model: String(env.RECRAFT_MODEL || "recraftv3"), style: input.vector ? "vector_illustration" : "digital_illustration", size: `${w}x${h}`, n: count(input), response_format: "url" }),
        signal: AbortSignal.timeout(120000)
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new ProviderError(response.status === 401 ? 502 : 502, `Recraft: ${payload?.message || payload?.error || `HTTP ${response.status}`}`);
      return { images: (payload.data || []).filter((d) => d.url).map((d) => ({ url: d.url, width: w, height: h, hasAlpha: false })), skipped: 0, meta: { model: env.RECRAFT_MODEL || "recraftv3" } };
    }
  },

  flux: {
    id: "flux",
    label: "FLUX (Black Forest Labs)",
    envKey: "BFL_API_KEY",
    strengths: "Photographic and illustrative raster images. Price is an estimate (~$0.04/image).",
    async quote(env, input) {
      const n = count(input);
      return { usd: n * 0.04, qualifier: "estimate", count: n, transparent: false };
    },
    async generate(env, input, fetchImpl, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
      const key = String(env.BFL_API_KEY || "").trim();
      if (!key) throw new ProviderError(503, "BFL_API_KEY is not set.");
      const [width, height] = SIZES[input.aspectRatio] || SIZES["1x1"];
      const images = [];
      for (let i = 0; i < count(input); i++) {
        const submit = await fetchImpl(`https://api.bfl.ai/v1/${String(env.BFL_MODEL || "flux-pro-1.1")}`, {
          method: "POST", headers: { "x-key": key, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ prompt: promptOf(input), width, height, output_format: "png" }), signal: AbortSignal.timeout(60000)
        });
        const job = await submit.json().catch(() => ({}));
        if (!submit.ok || !job.polling_url) throw new ProviderError(502, `FLUX: ${job?.detail || `HTTP ${submit.status}`}`);
        for (let attempt = 0; attempt < 60; attempt++) {
          await sleep(1500);
          const poll = await (await fetchImpl(job.polling_url, { headers: { "x-key": key, Accept: "application/json" } })).json().catch(() => ({}));
          if (poll.status === "Ready" && poll.result?.sample) { images.push({ url: poll.result.sample, width, height, hasAlpha: false }); break; }
          if (["Error", "Failed", "Content Moderated", "Request Moderated"].includes(poll.status)) throw new ProviderError(502, `FLUX: ${poll.status}`);
        }
      }
      return { images, skipped: 0, meta: { model: env.BFL_MODEL || "flux-pro-1.1" } };
    }
  }
};

async function providerSettings(repo) {
  const saved = await repo.getSetting("image_providers", {});
  return { enabled: saved?.enabled || {}, defaultProvider: saved?.defaultProvider || null };
}

async function listProviders(env, repo) {
  const settings = await providerSettings(repo);
  return Object.values(PROVIDERS).map((p) => ({
    id: p.id, label: p.label, envKey: p.envKey, strengths: p.strengths,
    keyPresent: Boolean(String(env[p.envKey] || "").trim()),
    enabled: settings.enabled[p.id] === true,
    active: Boolean(String(env[p.envKey] || "").trim()) && settings.enabled[p.id] === true,
    isDefault: settings.defaultProvider === p.id
  }));
}

// Resolves a usable provider or explains what's missing. Never throws for "no provider": returns null.
async function resolveProvider(env, repo, requested) {
  const list = await listProviders(env, repo);
  const active = list.filter((p) => p.active);
  const pick = (requested && active.find((p) => p.id === requested)) || active.find((p) => p.isDefault) || active[0] || null;
  return pick ? PROVIDERS[pick.id] : null;
}

module.exports = { PROVIDERS, listProviders, resolveProvider, providerSettings, ProviderError };

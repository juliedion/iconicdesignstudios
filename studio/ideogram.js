"use strict";

// Ideogram 3.0 image generation (https://developer.ideogram.ai).
// - Transparent PNGs: POST /v2/image/generate/ideogram-3-transparent (JSON)
// - Standard images:  POST /v2/image/generate/ideogram-3 (multipart form)
// Every generation is preceded by a free dry_run price quote that the user confirms.

const BASE_URL = "https://api.ideogram.ai";
const ENDPOINTS = {
  transparent: "/v2/image/generate/ideogram-3-transparent",
  standard: "/v2/image/generate/ideogram-3"
};
const ASPECT_RATIOS = ["1x1", "4x5", "5x4", "3x4", "4x3", "2x3", "3x2", "9x16", "16x9", "1x2", "2x1"];
const SPEEDS = ["turbo", "default", "quality"];

// Design standards applied to every request.
const STANDARDS_SUFFIX = "Original artwork for premium apparel and home goods. Clean professional composition, crisp edges, " +
  "modern readable typography if any lettering is present, centered on its own.";
const DEFAULT_NEGATIVE = "brush script lettering, paint swashes, paint splatter, grunge, distressed textures, generic clip art, " +
  "logos, brand names, trademarks, copyrighted characters, celebrities, watermark, signature, mockup, t-shirt, model, frame, border";

class IdeogramError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readKey(env) {
  return String(env.IDEOGRAM_API_KEY || "").trim();
}

function validate(input = {}) {
  const prompt = String(input.prompt || "").trim();
  if (prompt.length < 3 || prompt.length > 1500) throw new IdeogramError(400, "Describe the design in 3 to 1,500 characters.");
  const mode = input.transparent === false ? "standard" : "transparent";
  const aspectRatio = ASPECT_RATIOS.includes(input.aspectRatio) ? input.aspectRatio : "1x1";
  const speed = SPEEDS.includes(input.speed) ? input.speed : "default";
  const count = Math.min(4, Math.max(1, Number.parseInt(input.count, 10) || 1));
  const extraNegative = String(input.negativePrompt || "").trim().slice(0, 500);
  return {
    mode,
    body: {
      prompt: `${prompt}\n\n${STANDARDS_SUFFIX}`,
      negative_prompt: [DEFAULT_NEGATIVE, extraNegative].filter(Boolean).join(", "),
      aspect_ratio: aspectRatio,
      rendering_speed: speed,
      num_images: count,
      magic_prompt: input.magicPrompt === "on" ? "on" : "off"
    },
    summary: { prompt, mode, aspectRatio, speed, count }
  };
}

async function callIdeogram(env, fetchImpl, mode, body, { dryRun = false } = {}) {
  const key = readKey(env);
  if (!key) throw new IdeogramError(503, "Ideogram isn't connected yet. Add IDEOGRAM_API_KEY in Vercel (and to .env for local use).");
  const url = `${BASE_URL}${ENDPOINTS[mode]}${dryRun ? "?dry_run=true" : ""}`;
  let request;
  if (mode === "transparent") {
    request = { method: "POST", headers: { "Api-Key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) };
  } else {
    const form = new FormData();
    for (const [name, value] of Object.entries(body)) form.append(name, String(value));
    request = { method: "POST", headers: { "Api-Key": key }, body: form };
  }
  let response;
  try {
    response = await fetchImpl(url, { ...request, signal: AbortSignal.timeout(dryRun ? 20000 : 120000) });
  } catch {
    throw new IdeogramError(502, "Ideogram could not be reached. Please try again.");
  }
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const messages = {
      401: "Ideogram rejected the API key.",
      402: "Your Ideogram account needs more credit before generating.",
      422: "Ideogram's safety check declined that prompt. Try rewording it.",
      429: "Ideogram is busy or a limit was reached. Try again shortly."
    };
    throw new IdeogramError(response.status === 401 || response.status === 402 ? 402 : 502, messages[response.status] || payload.error || `Ideogram request failed (HTTP ${response.status}).`);
  }
  return payload;
}

async function quote(env, input, fetchImpl = fetch) {
  const { mode, body, summary } = validate(input);
  const result = await callIdeogram(env, fetchImpl, mode, body, { dryRun: true });
  if (result.object !== "price_quote" || !Number.isFinite(Number(result.usd_micros))) {
    throw new IdeogramError(502, "Ideogram did not return a price quote.");
  }
  return {
    ...summary,
    usd: Number(result.usd_micros) / 1e6,
    upperBoundUsd: result.upper_bound_usd_micros ? Number(result.upper_bound_usd_micros) / 1e6 : null,
    qualifier: result.qualifier || "exact",
    billingIdentifier: result.billing_identifier || null
  };
}

async function generate(env, input, fetchImpl = fetch) {
  const { mode, body, summary } = validate(input);
  const result = await callIdeogram(env, fetchImpl, mode, body);
  const images = (result.data || []).map((image) => ({
    url: image.url || "",
    resolution: image.resolution || "",
    seed: image.seed,
    safe: image.is_image_safe !== false,
    finalPrompt: image.prompt || ""
  }));
  return { ...summary, generationId: result.generation_id || null, images };
}

module.exports = { quote, generate, validate, readKey, IdeogramError, ASPECT_RATIOS, SPEEDS, DEFAULT_NEGATIVE };

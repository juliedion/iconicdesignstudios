"use strict";

// Trend research via the Perplexity Agent API (POST /v1/agent).
// Research only: Perplexity never generates artwork here.

const BASE_URL = "https://api.perplexity.ai";
const PRESETS = { quick: "fast", deep: "medium" };

class ResearchError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function buildPrompt(topic, focus) {
  return [
    `Research current consumer demand and design trends for custom, made-to-order merchandise in this niche: "${topic}".`,
    focus ? `Focus especially on: ${focus}.` : "",
    "Audience: a US boutique selling original apparel, accessories and home goods, mostly to women buying for themselves or as gifts.",
    "Answer with these sections, concise bullet points each:",
    "1. Trending design themes and motifs",
    "2. Typography and layout styles that are working now (avoid recommending brush-script or paint-swash lettering)",
    "3. Popular color palettes (include hex codes where you can)",
    "4. Pattern ideas suitable for all-over print",
    "5. Gift-buying audiences and occasions",
    "6. Seasonal timing",
    "7. Saturation / competition notes",
    "8. Trademark or copyright cautions for this niche",
    "Clearly label each claim as VERIFIED (supported by a cited source) or ESTIMATE (your inference).",
    "Never invent sales figures. If no data exists, say so."
  ].filter(Boolean).join("\n");
}

function extract(payload) {
  const output = Array.isArray(payload?.output) ? payload.output : [];
  const answer = output
    .filter((item) => item.type === "message")
    .flatMap((item) => item.content || [])
    .filter((part) => part.type === "output_text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("")
    .trim();
  const seen = new Set();
  const sources = [];
  for (const item of output) {
    if (item.type !== "search_results" || !Array.isArray(item.results)) continue;
    for (const result of item.results) {
      if (!result.url || seen.has(result.url)) continue;
      seen.add(result.url);
      sources.push({ id: result.id ?? sources.length + 1, url: result.url, title: result.title || result.url, date: result.date || result.last_updated || null });
    }
  }
  return { answer, sources };
}

async function research(env, { topic, focus, depth = "quick" }, fetchImpl = fetch) {
  const key = String(env.PERPLEXITY_API_KEY || "").trim();
  if (!key) throw new ResearchError(503, "Perplexity isn't connected to the Studio yet. Add PERPLEXITY_API_KEY in Vercel (and .env for local use).");
  const cleanTopic = String(topic || "").trim();
  if (cleanTopic.length < 3 || cleanTopic.length > 200) throw new ResearchError(400, "Enter a research topic of 3 to 200 characters.");
  const preset = PRESETS[depth] || PRESETS.quick;
  let response;
  try {
    response = await fetchImpl(`${BASE_URL}/v1/agent`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        preset,
        stream: false,
        input: [{ type: "message", role: "user", content: buildPrompt(cleanTopic, String(focus || "").trim().slice(0, 300)) }]
      }),
      signal: AbortSignal.timeout(depth === "deep" ? 280000 : 120000)
    });
  } catch {
    throw new ResearchError(502, "Perplexity could not be reached or took too long. Try again.");
  }
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }
  if (!response.ok) {
    const message = payload?.error?.message || payload?.error || `Perplexity request failed (HTTP ${response.status}).`;
    throw new ResearchError(response.status === 401 ? 502 : response.status === 429 ? 429 : 502, `Perplexity: ${message}`);
  }
  const { answer, sources } = extract(payload);
  if (!answer) throw new ResearchError(502, "Perplexity returned an empty answer.");
  return { topic: cleanTopic, preset, answer, sources, usage: payload.usage || null };
}

module.exports = { research, extract, buildPrompt, ResearchError };

/**
 * WearKora Instagram caption helper.
 * Uses Grok/xAI when configured; otherwise deterministic brand captions.
 */

const fs = require("fs");
const path = require("path");
const CONFIG = require("../../../config");
const logger = require("../../logging/logger");

function loadBrand() {
  const brandPath = path.resolve(CONFIG.ROOT_DIR, "config/wearkora-brand.json");
  try {
    return JSON.parse(fs.readFileSync(brandPath, "utf8"));
  } catch {
    return {
      brand: "Wear Kora",
      domain: "wearkora.in",
      website: "https://wearkora.in",
      defaultHashtags: ["#WearKora"]
    };
  }
}

function fallbackCaption({ kind = "content", productHint = "" } = {}) {
  const brand = loadBrand();
  const tags = (brand.defaultHashtags || ["#WearKora"]).join(" ");
  const hint = productHint ? ` ${productHint.trim()}` : "";
  if (kind === "worn" || kind === "worn_fit") {
    return `Fit check.${hint}\n\n${brand.brand} — ${brand.website || brand.domain}\n${tags}`;
  }
  if (kind === "video" || kind === "reel") {
    return `Motion drop.${hint}\n\nShop ${brand.brand}: ${brand.website || brand.domain}\n${tags}`;
  }
  return `${brand.brand}.${hint}\n\n${brand.website || brand.domain}\n${tags}`;
}

async function callGrokCaption(prompt) {
  const apiKey = CONFIG.XAI_API_KEY || process.env.XAI_API_KEY || "";
  if (!apiKey) return null;

  const baseUrl = (CONFIG.XAI_BASE_URL || "https://api.x.ai/v1").replace(/\/$/, "");
  const model = CONFIG.XAI_MODEL || "grok-2-latest";
  const url = `${baseUrl}/chat/completions`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CONFIG.XAI_TIMEOUT_MS || 60000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: "system",
            content:
              "You write short Instagram captions for Wear Kora, an Indian streetwear brand at wearkora.in. No secrets. Return JSON only: {\"caption\":\"...\"}."
          },
          { role: "user", content: prompt }
        ],
        temperature: 0.7,
        max_tokens: 400
      }),
      signal: controller.signal
    });
    const raw = await res.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error(`Grok non-JSON HTTP ${res.status}`);
    }
    if (!res.ok) {
      throw new Error(data?.error?.message || `Grok HTTP ${res.status}`);
    }
    const content = data?.choices?.[0]?.message?.content || "";
    const match = String(content).match(/\{[\s\S]*\}/);
    if (match) {
      const parsed = JSON.parse(match[0]);
      if (parsed.caption) return String(parsed.caption).trim();
    }
    if (content.trim()) return content.trim();
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function generateCaption(options = {}) {
  if (options.caption) return String(options.caption).trim();

  const brand = loadBrand();
  const kind = options.kind || "content";
  const productHint = options.productHint || "";
  const prompt = [
    `Write one Instagram ${kind === "video" || kind === "reel" ? "Reel" : "feed"} caption for ${brand.brand}.`,
    `Website: ${brand.website || brand.domain}`,
    productHint ? `Product/context: ${productHint}` : "General brand post.",
    "Keep under 350 characters. Include 2-4 hashtags. No emoji spam. No invented discounts."
  ].join("\n");

  try {
    const grok = await callGrokCaption(prompt);
    if (grok) return grok;
  } catch (err) {
    logger.warn(`Grok caption unavailable: ${err.message}`);
  }

  return fallbackCaption({ kind, productHint });
}

module.exports = {
  loadBrand,
  fallbackCaption,
  generateCaption
};

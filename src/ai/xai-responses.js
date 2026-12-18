/**
 * xAI Responses API adapter.
 * POST {XAI_BASE_URL}/responses
 *
 * This uses an xAI API key. A Grok subscription inside Cursor does not
 * authorize these requests and is never read from the editor session.
 * If this provider is selected, callers must not fall back to another provider.
 */

const DEFAULT_BASE_URL = "https://api.x.ai/v1";
const DEFAULT_MODEL = "grok-4.7";

function stripSecrets(value) {
  return String(value || "")
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [REDACTED]")
    .replace(/xai-[A-Za-z0-9_\-]+/g, "[REDACTED_XAI_KEY]");
}

function extractOutputText(data) {
  if (!data || typeof data !== "object") return "";
  if (typeof data.output_text === "string" && data.output_text.trim()) {
    return data.output_text.trim();
  }
  const parts = [];
  const output = Array.isArray(data.output) ? data.output : [];
  for (const item of output) {
    const content = Array.isArray(item?.content) ? item.content : [];
    for (const part of content) {
      if (typeof part?.text === "string" && part.text.trim()) parts.push(part.text);
    }
    if (!content.length && typeof item?.text === "string") parts.push(item.text);
  }
  return parts.join("\n").trim();
}

function usageLog(data) {
  const usage = data?.usage || {};
  const log = {};
  for (const key of ["input_tokens", "output_tokens", "total_tokens", "cost_in_usd_ticks", "reasoning_tokens"]) {
    if (Number.isFinite(Number(usage[key]))) log[key] = Number(usage[key]);
  }
  if (usage.output_tokens_details && Number.isFinite(Number(usage.output_tokens_details.reasoning_tokens))) {
    log.reasoning_tokens = Number(usage.output_tokens_details.reasoning_tokens);
  }
  return log;
}

function isRetryable(status, message) {
  const text = String(message || "").toLowerCase();
  return status === 408 || status === 409 || status === 429 || status >= 500 || text.includes("timeout") || text.includes("rate limit");
}

async function createXaiResponse(options = {}) {
  const apiKey = options.apiKey || "";
  if (!apiKey) {
    const error = new Error("XAI_API_KEY is not configured. A Cursor Grok subscription does not provide xAI API access.");
    error.code = "XAI_KEY_MISSING";
    throw error;
  }

  const fetchImpl = options.fetchImpl || global.fetch;
  const baseUrl = String(options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const model = options.model || DEFAULT_MODEL;
  const timeoutMs = Math.max(1000, Number(options.timeoutMs) || 90000);
  const maxRetries = Math.max(0, Number(options.maxRetries ?? 2));
  const url = `${baseUrl}/responses`;
  let lastError = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model,
          input: options.input,
          store: options.store === true
        }),
        signal: controller.signal
      });
      const raw = await response.text();
      let data = {};
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch (_) {
          const error = new Error(`xAI Responses API returned non-JSON (HTTP ${response.status}).`);
          error.status = response.status;
          throw error;
        }
      }
      if (!response.ok || data.error) {
        const message = stripSecrets(data?.error?.message || data?.error || `xAI HTTP ${response.status}`);
        const error = new Error(`xAI Responses API HTTP ${response.status}: ${message}`);
        error.status = response.status;
        error.code = response.status === 429 ? "RATE_LIMIT" : "XAI_ERROR";
        if (!isRetryable(response.status, message) || attempt >= maxRetries) throw error;
        lastError = error;
      } else {
        const text = extractOutputText(data);
        if (!text) {
          const error = new Error("xAI Responses API returned no output text.");
          error.status = response.status;
          error.code = "XAI_EMPTY";
          throw error;
        }
        return {
          id: data.id || "",
          model: data.model || model,
          text,
          usage: usageLog(data)
        };
      }
    } catch (err) {
      if (err.name === "AbortError") {
        lastError = new Error(`xAI Responses API timed out after ${timeoutMs}ms.`);
        lastError.status = 408;
        lastError.code = "TIMEOUT";
      } else if (err.code === "XAI_KEY_MISSING" || err.code === "XAI_EMPTY") {
        throw err;
      } else {
        lastError = err;
        lastError.message = stripSecrets(err.message);
      }
      const status = Number(lastError.status || 0);
      if (!isRetryable(status, lastError.message) || attempt >= maxRetries) throw lastError;
    } finally {
      clearTimeout(timer);
    }

    const delayMs = options.retryDelayMs !== undefined
      ? Number(options.retryDelayMs)
      : Math.min(1000 * Math.pow(2, attempt), 8000);
    if (delayMs > 0) await new Promise(resolve => setTimeout(resolve, delayMs));
  }

  throw lastError || new Error("xAI Responses API failed.");
}

module.exports = {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  extractOutputText,
  usageLog,
  createXaiResponse
};

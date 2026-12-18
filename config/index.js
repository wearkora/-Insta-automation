/**
 * config/index.js
 * Central configuration module for CodeAir Threads + Instagram AI Lead Generation & Engagement System.
 * Enforces safety constraints, default DRY_RUN=true, APPROVAL_MODE=true, rate limits, and paths.
 */

const fs = require("fs");
const path = require("path");

const ROOT_DIR = path.resolve(__dirname, "..");

// Environment loader without external dependencies
const CRITICAL_ENV_KEYS = [
  "META_APP_ID",
  "META_APP_SECRET",
  "INSTAGRAM_ACCESS_TOKEN",
  "INSTAGRAM_BUSINESS_ACCOUNT_ID",
  "INSTAGRAM_USERNAME",
  "FACEBOOK_PAGE_ID",
  "META_GRAPH_API_VERSION",
  "PUBLISH_ENABLED",
  "COMMENTS_WRITE_ENABLED",
  "MESSAGING_ENABLED",
  "XAI_API_KEY"
];

function findDuplicateEnvKeys(content, keys = CRITICAL_ENV_KEYS) {
  const watched = new Set(keys);
  const counts = new Map();
  for (const line of String(content || "").split(/\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = trimmed.slice(0, eqIdx).trim();
    if (!watched.has(name)) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([name, count]) => ({ name, count }));
}

function duplicateEnvironmentKeys() {
  const envPath = path.resolve(ROOT_DIR, ".env");
  if (!fs.existsSync(envPath)) return [];
  try {
    return findDuplicateEnvKeys(fs.readFileSync(envPath, "utf8"));
  } catch (_) {
    return [];
  }
}

function loadEnvFile() {
  const envPath = path.resolve(ROOT_DIR, ".env");
  if (fs.existsSync(envPath)) {
    try {
      const content = fs.readFileSync(envPath, "utf8");
      const lines = content.split("\n");
      const setFromFile = new Set();
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eqIdx = trimmed.indexOf("=");
        if (eqIdx !== -1) {
          const key = trimmed.slice(0, eqIdx).trim();
          let val = trimmed.slice(eqIdx + 1).trim();
          if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
            val = val.slice(1, -1);
          }
          // A value already present in the process environment stays.
          // A later assignment in this file replaces an earlier one from this file.
          if (process.env[key] === undefined || setFromFile.has(key)) {
            process.env[key] = val;
            setFromFile.add(key);
          }
        }
      }
    } catch (e) {
      console.warn("Notice: Unable to parse .env file:", e.message);
    }
  }
}

loadEnvFile();

const CONFIG = {
  ROOT_DIR,
  KNOWLEDGE_DIR: path.resolve(ROOT_DIR, "knowledge"),
  STATE_FILE: path.resolve(ROOT_DIR, "threads-engagement-state.json"),
  LEADS_FILE: path.resolve(ROOT_DIR, "threads-leads.json"),
  LEADS_AI_FILE: path.resolve(ROOT_DIR, "threads-leads-ai.json"),
  LOGS_DIR: path.resolve(ROOT_DIR, "logs"),
  BACKUPS_DIR: path.resolve(ROOT_DIR, "backups"),

  // AI Provider Configuration
  AI_PROVIDER: (process.env.AI_PROVIDER || "antigravity").toLowerCase(),
  AI_RUNTIME: (process.env.AI_RUNTIME || "antigravity").toLowerCase(),
  MODEL: process.env.AI_MODEL || process.env.ANTIGRAVITY_MODEL || "Gemini 3.8 Flash",

  // Local Antigravity CLI — primary agentic runtime (Gemini 3.8 Flash via agy CLI)
  ANTIGRAVITY_CLI_BIN: process.env.ANTIGRAVITY_CLI_BIN || "agy",
  ANTIGRAVITY_CLI_PATH: process.env.ANTIGRAVITY_CLI_PATH || "/data/data/com.termux/files/usr/bin/agy",
  ANTIGRAVITY_MODEL: process.env.ANTIGRAVITY_MODEL || "Gemini 3.8 Flash",
  ANTIGRAVITY_EFFORT: process.env.ANTIGRAVITY_EFFORT || "high",
  ANTIGRAVITY_TIMEOUT_MS: Math.max(1000, Number(process.env.ANTIGRAVITY_TIMEOUT_MS) || 120000),

  // OpenAI-Compatible / Freebuff / DeepSeek / Custom Provider Configuration
  OPENAI_API_KEY: process.env.OPENAI_API_KEY || process.env.FREEBUFF_API_KEY || "",
  OPENAI_BASE_URL: process.env.OPENAI_BASE_URL || process.env.FREEBUFF_BASE_URL || "https://api.openai.com/v1",
  OPENAI_ENDPOINT: process.env.OPENAI_ENDPOINT || process.env.FREEBUFF_ENDPOINT || "/chat/completions",
  OPENAI_MODEL: process.env.OPENAI_MODEL || process.env.FREEBUFF_MODEL || "deepseek 4.1 flash",
  OPENAI_TIMEOUT_MS: Math.max(1000, Number(process.env.OPENAI_TIMEOUT_MS) || 90000),
  OPENAI_MAX_RETRIES: Math.max(0, Number(process.env.OPENAI_MAX_RETRIES) || 2),
  OPENAI_TEMPERATURE: Number.isFinite(Number(process.env.OPENAI_TEMPERATURE)) ? Number(process.env.OPENAI_TEMPERATURE) : 0.2,
  OPENAI_MAX_TOKENS: Math.max(256, Number(process.env.OPENAI_MAX_TOKENS) || 4096),

  // xAI Responses API. Optional. A Cursor Grok subscription is not an API credential.
  // Latest public model name as of 2026-11-10: grok-4.7. Override with XAI_MODEL.
  XAI_API_KEY: process.env.XAI_API_KEY || "",
  XAI_MODEL: process.env.XAI_MODEL || "grok-4.7",
  XAI_BASE_URL: (process.env.XAI_BASE_URL || "https://api.x.ai/v1").replace(/\/+$/, ""),
  XAI_TIMEOUT_MS: Math.max(1000, Number(process.env.XAI_TIMEOUT_MS) || 90000),
  XAI_MAX_RETRIES: Math.max(0, Number(process.env.XAI_MAX_RETRIES) || 2),
  XAI_STORE: process.env.XAI_STORE === "true",

  // Instagram API with Unified Login: Facebook authentication, system-user token.
  // Calls go to graph.facebook.com. /me is the system user, not the Instagram account.
  // Default version is the latest Graph API version published by Meta on 2026-11-10.
  // https://developers.facebook.com/docs/graph-api/guides/versioning/
  META_APP_ID: process.env.META_APP_ID || "",
  META_APP_SECRET: process.env.META_APP_SECRET || "",
  INSTAGRAM_ACCESS_TOKEN: process.env.INSTAGRAM_ACCESS_TOKEN || "",
  INSTAGRAM_BUSINESS_ACCOUNT_ID: process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID || "",
  INSTAGRAM_USERNAME: (process.env.INSTAGRAM_USERNAME || "wearkora.in").replace(/^@/, ""),
  FACEBOOK_PAGE_ID: process.env.FACEBOOK_PAGE_ID || "",
  MEDIA_PUBLIC_BASE_URL: (process.env.MEDIA_PUBLIC_BASE_URL || "").replace(/\/+$/, ""),
  META_APPSECRET_PROOF: process.env.META_APPSECRET_PROOF === "true",
  PUBLISH_ENABLED: process.env.PUBLISH_ENABLED === "true",
  COMMENTS_WRITE_ENABLED: process.env.COMMENTS_WRITE_ENABLED === "true",
  MESSAGING_ENABLED: process.env.MESSAGING_ENABLED === "true",

  // Job Revenue Engine
  JOB_AUTOMATION_ENABLED: process.env.JOB_AUTOMATION_ENABLED === "true",
  JOB_APPLICATION_MODE: (process.env.JOB_APPLICATION_MODE || "auto").toLowerCase(),
  JOB_REMOTE_ONLY: process.env.JOB_REMOTE_ONLY !== "false",
  JOB_PROJECT_ONLY: process.env.JOB_PROJECT_ONLY !== "false",
  JOB_BROWSER_CDP_URL: process.env.JOB_BROWSER_CDP_URL || "http://127.0.0.1:9223",
  JOB_BROWSER_TYPE: (process.env.JOB_BROWSER_TYPE || process.env.BROWSER_TYPE || "auto").toLowerCase(),
  JOB_BROWSER_USER_DATA_DIR: process.env.JOB_BROWSER_USER_DATA_DIR || path.resolve(ROOT_DIR, "private", "job-browser-profile"),
  JOB_BASE_RESUME_PATH: process.env.JOB_BASE_RESUME_PATH || "",
  JOB_PROFILE_PATH: process.env.JOB_PROFILE_PATH || path.resolve(ROOT_DIR, "private", "candidate-profile.json"),
  JOB_STATE_FILE: process.env.JOB_STATE_FILE || path.resolve(ROOT_DIR, "job-state", "opportunities.json"),
  JOB_GENERATED_DIR: process.env.JOB_GENERATED_DIR || path.resolve(ROOT_DIR, "applications"),
  GOOGLE_ACCOUNT_EMAIL: process.env.GOOGLE_ACCOUNT_EMAIL || "",
  GOOGLE_AUTH_ORIGIN: process.env.GOOGLE_AUTH_ORIGIN || "https://accounts.google.com",
  JOB_DISCOVERY_INTERVAL_SECONDS: Math.max(60, Number(process.env.JOB_DISCOVERY_INTERVAL_SECONDS) || 900),
  JOB_MAX_OPPORTUNITIES_PER_SCAN: Math.max(1, Number(process.env.JOB_MAX_OPPORTUNITIES_PER_SCAN) || 100),
  JOB_MAX_APPLICATIONS_PER_DAY: Math.max(1, Number(process.env.JOB_MAX_APPLICATIONS_PER_DAY) || 20),
  JOB_MIN_MATCH_SCORE: Math.max(0, Math.min(100, Number(process.env.JOB_MIN_MATCH_SCORE) || 75)),
  JOB_MAX_PLAN_ACTIONS: Math.max(1, Number(process.env.JOB_MAX_PLAN_ACTIONS) || 24),
  JOB_MAX_SCROLLS: Math.max(0, Number(process.env.JOB_MAX_SCROLLS) || 8),
  JOB_MAX_PLAN_ITERATIONS: Math.max(1, Number(process.env.JOB_MAX_PLAN_ITERATIONS) || 8),
  JOB_MAX_DETAIL_INSPECTIONS: Math.max(0, Number(process.env.JOB_MAX_DETAIL_INSPECTIONS) || 20),
  JOB_NAVIGATION_TIMEOUT_MS: Math.max(10000, Number(process.env.JOB_NAVIGATION_TIMEOUT_MS) || 60000),
  JOB_PAGE_SETTLE_MS: Math.max(0, Number(process.env.JOB_PAGE_SETTLE_MS) || 2500),

  // Browser CDP & Display Configuration (Chrome, Edge, Brave, Chromium)
  BROWSER_TYPE: (process.env.BROWSER_TYPE || process.env.BROWSER || "auto").toLowerCase(),
  CDP_URL: process.env.THREADS_CDP_URL || process.env.CDP_URL || "http://127.0.0.1:9222",
  THREADS_CDP_URL: process.env.THREADS_CDP_URL || process.env.CDP_URL || "http://127.0.0.1:9222",
  DISPLAY: process.env.DISPLAY || ":1",
  DESKTOP_SPLIT_PERCENT: Math.max(10, Math.min(90, Number(process.env.DESKTOP_SPLIT_PERCENT) || 50)),
  BRAVE_BIN: process.env.BRAVE_BIN || "/usr/bin/brave-browser-stable",
  BRAVE_USER_DATA_DIR: process.env.BRAVE_USER_DATA_DIR || path.join(process.env.HOME || process.env.USERPROFILE || "", ".config/BraveSoftware/Brave-Browser"),
  VIEWPORT_WIDTH: 1440,
  VIEWPORT_HEIGHT: 1080,

  // URLs
  THREADS_HOME: "https://www.threads.com/",
  THREADS_MESSAGES: "https://www.threads.com/messages",
  THREADS_ACTIVITY: "https://www.threads.com/activity",
  INSTAGRAM_HOME: "https://www.instagram.com/",
  INSTAGRAM_MESSAGES: "https://www.instagram.com/direct/inbox/",
  LINKEDIN_HOME: "https://www.linkedin.com/feed/",
  LINKEDIN_MESSAGES: "https://www.linkedin.com/messaging/",
  FACEBOOK_HOME: "https://www.facebook.com/",
  FACEBOOK_MESSAGES: "https://www.facebook.com/messages/t/",

  // Operational Modes (Default: DRY_RUN=true, APPROVAL_MODE=true for safety)
  PLATFORM_TARGET: (process.env.PLATFORM_TARGET || "threads").toLowerCase(),
  APPROVAL_MODE: process.env.APPROVAL_MODE !== "false",
  DRY_RUN: process.env.DRY_RUN !== "false",
  POSTING_ENABLED: process.env.POSTING_ENABLED === "true",
  EXECUTION_MODE: (process.env.EXECUTION_MODE || "round-robin").toLowerCase(),

  // Rate Limits (per hour)
  MAX_NEW_POST_REPLIES_PER_HOUR: Number(process.env.MAX_NEW_POST_REPLIES_PER_HOUR) || 5,
  MAX_TOTAL_REPLIES_PER_HOUR: Number(process.env.MAX_TOTAL_REPLIES_PER_HOUR) || 15,
  MAX_DM_REPLIES_PER_HOUR: Number(process.env.MAX_DM_REPLIES_PER_HOUR) || 10,

  // Action Delays (ms)
  MIN_ACTION_DELAY_MS: Number(process.env.MIN_ACTION_DELAY_MS) || 15000,
  MAX_ACTION_DELAY_MS: Number(process.env.MAX_ACTION_DELAY_MS) || 45000,

  // Scanner Settings
  SCAN_INTERVAL_SECONDS: Number(process.env.SCAN_INTERVAL_SECONDS) || 300,
  AI_MAX_CONCURRENCY: Math.max(1, Number(process.env.AI_MAX_CONCURRENCY) || 3),
  MAX_POSTS_PER_SCAN: Number(process.env.MAX_POSTS_PER_SCAN) || 50,

  // Publishing Cadence (6 hours = 4 posts per 24 hours)
  POST_INTERVAL_HOURS: Number(process.env.POST_INTERVAL_HOURS) || 6,
  CAROUSEL_INTERVAL_DAYS: Number(process.env.CAROUSEL_INTERVAL_DAYS) || 2,
  CAROUSEL_INTERVAL_HOURS: Math.max(1, Number(process.env.CAROUSEL_INTERVAL_HOURS) || 40),

  // ============================================================
  // WearKora Instagram Graph API (Content Publishing)
  // Secrets stay in env / .env — never commit real tokens.
  // ============================================================
  META_ACCESS_TOKEN: process.env.META_ACCESS_TOKEN || process.env.IG_ACCESS_TOKEN || "",
  IG_USER_ID: process.env.IG_USER_ID || process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID || "",
  // Keep a single Graph host/version for Phase 1 + Graph media publisher.
  // Host includes scheme for status reporting; graph-client strips it.
  META_GRAPH_API_VERSION: process.env.META_GRAPH_API_VERSION || "v27.0",
  META_GRAPH_HOST: (() => {
    const raw = String(process.env.META_GRAPH_HOST || "graph.facebook.com").trim();
    if (!raw) return "https://graph.facebook.com";
    return /^https?:\/\//i.test(raw) ? raw.replace(/\/+$/, "") : `https://${raw.replace(/\/+$/, "")}`;
  })(),
  META_RUPLOAD_HOST: process.env.META_RUPLOAD_HOST || "rupload.facebook.com",
  IG_MEDIA_ROOT: process.env.IG_MEDIA_ROOT || path.resolve(ROOT_DIR, "media"),
  IG_CONTENT_DIR: process.env.IG_CONTENT_DIR || path.resolve(ROOT_DIR, "media", "content"),
  IG_WORN_DIR: process.env.IG_WORN_DIR || path.resolve(ROOT_DIR, "media", "worn"),
  IG_VIDEO_DIR: process.env.IG_VIDEO_DIR || path.resolve(ROOT_DIR, "media", "video"),
  IG_PREPARED_MEDIA_DIR: process.env.IG_PREPARED_MEDIA_DIR || path.resolve(ROOT_DIR, "media", "prepared"),
  // Public base URL Meta can fetch, mapping onto files under IG_MEDIA_ROOT
  IG_MEDIA_PUBLIC_BASE_URL: (process.env.IG_MEDIA_PUBLIC_BASE_URL || "").replace(/\/$/, ""),
  IG_FORCE_REELS_VERTICAL: process.env.IG_FORCE_REELS_VERTICAL === "true",
  IG_CONTAINER_POLL_MS: Math.max(2000, Number(process.env.IG_CONTAINER_POLL_MS) || 15000),
  IG_CONTAINER_POLL_MAX: Math.max(1, Number(process.env.IG_CONTAINER_POLL_MAX) || 20),

  // Optional Grok / xAI captions for WearKora posts
  XAI_API_KEY: process.env.XAI_API_KEY || "",
  XAI_BASE_URL: process.env.XAI_BASE_URL || "https://api.x.ai/v1",
  XAI_MODEL: process.env.XAI_MODEL || "grok-2-latest",
  XAI_TIMEOUT_MS: Math.max(1000, Number(process.env.XAI_TIMEOUT_MS) || 60000),

  // Dynamic reference to knowledge engine
  get knowledge() {
    return require("../src/knowledge/knowledge-engine");
  },

  duplicateEnvironmentKeys,
  findDuplicateEnvKeys
};

module.exports = CONFIG;

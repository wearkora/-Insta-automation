#!/usr/bin/env node
/**
 * instagram-agent.js
 * WearKORA Instagram Graph API entry point.
 *
 * Reads stay on by default. publish is not a smoke test. It sends a Graph
 * write only when that content id is an approved worn post, PUBLISH_ENABLED=true,
 * DRY_RUN=false, and the command includes --yes. Catalog flat-lays stay blocked.
 * Comment replies and DMs still do not send Graph writes.
 *
 *   node instagram-agent.js status
 *   node instagram-agent.js auth
 *   node instagram-agent.js scan
 *   node instagram-agent.js analyze
 *   node instagram-agent.js insights
 *   node instagram-agent.js report
 *   node instagram-agent.js weekly
 *   node instagram-agent.js approve
 *   node instagram-agent.js publish
 *   node instagram-agent.js comments
 *   node instagram-agent.js dms
 */

const CONFIG = require("./config");
const logger = require("./src/logging/logger");
const stateStore = require("./src/storage/state-store");
const aiRuntime = require("./src/ai/ai-runtime");
const { createClientFromConfig } = require("./src/platforms/instagram/instagram-graph");
const commands = require("./src/platforms/instagram/instagram-commands");
const strategy = require("./src/platforms/instagram/instagram-strategy");
const media = require("./src/platforms/instagram/instagram-media");
const path = require("path");

function printJson(value) {
  console.log(JSON.stringify(value, null, 2));
}

function client() {
  return createClientFromConfig(CONFIG);
}

async function commandStatus() {
  printJson(commands.statusReport(CONFIG));
  return 0;
}

async function commandAuth() {
  const result = await client().validateConnection();
  result.duplicateEnvironmentKeys = CONFIG.duplicateEnvironmentKeys();
  logger.audit("IG_AUTH_CHECK", "instagram", { status: result.code });
  printJson(result);
  return result.ok ? 0 : 1;
}

async function commandScan() {
  const limit = Number(process.argv[3]) || CONFIG.MAX_POSTS_PER_SCAN || 25;
  const result = await commands.scanOwnMedia({
    client: client(),
    stateStore,
    limit
  });
  printJson(result);
  return 0;
}

async function commandAnalyze() {
  const result = await commands.analyzeOwnMedia({ config: CONFIG, stateStore, aiRuntime });
  printJson(result);
  return result.ok ? 0 : 1;
}

async function commandInsights() {
  const graph = client();
  const account = await graph.getAccountInsights();
  const mediaId = process.argv[3];
  const media = mediaId ? await graph.getMediaInsights(mediaId) : null;
  logger.audit("IG_INSIGHTS_READ", mediaId || "account", { status: "READ" });
  printJson({ ok: true, account, media });
  return 0;
}

async function commandReport() {
  const refresh = process.argv.includes("--refresh");
  const hours = Number(process.env.INSTAGRAM_INSIGHTS_MAX_AGE_HOURS);
  const maxAgeMs = (Number.isFinite(hours) && hours > 0 ? hours : 24) * 60 * 60 * 1000;
  const result = await commands.buildPerformanceReport({
    client: client(),
    stateStore,
    maxAgeMs,
    refresh
  });
  printJson(result);
  return result.ok ? 0 : 1;
}

async function commandWeekly() {
  const refresh = process.argv.includes("--refresh");
  const hours = Number(process.env.INSTAGRAM_INSIGHTS_MAX_AGE_HOURS);
  const maxAgeMs = (Number.isFinite(hours) && hours > 0 ? hours : 24) * 60 * 60 * 1000;
  const performance = await commands.buildPerformanceReport({
    client: client(),
    stateStore,
    maxAgeMs,
    refresh
  });
  const weekly = strategy.buildWeeklyReport({
    report: performance.report,
    posts: commands.listInstagramPosts(stateStore),
    now: new Date(),
    existingConcepts: stateStore.state.instagramConcepts || {}
  });
  stateStore.upsertInstagramConcepts(weekly.concepts);
  printJson({
    ok: performance.ok,
    code: performance.ok ? "WEEKLY" : performance.code,
    fetched: performance.fetched,
    reused: performance.reused,
    failed: performance.failed,
    weekly
  });
  return performance.ok ? 0 : 1;
}

async function commandApprove() {
  const pending = commands.listInstagramPosts(stateStore)
    .filter(post => post.status === "ANALYZED" || post.status === "COMMENT_PENDING");
  const blocked = commands.blockWrite(client(), "comment");
  printJson({
    ok: true,
    executed: false,
    pending: pending.map(post => ({
      postId: post.postId,
      status: post.status,
      url: post.url || ""
    })),
    write: blocked
  });
  return 0;
}

async function commandPublish() {
  const args = process.argv.slice(3);
  const approved = args.includes("--yes");
  const contentId = args.find(arg => !arg.startsWith("--")) || "";
  const root = path.join(__dirname, "content", "2026-12-campaign");
  const report = media.inspectCampaign(root);
  const publicPosts = report.posts.map(post => ({
    id: post.id,
    format: post.format,
    origin: post.origin,
    readiness: post.readiness,
    approval: post.approval,
    ok: post.ok,
    issues: post.issues,
    files: post.files
  }));
  if (!contentId) {
    printJson({
      ok: report.ok,
      executed: false,
      code: report.ok ? "MEDIA_READY" : "MEDIA_INVALID",
      approved: report.posts.filter(post => post.ok && post.approval === "approved").map(post => post.id),
      posts: publicPosts
    });
    return report.ok ? 0 : 1;
  }
  const post = report.posts.find(item => item.id === contentId);
  if (!post) {
    printJson({ ok: false, executed: false, code: "UNKNOWN_CONTENT", contentId });
    return 1;
  }
  if (!post.ok) {
    printJson({ ok: false, executed: false, code: "MEDIA_INVALID", post: publicPosts.find(item => item.id === contentId) });
    return 1;
  }
  if (post.readiness !== "ready") {
    logger.audit("IG_PUBLISH_HELD", contentId, { status: "CONTENT_NOT_READY", network: false });
    printJson({
      ok: true,
      executed: false,
      code: "CONTENT_NOT_READY",
      post: publicPosts.find(item => item.id === contentId)
    });
    return 2;
  }
  if (post.approval !== "approved") {
    logger.audit("IG_PUBLISH_HELD", contentId, { status: "APPROVAL_PENDING", network: false });
    printJson({
      ok: true,
      executed: false,
      code: "APPROVAL_PENDING",
      post: publicPosts.find(item => item.id === contentId)
    });
    return 2;
  }
  const gate = client().blockWrite("publish");
  const dryRun = CONFIG.DRY_RUN !== false;
  if (gate.blocked || dryRun || !approved) {
    logger.audit("IG_PUBLISH_HELD", contentId, { status: gate.blocked ? gate.reason : (approved ? "DRY_RUN" : "APPROVAL_REQUIRED"), network: false });
    printJson({
      ok: true,
      executed: false,
      code: gate.blocked ? gate.reason : (approved ? "DRY_RUN" : "APPROVAL_REQUIRED"),
      post: publicPosts.find(item => item.id === contentId)
    });
    return gate.blocked ? 2 : 0;
  }
  const prepared = media.loadPostBytes(root, post);
  const base = String(CONFIG.MEDIA_PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  prepared.files = prepared.files.map((file, index) => ({
    ...file,
    url: base ? `${base}/${String(file.path).replace(/\\/g, "/")}` : "",
    altText: (post.altTexts && post.altTexts[index]) || post.altText || "",
    aiGenerated: post.aiGenerated === true
  }));
  const published = await client().publishPreparedMedia(prepared);
  logger.audit("IG_PUBLISH", contentId, { status: "PUBLISHED", mediaId: published.id || "" });
  printJson({ ok: true, executed: true, contentId, mediaId: published.id || "" });
  return 0;
}

async function commandComments() {
  const reply = process.argv.includes("--reply");
  if (reply) {
    printJson(commands.blockWrite(client(), "comment"));
    return 2;
  }
  const mediaId = process.argv[3];
  if (!mediaId || mediaId.startsWith("--")) {
    printJson({
      ok: false,
      code: "MEDIA_ID_REQUIRED",
      message: "Usage: node instagram-agent.js comments <media-id>"
    });
    return 1;
  }
  const comments = await client().listComments(mediaId);
  logger.audit("IG_COMMENTS_READ", mediaId, { status: "READ", count: comments.length });
  printJson({ ok: true, mediaId, count: comments.length, comments });
  return 0;
}

async function commandDms() {
  printJson({
    ...commands.blockWrite(client(), "message"),
    message: "Instagram messaging stays disabled. Phase 1 does not read or send DMs."
  });
  return 2;
}

const HANDLERS = {
  status: commandStatus,
  auth: commandAuth,
  scan: commandScan,
  analyze: commandAnalyze,
  insights: commandInsights,
  report: commandReport,
  weekly: commandWeekly,
  approve: commandApprove,
  publish: commandPublish,
  comments: commandComments,
  dms: commandDms
};

async function main() {
  const command = (process.argv[2] || "status").toLowerCase();
  const handler = HANDLERS[command];
  if (!handler) {
    console.error(`Unknown command: ${command}`);
    console.error(`Commands: ${Object.keys(HANDLERS).join(", ")}`);
    return 1;
  }
  try {
    return await handler();
  } catch (err) {
    logger.error(`Instagram command failed: ${command}`, err);
    printJson({
      ok: false,
      code: err.code || "ERROR",
      status: err.status || 0,
      graphCode: err.graphCode || 0,
      message: err.message,
      rateLimit: Boolean(err.isRateLimit)
    });
    return err.isRateLimit ? 3 : 1;
  }
}

if (require.main === module) {
  main().then(code => process.exit(code));
}

module.exports = { HANDLERS, main };

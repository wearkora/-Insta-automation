/**
 * Read-only Instagram command handlers for instagram-agent.js.
 * Write commands audit a block and do not call the network.
 */

const logger = require("../../logging/logger");
const duplicateGuard = require("../../safety/duplicate-guard");
const insights = require("./instagram-insights");

function credentialPresence(config) {
  return {
    META_APP_ID: Boolean(config.META_APP_ID),
    META_APP_SECRET: Boolean(config.META_APP_SECRET),
    INSTAGRAM_ACCESS_TOKEN: Boolean(config.INSTAGRAM_ACCESS_TOKEN),
    INSTAGRAM_BUSINESS_ACCOUNT_ID: Boolean(config.INSTAGRAM_BUSINESS_ACCOUNT_ID),
    FACEBOOK_PAGE_ID: Boolean(config.FACEBOOK_PAGE_ID),
    MEDIA_PUBLIC_BASE_URL: Boolean(config.MEDIA_PUBLIC_BASE_URL),
    XAI_API_KEY: Boolean(config.XAI_API_KEY)
  };
}

function statusReport(config) {
  return {
    ok: true,
    mode: "read-only",
    graphHost: config.META_GRAPH_HOST,
    graphVersion: config.META_GRAPH_API_VERSION,
    aiProvider: config.AI_PROVIDER,
    xaiModel: config.XAI_MODEL,
    xaiBaseUrl: config.XAI_BASE_URL,
    dryRun: config.DRY_RUN !== false,
    approvalMode: config.APPROVAL_MODE !== false,
    publishEnabled: config.PUBLISH_ENABLED === true,
    commentsWriteEnabled: config.COMMENTS_WRITE_ENABLED === true,
    messagingEnabled: config.MESSAGING_ENABLED === true,
    credentials: credentialPresence(config),
    duplicateEnvironmentKeys: typeof config.duplicateEnvironmentKeys === "function"
      ? config.duplicateEnvironmentKeys()
      : []
  };
}

function listInstagramPosts(stateStore) {
  return Object.values(stateStore.state?.posts || {}).filter(post => post && post.platform === "instagram");
}

async function scanOwnMedia({ client, stateStore, limit, audit = logger.audit.bind(logger) }) {
  const media = await client.listOwnMedia({ limit });
  let stored = 0;
  let existing = 0;
  for (const item of media) {
    if (!item.id) continue;
    if (stateStore.hasPost(item.id, "instagram")) {
      existing += 1;
      continue;
    }
    stateStore.addDiscoveredPost({
      postId: item.id,
      username: item.username || "",
      url: item.permalink || "",
      text: item.caption || "",
      source: "GRAPH_OWN_MEDIA",
      mediaType: item.media_type || "",
      mediaProductType: item.media_product_type || "",
      timestamp: item.timestamp || ""
    }, "instagram");
    stored += 1;
  }
  audit("IG_SCAN_OWN_MEDIA", `instagram:${client.instagramAccountId || "account"}`, {
    status: "READ",
    scanned: media.length,
    stored,
    existing
  });
  return { ok: true, scanned: media.length, stored, existing };
}

async function analyzeOwnMedia({ config, stateStore, aiRuntime, audit = logger.audit.bind(logger) }) {
  const provider = String(config.AI_PROVIDER || "").toLowerCase();
  if (provider !== "xai" && provider !== "grok") {
    return {
      ok: false,
      code: "XAI_NOT_SELECTED",
      message: "Instagram analysis uses xAI only when AI_PROVIDER=xai. It does not call another provider."
    };
  }
  if (!config.XAI_API_KEY) {
    return {
      ok: false,
      code: "XAI_KEY_MISSING",
      message: "XAI_API_KEY is not configured. A Cursor Grok subscription does not provide API access."
    };
  }

  const posts = listInstagramPosts(stateStore).filter(post => post.status === "DISCOVERED");
  let analyzed = 0;
  for (const post of posts) {
    const duplicate = duplicateGuard.canExecute({
      platform: "instagram",
      actionType: "COMMENT",
      targetId: post.postId,
      text: post.text
    });
    const prompt = [
      "You are drafting an internal review of WearKORA's own Instagram media.",
      "Do not invent a public reply that should be posted. Return JSON only.",
      "Keys: summary, intent, risk, suggestedReply.",
      `Caption: ${post.text || ""}`,
      `Permalink: ${post.url || ""}`
    ].join("\n");
    const analysis = await aiRuntime.callAi(prompt, { taskType: "POST_ANALYSIS", retries: config.XAI_MAX_RETRIES });
    stateStore.updatePostStatus(post.postId, "ANALYZED", {
      analysis,
      duplicateBlocked: !duplicate.allowed,
      duplicateReason: duplicate.reason || ""
    }, "instagram");
    analyzed += 1;
  }
  audit("IG_ANALYZE_OWN_MEDIA", "instagram", { status: "READ", analyzed });
  return { ok: true, analyzed };
}

async function buildPerformanceReport({
  client,
  stateStore,
  now = new Date(),
  maxAgeMs = 24 * 60 * 60 * 1000,
  refresh = false,
  audit = logger.audit.bind(logger)
}) {
  const posts = listInstagramPosts(stateStore);
  const generatedAt = now.toISOString();
  const rows = [];
  let fetched = 0;
  let reused = 0;
  let failed = 0;
  let rateLimited = false;

  for (const post of posts) {
    let mediaType = post.mediaType || "";
    let mediaProductType = post.mediaProductType || "";
    let timestamp = post.timestamp || "";
    let permalink = post.url || "";
    const needsDetails = refresh || !mediaProductType || !timestamp || !permalink;
    if (needsDetails && !rateLimited) {
      try {
        const media = await client.graphGet(post.postId, {
          fields: "id,media_type,media_product_type,permalink,timestamp"
        });
        mediaType = media.media_type || mediaType;
        mediaProductType = media.media_product_type || mediaProductType;
        timestamp = media.timestamp || timestamp;
        permalink = media.permalink || permalink;
      } catch (err) {
        if (err.isRateLimit) rateLimited = true;
        failed += 1;
      }
    }

    let snapshot = post.insightsSnapshot;
    const fresh = !refresh && insights.snapshotIsFresh(snapshot, now.getTime(), maxAgeMs);
    if (fresh) {
      reused += 1;
    } else if (!rateLimited) {
      try {
        snapshot = await client.readSupportedInsights(post.postId, mediaProductType || "FEED", generatedAt);
        fetched += 1;
      } catch (err) {
        failed += 1;
        if (err.isRateLimit) rateLimited = true;
        snapshot = snapshot || insights.parseInsightSnapshot({
          rows: [],
          unavailable: insights.metricsForProduct(mediaProductType || "FEED").map(name => ({
            name,
            reason: err.message
          })),
          requested: insights.metricsForProduct(mediaProductType || "FEED"),
          retrievedAt: generatedAt
        });
      }
    }

    const insightsHistory = insights.preserveInsightHistory(post.insightsHistory, post.insightsSnapshot, snapshot);
    const historyChanged = JSON.stringify(post.insightsHistory || []) !== JSON.stringify(insightsHistory);
    const snapshotChanged = snapshot && (!post.insightsSnapshot || post.insightsSnapshot.retrievedAt !== snapshot.retrievedAt);
    if ((fresh && historyChanged) || snapshotChanged) {
      stateStore.updatePostStatus(post.postId, post.status || "DISCOVERED", {
        mediaType,
        mediaProductType,
        timestamp,
        url: permalink,
        insightsSnapshot: snapshot,
        insightsHistory
      }, "instagram");
    }

    rows.push({
      id: post.postId,
      mediaType,
      mediaProductType,
      timestamp,
      permalink,
      caption: post.text || "",
      snapshot,
      insightsHistory
    });
  }

  const report = insights.assembleReport(rows, generatedAt);
  audit("IG_PERFORMANCE_REPORT", `instagram:${client.instagramAccountId || "account"}`, {
    status: rateLimited ? "RATE_LIMIT" : "READ",
    media: posts.length,
    fetched,
    reused,
    failed
  });
  return { ok: !rateLimited, code: rateLimited ? "RATE_LIMIT" : "REPORT", fetched, reused, failed, report };
}

function blockWrite(client, operation, audit = logger.audit.bind(logger)) {
  const result = client.blockWrite(operation);
  audit(`IG_${operation.toUpperCase()}_BLOCKED`, "instagram", {
    status: result.reason,
    network: false
  });
  return result;
}

module.exports = {
  credentialPresence,
  statusReport,
  listInstagramPosts,
  scanOwnMedia,
  analyzeOwnMedia,
  buildPerformanceReport,
  blockWrite
};

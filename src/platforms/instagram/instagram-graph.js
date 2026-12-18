/**
 * Official Instagram Graph client for Instagram API with Unified Login.
 *
 * Authentication matches the WearKORA Meta app:
 * - Facebook authentication
 * - Business Integration System User access token
 * - graph.facebook.com (not graph.instagram.com)
 *
 * A system-user token does not make /me the Instagram account.
 * Account calls use INSTAGRAM_BUSINESS_ACCOUNT_ID.
 * Unified Login does not require a Facebook Page for this check.
 * META_APP_SECRET is used only for debug_token and optional appsecret_proof.
 *
 * Reads are the default. Publishing sends Graph writes only when
 * publish is enabled and publishPreparedMedia is called.
 */

const crypto = require("crypto");
const media = require("./instagram-media");

const DEFAULT_VERSION = "v27.0";
const GRAPH_HOST = "https://graph.facebook.com";

const ACCOUNT_FIELDS = [
  "id",
  "username",
  "name",
  "biography",
  "website",
  "followers_count",
  "follows_count",
  "media_count"
].join(",");

const MEDIA_FIELDS = [
  "id",
  "caption",
  "media_type",
  "media_product_type",
  "media_url",
  "permalink",
  "timestamp",
  "username",
  "like_count",
  "comments_count"
].join(",");

const COMMENT_FIELDS = "id,text,username,timestamp,like_count,parent_id";

const READ_PERMISSIONS = [
  "instagram_basic",
  "instagram_manage_comments",
  "instagram_manage_insights"
];

const EXPECTED_USERNAME = "wearkora.in";

const WRITE_PERMISSIONS = [
  "instagram_content_publish",
  "instagram_manage_messages"
];

const RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80000, 80004]);

class GraphApiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "GraphApiError";
    this.status = details.status || 0;
    this.graphCode = details.graphCode || 0;
    this.subcode = details.subcode || 0;
    this.type = details.type || "";
    this.fbtraceId = details.fbtraceId || "";
    this.isRateLimit = Boolean(details.isRateLimit);
    this.isInvalidToken = Boolean(details.isInvalidToken);
  }
}

function stripSecrets(value) {
  return String(value || "")
    .replace(/access_token=[^&\s]+/gi, "access_token=[REDACTED]")
    .replace(/appsecret_proof=[^&\s]+/gi, "appsecret_proof=[REDACTED]")
    .replace(/input_token=[^&\s]+/gi, "input_token=[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [REDACTED]")
    .replace(/OAuth\s+[A-Za-z0-9._\-+/=]+/gi, "OAuth [REDACTED]")
    .replace(/EAA[A-Za-z0-9]+/g, "[REDACTED_META_TOKEN]");
}

function normalizeUsername(value) {
  return String(value || "").trim().replace(/^@/, "").toLowerCase();
}

function normalizeVersion(version) {
  const raw = String(version || "").trim();
  if (!raw) return DEFAULT_VERSION;
  const withPrefix = raw.startsWith("v") ? raw : `v${raw}`;
  if (!/^v\d+\.\d+$/.test(withPrefix)) {
    throw new GraphApiError(
      `META_GRAPH_API_VERSION must look like v27.0. Received an unsupported version string.`,
      { graphCode: "INVALID_VERSION" }
    );
  }
  return withPrefix;
}

function appSecretProof(accessToken, appSecret) {
  return crypto.createHmac("sha256", appSecret).update(accessToken).digest("hex");
}

class InstagramGraphClient {
  constructor(options = {}) {
    this.fetchImpl = options.fetchImpl || global.fetch;
    this.host = GRAPH_HOST;
    this.version = normalizeVersion(options.version || DEFAULT_VERSION);
    this.accessToken = options.accessToken || "";
    this.appId = options.appId || "";
    this.appSecret = options.appSecret || "";
    this.instagramAccountId = options.instagramAccountId || "";
    this.expectedUsername = normalizeUsername(options.expectedUsername || EXPECTED_USERNAME);
    this.pageId = options.pageId || "";
    this.requireAppSecretProof = options.requireAppSecretProof === true;
    this.timeoutMs = Math.max(1000, Number(options.timeoutMs) || 30000);
    this.uploadTimeoutMs = Math.max(this.timeoutMs, Number(options.uploadTimeoutMs) || 120000);
    this.containerPolls = Math.max(1, Number(options.containerPolls) || 30);
    this.containerPollDelayMs = Math.max(0, Number(options.containerPollDelayMs ?? 2000));
    this.writeFlags = {
      publish: options.publishEnabled === true,
      comment: options.commentsWriteEnabled === true,
      message: options.messagingEnabled === true
    };
  }

  missingCredentials() {
    const missing = [];
    if (!this.accessToken) missing.push("INSTAGRAM_ACCESS_TOKEN");
    if (!this.instagramAccountId) missing.push("INSTAGRAM_BUSINESS_ACCOUNT_ID");
    return missing;
  }

  blockWrite(operation) {
    const enabled = this.writeFlags[operation] === true;
    if (operation === "publish" && enabled) {
      return { blocked: false, operation, network: false, reason: "READY" };
    }
    return {
      blocked: true,
      operation,
      network: false,
      reason: enabled ? "NOT_IMPLEMENTED_IN_PHASE_1" : "WRITE_DISABLED"
    };
  }

  async graphGet(path, params = {}) {
    if (!this.accessToken) {
      const error = new GraphApiError("INSTAGRAM_ACCESS_TOKEN is not configured.", { graphCode: "MISSING_CREDENTIALS" });
      error.code = "MISSING_CREDENTIALS";
      throw error;
    }

    const url = new URL(`${this.host}/${this.version}/${String(path).replace(/^\//, "")}`);
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    }
    url.searchParams.set("access_token", this.accessToken);
    if (this.requireAppSecretProof) {
      if (!this.appSecret) {
        throw new GraphApiError("META_APPSECRET_PROOF=true requires META_APP_SECRET.", { graphCode: "MISSING_APP_SECRET" });
      }
      url.searchParams.set("appsecret_proof", appSecretProof(this.accessToken, this.appSecret));
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal
      });
      const raw = await response.text();
      let data = {};
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch (_) {
          throw new GraphApiError(`Graph API returned non-JSON (HTTP ${response.status}).`, { status: response.status });
        }
      }
      if (!response.ok || data.error) {
        throw this.toGraphError(response.status, data);
      }
      return data;
    } catch (err) {
      if (err.name === "AbortError") {
        throw new GraphApiError(`Graph API request timed out after ${this.timeoutMs}ms.`, { status: 408 });
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  toGraphError(status, data) {
    const graphError = data?.error || {};
    const graphCode = Number(graphError.code || 0);
    const isRateLimit = status === 429 || RATE_LIMIT_CODES.has(graphCode);
    const isInvalidToken = graphCode === 190 || graphCode === 102 || status === 401;
    const safeMessage = stripSecrets(graphError.message || `Graph API HTTP ${status}`);
    const error = new GraphApiError(safeMessage, {
      status,
      graphCode,
      subcode: graphError.error_subcode || 0,
      type: graphError.type || "",
      fbtraceId: graphError.fbtrace_id || "",
      isRateLimit,
      isInvalidToken
    });
    error.code = isRateLimit ? "RATE_LIMIT" : isInvalidToken ? "INVALID_TOKEN" : "GRAPH_ERROR";
    return error;
  }

  async graphGetAll(path, params = {}, maxItems = 25) {
    const items = [];
    let after;
    while (items.length < maxItems) {
      const page = await this.graphGet(path, {
        ...params,
        limit: Math.min(25, maxItems - items.length),
        after
      });
      const batch = Array.isArray(page.data) ? page.data : [];
      items.push(...batch);
      after = page.paging?.cursors?.after;
      if (!after || batch.length === 0) break;
    }
    return items.slice(0, maxItems);
  }

  async getSystemUser() {
    return this.graphGet("me", { fields: "id,name" });
  }

  async getAccount() {
    if (!this.instagramAccountId) {
      throw new GraphApiError("INSTAGRAM_BUSINESS_ACCOUNT_ID is not configured.", { graphCode: "MISSING_CREDENTIALS" });
    }
    return this.graphGet(this.instagramAccountId, { fields: ACCOUNT_FIELDS });
  }

  async listAssignedInstagramAccounts() {
    const result = await this.graphGet("me/assigned_instagram_accounts", { fields: "id,username" });
    const accounts = Array.isArray(result.data) ? result.data.map(item => ({
      id: item.id || "",
      username: item.username || ""
    })) : [];
    return { checked: true, count: accounts.length, accounts };
  }

  async getPageRelationship() {
    if (!this.pageId) {
      throw new GraphApiError("FACEBOOK_PAGE_ID is not configured.", { graphCode: "MISSING_CREDENTIALS" });
    }
    const page = await this.graphGet(this.pageId, {
      fields: "id,name,instagram_business_account{id,username}"
    });
    const linkedId = page.instagram_business_account?.id || "";
    return {
      pageId: page.id,
      pageName: page.name || "",
      linkedInstagramId: linkedId,
      linkedUsername: page.instagram_business_account?.username || "",
      matches: linkedId !== "" && linkedId === String(this.instagramAccountId)
    };
  }

  async listOwnMedia(options = {}) {
    const limit = Math.max(1, Number(options.limit) || 25);
    return this.graphGetAll(`${this.instagramAccountId}/media`, { fields: MEDIA_FIELDS }, limit);
  }

  async getAccountInsights() {
    const daily = await this.graphGet(`${this.instagramAccountId}/insights`, {
      metric: "reach,follower_count",
      period: "day"
    });
    let totals = null;
    let totalsError = null;
    try {
      totals = await this.graphGet(`${this.instagramAccountId}/insights`, {
        metric: "views,accounts_engaged,total_interactions",
        metric_type: "total_value",
        period: "day"
      });
    } catch (err) {
      totalsError = {
        message: err.message,
        code: err.code || "GRAPH_ERROR",
        isRateLimit: Boolean(err.isRateLimit)
      };
    }
    return { daily: daily.data || [], totals: totals?.data || [], totalsError };
  }

  async getMediaInsights(mediaId) {
    const result = await this.graphGet(`${mediaId}/insights`, {
      metric: "reach,likes,comments,saved,shares,total_interactions"
    });
    return result.data || [];
  }

  async readInsightMetrics(mediaId, metrics) {
    const requested = [...metrics];
    const paramsFor = (names) => ({ metric: names.join(","), period: "lifetime" });
    const readOnce = async (names) => {
      try {
        return await this.graphGet(`${mediaId}/insights`, paramsFor(names));
      } catch (err) {
        if (err.graphCode !== 1) throw err;
        await new Promise(resolve => setTimeout(resolve, 400));
        return this.graphGet(`${mediaId}/insights`, paramsFor(names));
      }
    };
    try {
      const data = await readOnce(requested);
      return { rows: data.data || [], unavailable: [] };
    } catch (err) {
      if (err.isRateLimit || err.isInvalidToken) throw err;
      if (requested.length === 1) {
        return {
          rows: [],
          unavailable: [{ name: requested[0], reason: err.message, graphCode: err.graphCode }]
        };
      }
      const rows = [];
      const unavailable = [];
      for (const name of requested) {
        try {
          const data = await this.graphGet(`${mediaId}/insights`, paramsFor([name]));
          const batch = data.data || [];
          rows.push(...batch);
          if (!batch.length) unavailable.push({ name, reason: "no_data" });
        } catch (one) {
          if (one.isRateLimit) throw one;
          unavailable.push({ name, reason: one.message, graphCode: one.graphCode || 0 });
        }
      }
      return { rows, unavailable };
    }
  }

  async readSupportedInsights(mediaId, mediaProductType, retrievedAt) {
    const { metricsForProduct, parseInsightSnapshot } = require("./instagram-insights");
    const requested = metricsForProduct(mediaProductType);
    const read = await this.readInsightMetrics(mediaId, requested);
    return parseInsightSnapshot({ ...read, requested, retrievedAt });
  }

  async listComments(mediaId, options = {}) {
    const limit = Math.max(1, Number(options.limit) || 50);
    return this.graphGetAll(`${mediaId}/comments`, { fields: COMMENT_FIELDS }, limit);
  }

  async debugToken() {
    if (!this.appId || !this.appSecret) {
      return {
        checked: false,
        reason: "META_APP_ID and META_APP_SECRET are required for debug_token. Reads can continue without them."
      };
    }
    const url = new URL(`${this.host}/${this.version}/debug_token`);
    url.searchParams.set("input_token", this.accessToken);
    url.searchParams.set("access_token", `${this.appId}|${this.appSecret}`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal
      });
      const raw = await response.text();
      let data = {};
      try { data = raw ? JSON.parse(raw) : {}; } catch (_) {
        throw new GraphApiError(`debug_token returned non-JSON (HTTP ${response.status}).`, { status: response.status });
      }
      if (!response.ok || data.error) throw this.toGraphError(response.status, data);
      const info = data.data || {};
      const scopes = Array.isArray(info.scopes) ? info.scopes : [];
      const granted = new Set(scopes);
      return {
        checked: true,
        isValid: info.is_valid === true,
        type: info.type || "",
        expiresAt: info.expires_at || 0,
        scopes,
        missingReadPermissions: READ_PERMISSIONS.filter(scope => !granted.has(scope)),
        missingWritePermissions: WRITE_PERMISSIONS.filter(scope => !granted.has(scope))
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async discoverAssignedAccounts() {
    try {
      return await this.listAssignedInstagramAccounts();
    } catch (err) {
      return {
        checked: false,
        count: 0,
        accounts: [],
        code: err.code || "GRAPH_ERROR",
        message: stripSecrets(err.message)
      };
    }
  }

  async requestJson(url, options, timeoutMs = this.timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchImpl(String(url), { ...options, signal: controller.signal });
      const raw = await response.text();
      let data = {};
      if (raw) {
        try {
          data = JSON.parse(raw);
        } catch (_) {
          throw new GraphApiError(`Graph API returned non-JSON (HTTP ${response.status}).`, { status: response.status });
        }
      }
      if (!response.ok || data.error) {
        throw this.toGraphError(response.status, data);
      }
      return data;
    } catch (err) {
      if (err.name === "AbortError") {
        throw new GraphApiError(`Graph API request timed out after ${timeoutMs}ms.`, { status: 408 });
      }
      if (err instanceof GraphApiError) throw err;
      throw new GraphApiError(stripSecrets(err.message), { status: err.status || 0 });
    } finally {
      clearTimeout(timer);
    }
  }

  async graphPost(path, fields = {}) {
    if (!this.accessToken) {
      const error = new GraphApiError("INSTAGRAM_ACCESS_TOKEN is not configured.", { graphCode: "MISSING_CREDENTIALS" });
      error.code = "MISSING_CREDENTIALS";
      throw error;
    }
    const url = new URL(`${this.host}/${this.version}/${String(path).replace(/^\//, "")}`);
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined && value !== null && value !== "") body.set(key, String(value));
    }
    body.set("access_token", this.accessToken);
    if (this.requireAppSecretProof) {
      if (!this.appSecret) {
        throw new GraphApiError("META_APPSECRET_PROOF=true requires META_APP_SECRET.", { graphCode: "MISSING_APP_SECRET" });
      }
      body.set("appsecret_proof", appSecretProof(this.accessToken, this.appSecret));
    }
    return this.requestJson(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString()
    });
  }

  async uploadResumable(uri, bytes) {
    const body = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    const data = await this.requestJson(uri, {
      method: "POST",
      headers: {
        Authorization: `OAuth ${this.accessToken}`,
        offset: "0",
        file_size: String(body.length),
        "Content-Type": "application/octet-stream"
      },
      body
    }, this.uploadTimeoutMs);
    if (data.success !== true) {
      throw new GraphApiError("Instagram resumable upload did not succeed.", { graphCode: "UPLOAD_FAILED" });
    }
    return data;
  }

  async waitUntilFinished(containerId) {
    for (let attempt = 0; attempt < this.containerPolls; attempt += 1) {
      const status = await this.graphGet(containerId, { fields: "status_code" });
      if (status.status_code === "FINISHED") return status;
      if (status.status_code === "ERROR" || status.status_code === "EXPIRED") {
        const error = new GraphApiError(`Instagram media container ${status.status_code}.`, { graphCode: status.status_code });
        error.code = status.status_code;
        throw error;
      }
      if (this.containerPollDelayMs) {
        await new Promise(resolve => setTimeout(resolve, this.containerPollDelayMs));
      }
    }
    const error = new GraphApiError("Instagram media container was not ready.", { graphCode: "CONTAINER_TIMEOUT" });
    error.code = "CONTAINER_TIMEOUT";
    throw error;
  }

  async publishCreation(creationId) {
    return this.graphPost(`${this.instagramAccountId}/media_publish`, { creation_id: creationId });
  }

  async publishPreparedMedia({ format, caption, files }) {
    const gate = this.blockWrite("publish");
    if (gate.blocked) {
      const error = new GraphApiError("Instagram publishing is not enabled.", { graphCode: gate.reason });
      error.code = gate.reason;
      throw error;
    }
    if ((files || []).some(file => media.shopifyMediaBlocked(file))) {
      const error = new GraphApiError("Shopify catalog images are not Instagram feed content.", { graphCode: "SHOPIFY_MEDIA_BLOCKED" });
      error.code = "SHOPIFY_MEDIA_BLOCKED";
      throw error;
    }
    if (format === "reel") {
      const video = files[0] || {};
      const cover = files.find(file => file.role === "cover" || file.cover === true) || files[1];
      const aiFields = video.aiGenerated ? { is_ai_generated: "true" } : {};
      // Prefer public video_url + cover_url (Meta curls both). Fall back to
      // resumable local upload when no public video URL is available.
      if (video.url) {
        const created = await this.graphPost(`${this.instagramAccountId}/media`, {
          media_type: "REELS",
          video_url: video.url,
          caption,
          share_to_feed: "true",
          ...(cover?.url ? { cover_url: cover.url } : { thumb_offset: "0" }),
          ...aiFields
        });
        await this.waitUntilFinished(created.id);
        return this.publishCreation(created.id);
      }
      const created = await this.graphPost(`${this.instagramAccountId}/media`, {
        media_type: "REELS",
        upload_type: "resumable",
        caption,
        share_to_feed: "true",
        ...(cover?.url ? { cover_url: cover.url } : { thumb_offset: "0" }),
        ...aiFields
      });
      await this.uploadResumable(created.uri, video.bytes);
      await this.waitUntilFinished(created.id);
      return this.publishCreation(created.id);
    }
    if (format === "image") {
      if (!files[0] || !files[0].url) {
        const error = new GraphApiError("Instagram image containers require a public image_url. Resumable upload is for video.", { graphCode: "IMAGE_URL_REQUIRED" });
        error.code = "IMAGE_URL_REQUIRED";
        throw error;
      }
      const created = await this.graphPost(`${this.instagramAccountId}/media`, {
        image_url: files[0].url,
        caption,
        ...(files[0].altText ? { alt_text: files[0].altText } : {}),
        ...(files[0].aiGenerated ? { is_ai_generated: "true" } : {})
      });
      await this.waitUntilFinished(created.id);
      return this.publishCreation(created.id);
    }
    if (format === "carousel") {
      const children = [];
      for (const file of files) {
        if (!file.url) {
          const error = new GraphApiError("Instagram carousel images require a public image_url. Resumable upload is for video.", { graphCode: "IMAGE_URL_REQUIRED" });
          error.code = "IMAGE_URL_REQUIRED";
          throw error;
        }
        const created = await this.graphPost(`${this.instagramAccountId}/media`, {
          image_url: file.url,
          is_carousel_item: "true",
          ...(file.altText ? { alt_text: file.altText } : {})
        });
        await this.waitUntilFinished(created.id);
        children.push(created.id);
      }
      const parent = await this.graphPost(`${this.instagramAccountId}/media`, {
        media_type: "CAROUSEL",
        caption,
        children: children.join(","),
        ...((files[0] && files[0].aiGenerated) ? { is_ai_generated: "true" } : {})
      });
      await this.waitUntilFinished(parent.id);
      return this.publishCreation(parent.id);
    }
    const error = new GraphApiError(`Unsupported Instagram format: ${format}`, { graphCode: "UNSUPPORTED_FORMAT" });
    error.code = "UNSUPPORTED_FORMAT";
    throw error;
  }

  async validateConnection() {
    const missing = this.missingCredentials();
    if (missing.length) {
      return { ok: false, code: "MISSING_CREDENTIALS", missing };
    }

    try {
      const [systemUser, account, permissions, discovery] = await Promise.all([
        this.getSystemUser(),
        this.getAccount(),
        this.debugToken(),
        this.discoverAssignedAccounts()
      ]);
      const identity = {
        systemUser: { id: systemUser.id, name: systemUser.name || "" },
        account,
        permissions,
        discovery
      };

      if (permissions.checked && permissions.isValid === false) {
        return { ok: false, code: "INVALID_TOKEN", permissions };
      }
      if (!permissions.checked) {
        return {
          ok: false,
          code: "PERMISSIONS_UNVERIFIED",
          message: permissions.reason || "Instagram permissions could not be checked.",
          ...identity
        };
      }
      if (permissions.missingReadPermissions.length) {
        return {
          ok: false,
          code: "MISSING_PERMISSIONS",
          missing: permissions.missingReadPermissions,
          ...identity
        };
      }
      if (!account || String(account.id || "") !== String(this.instagramAccountId) || !account.username) {
        return { ok: false, code: "ACCOUNT_ID_MISMATCH", ...identity };
      }
      if (normalizeUsername(account.username) !== this.expectedUsername) {
        return {
          ok: false,
          code: "USERNAME_MISMATCH",
          expectedUsername: this.expectedUsername,
          ...identity
        };
      }

      return { ok: true, code: "CONNECTED", ...identity };
    } catch (err) {
      if (err.isInvalidToken || err.code === "INVALID_TOKEN") {
        return { ok: false, code: "INVALID_TOKEN", message: err.message };
      }
      if (err.isRateLimit || err.code === "RATE_LIMIT") {
        return { ok: false, code: "RATE_LIMIT", message: err.message, retryAfterMs: 60000 };
      }
      const permissionDenied = err.graphCode === 10 || err.graphCode === 200 || err.graphCode === 283;
      if (permissionDenied) {
        return { ok: false, code: "MISSING_PERMISSIONS", message: err.message };
      }
      return { ok: false, code: err.code || "GRAPH_ERROR", message: stripSecrets(err.message) };
    }
  }
}

function createClientFromConfig(config, overrides = {}) {
  return new InstagramGraphClient({
    version: overrides.version || config.META_GRAPH_API_VERSION,
    accessToken: overrides.accessToken ?? config.INSTAGRAM_ACCESS_TOKEN,
    appId: overrides.appId ?? config.META_APP_ID,
    appSecret: overrides.appSecret ?? config.META_APP_SECRET,
    instagramAccountId: overrides.instagramAccountId ?? config.INSTAGRAM_BUSINESS_ACCOUNT_ID,
    expectedUsername: overrides.expectedUsername ?? config.INSTAGRAM_USERNAME,
    pageId: overrides.pageId ?? config.FACEBOOK_PAGE_ID,
    requireAppSecretProof: overrides.requireAppSecretProof ?? config.META_APPSECRET_PROOF,
    publishEnabled: overrides.publishEnabled ?? config.PUBLISH_ENABLED,
    commentsWriteEnabled: overrides.commentsWriteEnabled ?? config.COMMENTS_WRITE_ENABLED,
    messagingEnabled: overrides.messagingEnabled ?? config.MESSAGING_ENABLED,
    fetchImpl: overrides.fetchImpl,
    timeoutMs: overrides.timeoutMs,
    uploadTimeoutMs: overrides.uploadTimeoutMs,
    containerPolls: overrides.containerPolls,
    containerPollDelayMs: overrides.containerPollDelayMs
  });
}

module.exports = {
  DEFAULT_VERSION,
  GRAPH_HOST,
  EXPECTED_USERNAME,
  READ_PERMISSIONS,
  WRITE_PERMISSIONS,
  GraphApiError,
  InstagramGraphClient,
  createClientFromConfig,
  stripSecrets
};

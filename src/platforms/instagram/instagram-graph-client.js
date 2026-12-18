/**
 * Minimal Meta Instagram Graph API client for content publishing.
 * Secrets are read from env only; never logged.
 */

const CONFIG = require("../../../config");
const logger = require("../../logging/logger");

function redact(value) {
  if (!value) return "";
  const s = String(value);
  if (s.length <= 8) return "***";
  return `${s.slice(0, 4)}…${s.slice(-2)}`;
}

class InstagramGraphClient {
  constructor(options = {}) {
    this.accessToken = options.accessToken || CONFIG.META_ACCESS_TOKEN || "";
    this.igUserId = options.igUserId || CONFIG.IG_USER_ID || "";
    this.apiVersion = options.apiVersion || CONFIG.META_GRAPH_API_VERSION || "v22.0";
    this.host = (options.host || CONFIG.META_GRAPH_HOST || "graph.facebook.com").replace(/^https?:\/\//, "");
    this.ruploadHost = (options.ruploadHost || CONFIG.META_RUPLOAD_HOST || "rupload.facebook.com").replace(/^https?:\/\//, "");
    this.fetchImpl = options.fetchImpl || global.fetch;
  }

  isConfigured() {
    return Boolean(this.accessToken && this.igUserId);
  }

  configSummary() {
    return {
      configured: this.isConfigured(),
      igUserId: this.igUserId ? redact(this.igUserId) : null,
      hasToken: Boolean(this.accessToken),
      apiVersion: this.apiVersion,
      host: this.host
    };
  }

  graphUrl(path, query = {}) {
    const u = new URL(`https://${this.host}/${this.apiVersion}/${String(path).replace(/^\//, "")}`);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null || v === "") continue;
      u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  async request(method, path, { query = {}, body, headers = {}, host } = {}) {
    if (!this.accessToken) {
      throw new Error("META_ACCESS_TOKEN is not configured");
    }
    const urlHost = host || this.host;
    const url = host
      ? `https://${host}/${String(path).replace(/^\//, "")}`
      : this.graphUrl(path, query);

    const finalHeaders = {
      Authorization: `Bearer ${this.accessToken}`,
      ...headers
    };

    let payload = body;
    if (body && !(body instanceof Buffer) && typeof body === "object" && !headers["Content-Type"]) {
      finalHeaders["Content-Type"] = "application/json";
      payload = JSON.stringify(body);
    }

    logger.info(`IG Graph ${method} ${path}`, {
      action: "IG_GRAPH_REQUEST",
      host: urlHost,
      hasBody: Boolean(body)
    });

    const res = await this.fetchImpl(url, {
      method,
      headers: finalHeaders,
      body: method === "GET" || method === "HEAD" ? undefined : payload
    });

    const raw = await res.text();
    let data;
    try {
      data = raw ? JSON.parse(raw) : {};
    } catch {
      data = { raw: raw.slice(0, 500) };
    }

    if (!res.ok) {
      const msg = data?.error?.message || data?.message || raw.slice(0, 300);
      const err = new Error(`Instagram Graph API HTTP ${res.status}: ${msg}`);
      err.status = res.status;
      err.graphError = data?.error || null;
      throw err;
    }
    return data;
  }

  /**
   * Create an image media container.
   */
  async createImageContainer({ imageUrl, caption, altText, isCarouselItem = false, isAiGenerated = false }) {
    if (!this.igUserId) throw new Error("IG_USER_ID is not configured");
    if (!imageUrl) throw new Error("imageUrl is required for image containers");

    const body = {
      image_url: imageUrl,
      is_carousel_item: isCarouselItem || undefined,
      caption: isCarouselItem ? undefined : caption,
      alt_text: altText || undefined,
      is_ai_generated: isAiGenerated || undefined
    };

    return this.request("POST", `${this.igUserId}/media`, {
      body: Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined))
    });
  }

  /**
   * Create a video / reels / stories container (public URL or resumable).
   */
  async createVideoContainer({
    videoUrl,
    caption,
    mediaType = "REELS",
    isCarouselItem = false,
    coverUrl,
    shareToFeed = true,
    uploadType,
    isAiGenerated = false
  }) {
    if (!this.igUserId) throw new Error("IG_USER_ID is not configured");
    const type = String(mediaType || "REELS").toUpperCase();

    const body = {
      media_type: type,
      video_url: videoUrl || undefined,
      caption: isCarouselItem ? undefined : caption,
      is_carousel_item: isCarouselItem || undefined,
      cover_url: coverUrl || undefined,
      share_to_feed: type === "REELS" ? shareToFeed : undefined,
      upload_type: uploadType || undefined,
      is_ai_generated: isAiGenerated || undefined
    };

    return this.request("POST", `${this.igUserId}/media`, {
      body: Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined))
    });
  }

  async createCarouselContainer({ children, caption, isAiGenerated = false }) {
    if (!this.igUserId) throw new Error("IG_USER_ID is not configured");
    if (!Array.isArray(children) || children.length < 2) {
      throw new Error("Carousel requires at least 2 child container ids");
    }
    return this.request("POST", `${this.igUserId}/media`, {
      body: Object.fromEntries(
        Object.entries({
          media_type: "CAROUSEL",
          children: children.join(","),
          caption: caption || undefined,
          is_ai_generated: isAiGenerated || undefined
        }).filter(([, v]) => v !== undefined)
      )
    });
  }

  async getContainerStatus(containerId) {
    return this.request("GET", String(containerId), {
      query: { fields: "status_code,status" }
    });
  }

  async waitUntilFinished(containerId, {
    intervalMs = CONFIG.IG_CONTAINER_POLL_MS || 15_000,
    maxAttempts = CONFIG.IG_CONTAINER_POLL_MAX || 20
  } = {}) {
    let last = null;
    for (let i = 0; i < maxAttempts; i += 1) {
      last = await this.getContainerStatus(containerId);
      const code = String(last.status_code || last.status || "").toUpperCase();
      if (code === "FINISHED" || code === "PUBLISHED") return last;
      if (code === "ERROR" || code === "EXPIRED") {
        const err = new Error(`Media container ${containerId} status=${code}`);
        err.containerStatus = last;
        throw err;
      }
      await new Promise((r) => setTimeout(r, intervalMs));
    }
    const err = new Error(`Timed out waiting for container ${containerId} (last=${JSON.stringify(last)})`);
    err.containerStatus = last;
    throw err;
  }

  async publishContainer(creationId) {
    if (!this.igUserId) throw new Error("IG_USER_ID is not configured");
    if (!creationId) throw new Error("creationId is required");
    return this.request("POST", `${this.igUserId}/media_publish`, {
      body: { creation_id: creationId }
    });
  }

  /**
   * Resumable binary upload for local video files (Facebook Login / Unified Login path).
   */
  async resumableUploadVideo(containerId, { fileBuffer, fileSize, fileUrl, offset = 0 }) {
    if (!containerId) throw new Error("containerId is required for resumable upload");
    const path = `ig-api-upload/${this.apiVersion}/${containerId}`;
    const headers = {
      Authorization: `OAuth ${this.accessToken}`,
      offset: String(offset)
    };

    if (fileUrl) {
      headers.file_url = fileUrl;
      return this.request("POST", path, { host: this.ruploadHost, headers, body: "" });
    }

    if (!fileBuffer) throw new Error("fileBuffer or fileUrl required for resumable upload");
    headers.file_size = String(fileSize || fileBuffer.length);
    headers["Content-Type"] = "application/octet-stream";
    return this.request("POST", path, {
      host: this.ruploadHost,
      headers,
      body: fileBuffer
    });
  }

  async getContentPublishingLimit() {
    if (!this.igUserId) throw new Error("IG_USER_ID is not configured");
    return this.request("GET", `${this.igUserId}/content_publishing_limit`, {
      query: { fields: "quota_usage,config" }
    });
  }
}

module.exports = InstagramGraphClient;

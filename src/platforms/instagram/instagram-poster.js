/**
 * WearKora Instagram Graph publisher.
 * Publishes IMAGE / REELS / CAROUSEL via Meta Content Publishing API.
 *
 * Safety: respects DRY_RUN / POSTING_ENABLED / APPROVAL_MODE.
 * Does not invent or log secrets.
 */

const fs = require("fs");
const path = require("path");
const CONFIG = require("../../../config");
const logger = require("../../logging/logger");
const stateStore = require("../../storage/state-store");
const InstagramGraphClient = require("./instagram-graph-client");
const assets = require("./instagram-assets");
const { prepareImage, prepareVideo } = require("./instagram-media-prepare");
const {
  validateImageFile,
  validateVideoFile,
  validateCarouselItems,
  isProbablyUrl
} = require("./instagram-media-validator");
const { generateCaption } = require("./instagram-captions");

function safetyFlags(options = {}) {
  return {
    dryRun: options.dryRun !== undefined ? options.dryRun : CONFIG.DRY_RUN,
    postingEnabled:
      options.postingEnabled !== undefined ? options.postingEnabled : CONFIG.POSTING_ENABLED,
    approvalMode:
      options.approvalMode !== undefined ? options.approvalMode : CONFIG.APPROVAL_MODE
  };
}

function shouldSimulate(flags) {
  return flags.dryRun || !flags.postingEnabled || flags.approvalMode;
}

class InstagramPoster {
  constructor(options = {}) {
    this.client = options.client || new InstagramGraphClient(options);
  }

  resolvePublicMediaUrl(localOrUrl) {
    if (isProbablyUrl(localOrUrl)) return String(localOrUrl).trim();
    const mapped = assets.toPublicUrl(localOrUrl);
    if (mapped) return mapped;
    return null;
  }

  async prepareStillForPublish(filePath) {
    const prepared = prepareImage(filePath);
    if (!prepared.validation.ok) {
      const err = new Error(
        `Image failed IG validation: ${(prepared.validation.errors || []).join("; ")}`
      );
      err.validation = prepared.validation;
      throw err;
    }
    return prepared;
  }

  async prepareVideoForPublish(filePath, mediaType = "REELS") {
    const prepared = prepareVideo(filePath, {
      mediaType,
      forceFitVertical: CONFIG.IG_FORCE_REELS_VERTICAL === true
    });
    if (!prepared.validation.ok) {
      const err = new Error(
        `Video failed IG validation: ${(prepared.validation.errors || []).join("; ")}`
      );
      err.validation = prepared.validation;
      throw err;
    }
    return prepared;
  }

  /**
   * Publish a single image post.
   * options.image: local path or public URL
   * options.kind: content | worn
   */
  async publishImage(options = {}) {
    const flags = safetyFlags(options);
    const kind = options.kind || "content";
    const selected =
      options.image ||
      assets.selectStillAssets({
        count: 1,
        preference: kind === "worn" ? "worn_only" : "content_first"
      })[0];

    if (!selected) {
      return {
        success: false,
        reason: `No ${kind} image found under media/${kind === "worn" ? "worn" : "content"}`
      };
    }

    const caption = await generateCaption({
      caption: options.caption,
      kind,
      productHint: options.productHint
    });

    let localPath = null;
    let imageUrl = null;
    let validation = null;

    if (isProbablyUrl(selected)) {
      imageUrl = selected;
      validation = { ok: true, warnings: ["Remote URL; local format checks skipped"], meta: null };
    } else {
      const prepared = await this.prepareStillForPublish(selected);
      localPath = prepared.path;
      validation = prepared.validation;
      imageUrl = this.resolvePublicMediaUrl(localPath);
    }

    const postId = `ig_img_${Date.now()}`;
    const payload = {
      platform: "instagram",
      format: "IMAGE",
      kind,
      caption,
      imageUrl: imageUrl || null,
      localPath,
      validation
    };

    if (shouldSimulate(flags)) {
      const mode = flags.approvalMode
        ? "APPROVAL_PENDING"
        : flags.dryRun
          ? "DRY_RUN"
          : "POSTING_DISABLED";
      logger.audit("IG_GRAPH_IMAGE_SIMULATED", postId, { ...payload, mode });
      stateStore.recordActionTransition?.("OWN_POST", postId, "INIT", "SIMULATED", payload);
      return {
        success: true,
        simulated: true,
        mode,
        postId,
        ...payload,
        blocker: imageUrl
          ? null
          : "Set IG_MEDIA_PUBLIC_BASE_URL (or pass a public image URL) before live publish"
      };
    }

    if (!this.client.isConfigured()) {
      return {
        success: false,
        reason: "META_ACCESS_TOKEN and IG_USER_ID are required for live publish",
        ...payload
      };
    }
    if (!imageUrl) {
      return {
        success: false,
        reason:
          "Instagram Graph needs a public image_url. Set IG_MEDIA_PUBLIC_BASE_URL or pass https:// image URL.",
        ...payload
      };
    }

    const container = await this.client.createImageContainer({
      imageUrl,
      caption,
      altText: options.altText,
      isAiGenerated: Boolean(options.isAiGenerated)
    });
    const published = await this.client.publishContainer(container.id);
    logger.info(`Published IG image media_id=${published.id}`, { action: "IG_GRAPH_IMAGE_PUBLISHED" });
    stateStore.recordActionTransition?.("OWN_POST", published.id || postId, "INIT", "PUBLISHED", payload);
    return { success: true, mediaId: published.id, containerId: container.id, ...payload };
  }

  /**
   * Publish a Reel from local video or public URL.
   */
  async publishReel(options = {}) {
    const flags = safetyFlags(options);
    const selected = options.video || assets.selectVideoAsset({ explicit: options.video });
    if (!selected) {
      return { success: false, reason: "No video found under media/video" };
    }

    const caption = await generateCaption({
      caption: options.caption,
      kind: "reel",
      productHint: options.productHint
    });

    let localPath = null;
    let videoUrl = null;
    let validation = null;
    let useResumable = Boolean(options.resumable);

    if (isProbablyUrl(selected)) {
      videoUrl = selected;
      validation = { ok: true, warnings: ["Remote URL; local format checks skipped"], meta: null };
    } else {
      const prepared = await this.prepareVideoForPublish(selected, "REELS");
      localPath = prepared.path;
      validation = prepared.validation;
      videoUrl = this.resolvePublicMediaUrl(localPath);
      if (!videoUrl) useResumable = true;
    }

    const postId = `ig_reel_${Date.now()}`;
    const payload = {
      platform: "instagram",
      format: "REELS",
      caption,
      videoUrl: videoUrl || null,
      localPath,
      validation,
      resumable: useResumable
    };

    if (shouldSimulate(flags)) {
      const mode = flags.approvalMode
        ? "APPROVAL_PENDING"
        : flags.dryRun
          ? "DRY_RUN"
          : "POSTING_DISABLED";
      logger.audit("IG_GRAPH_REEL_SIMULATED", postId, { ...payload, mode });
      return {
        success: true,
        simulated: true,
        mode,
        postId,
        ...payload,
        blocker:
          videoUrl || useResumable
            ? null
            : "Provide public video_url, IG_MEDIA_PUBLIC_BASE_URL, or enable resumable local upload"
      };
    }

    if (!this.client.isConfigured()) {
      return {
        success: false,
        reason: "META_ACCESS_TOKEN and IG_USER_ID are required for live publish",
        ...payload
      };
    }

    let container;
    if (useResumable && localPath) {
      container = await this.client.createVideoContainer({
        mediaType: "REELS",
        caption,
        uploadType: "resumable",
        shareToFeed: options.shareToFeed !== false,
        isAiGenerated: Boolean(options.isAiGenerated)
      });
      const buf = fs.readFileSync(localPath);
      await this.client.resumableUploadVideo(container.id, {
        fileBuffer: buf,
        fileSize: buf.length
      });
    } else {
      if (!videoUrl) {
        return {
          success: false,
          reason: "Need public video_url or local file for resumable upload",
          ...payload
        };
      }
      container = await this.client.createVideoContainer({
        mediaType: "REELS",
        videoUrl,
        caption,
        shareToFeed: options.shareToFeed !== false,
        coverUrl: options.coverUrl,
        isAiGenerated: Boolean(options.isAiGenerated)
      });
    }

    await this.client.waitUntilFinished(container.id);
    const published = await this.client.publishContainer(container.id);
    logger.info(`Published IG reel media_id=${published.id}`, { action: "IG_GRAPH_REEL_PUBLISHED" });
    return { success: true, mediaId: published.id, containerId: container.id, ...payload };
  }

  /**
   * Publish carousel from worn/content stills (and optional videos).
   */
  async publishCarousel(options = {}) {
    const flags = safetyFlags(options);
    const preference = options.preference || "worn_first";
    const count = Math.min(20, Math.max(2, Number(options.count) || 3));
    const selected = options.images?.length
      ? options.images
      : assets.selectStillAssets({ count, preference });

    if (!selected || selected.length < 2) {
      return {
        success: false,
        reason: "Carousel needs at least 2 local images (media/worn + media/content) or explicit images[]"
      };
    }

    const caption = await generateCaption({
      caption: options.caption,
      kind: "worn_fit",
      productHint: options.productHint
    });

    const childrenPrepared = [];
    for (const item of selected) {
      if (isProbablyUrl(item)) {
        childrenPrepared.push({
          source: item,
          imageUrl: item,
          validation: { ok: true, warnings: ["Remote URL"], meta: null }
        });
        continue;
      }
      const prepared = await this.prepareStillForPublish(item);
      const imageUrl = this.resolvePublicMediaUrl(prepared.path);
      childrenPrepared.push({
        source: item,
        localPath: prepared.path,
        imageUrl,
        validation: prepared.validation
      });
    }

    const validationSummary = validateCarouselItems(childrenPrepared.map((c) => c.validation));
    const postId = `ig_carousel_${Date.now()}`;
    const payload = {
      platform: "instagram",
      format: "CAROUSEL",
      caption,
      items: childrenPrepared.map((c) => ({
        source: c.source,
        localPath: c.localPath || null,
        imageUrl: c.imageUrl || null,
        ok: c.validation?.ok
      })),
      validationSummary
    };

    if (shouldSimulate(flags)) {
      const mode = flags.approvalMode
        ? "APPROVAL_PENDING"
        : flags.dryRun
          ? "DRY_RUN"
          : "POSTING_DISABLED";
      logger.audit("IG_GRAPH_CAROUSEL_SIMULATED", postId, { ...payload, mode });
      const missingUrls = childrenPrepared.some((c) => !c.imageUrl);
      return {
        success: validationSummary.ok,
        simulated: true,
        mode,
        postId,
        ...payload,
        blocker: missingUrls
          ? "Set IG_MEDIA_PUBLIC_BASE_URL or pass public https image URLs for each carousel item"
          : null,
        reason: validationSummary.ok ? undefined : validationSummary.errors.join("; ")
      };
    }

    if (!validationSummary.ok) {
      return { success: false, reason: validationSummary.errors.join("; "), ...payload };
    }
    if (!this.client.isConfigured()) {
      return {
        success: false,
        reason: "META_ACCESS_TOKEN and IG_USER_ID are required for live publish",
        ...payload
      };
    }
    if (childrenPrepared.some((c) => !c.imageUrl)) {
      return {
        success: false,
        reason: "Every carousel item needs a public image_url (IG_MEDIA_PUBLIC_BASE_URL)",
        ...payload
      };
    }

    const childIds = [];
    for (const child of childrenPrepared) {
      const container = await this.client.createImageContainer({
        imageUrl: child.imageUrl,
        isCarouselItem: true
      });
      childIds.push(container.id);
    }
    const carousel = await this.client.createCarouselContainer({
      children: childIds,
      caption,
      isAiGenerated: Boolean(options.isAiGenerated)
    });
    const published = await this.client.publishContainer(carousel.id);
    logger.info(`Published IG carousel media_id=${published.id}`, {
      action: "IG_GRAPH_CAROUSEL_PUBLISHED"
    });
    return {
      success: true,
      mediaId: published.id,
      containerId: carousel.id,
      childIds,
      ...payload
    };
  }

  /**
   * High-level entry used by CLI / orchestrator.
   * format: image | reel | carousel | auto
   */
  async publish(options = {}) {
    const format = String(options.format || "auto").toLowerCase();
    if (format === "image" || format === "photo") return this.publishImage(options);
    if (format === "reel" || format === "video") return this.publishReel(options);
    if (format === "carousel") return this.publishCarousel(options);

    // auto: reel if video present, else worn carousel if >=2 stills, else single image
    const video = assets.selectVideoAsset();
    if (video && options.preferVideo !== false) {
      return this.publishReel({ ...options, video });
    }
    const stills = assets.selectStillAssets({ count: 3, preference: "worn_first" });
    if (stills.length >= 2) return this.publishCarousel({ ...options, images: stills });
    if (stills.length === 1) return this.publishImage({ ...options, image: stills[0], kind: "worn" });
    return {
      success: false,
      reason: "No publishable assets in media/content, media/worn, or media/video",
      inventory: assets.inventory()
    };
  }
}

module.exports = InstagramPoster;

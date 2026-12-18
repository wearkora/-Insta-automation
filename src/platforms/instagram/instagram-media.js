/**
 * Local WearKORA campaign media for the Instagram Graph publisher.
 * Feed stills are 1080x1350 JPEG. Reels are 1080x1920 H.264, limited-range
 * yuv420p, with AAC. Publishing uploads those bytes; it does not redraw them.
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const FEED_WIDTH = 1080;
const FEED_HEIGHT = 1350;
const REEL_WIDTH = 1080;
const REEL_HEIGHT = 1920;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_REEL_BYTES = 300 * 1024 * 1024;

const CATALOG_FILE = /(signature-flat|form-front|form-alt|origin-hoodie|origin-detail|static-bottle|static-navy|static-black|static-maroon|distort-black|distort-detail)/i;
const BANNED_CAPTION_CLAIM = [/terry/i, /embroider/i, /pre-?shrunk/i, /bio-?wash/i, /\b160\b/, /\b180\b/, /drop 01/i, /piece to piece/i, /will not match/i, /varies piece/i, /not priced at the older/i];
const SHOP_LINE = "🛒 Shop now: https://wearkora.in";

function post(id, format, origin, readiness, files, approval = "pending", extra = {}) {
  const altTexts = Array.isArray(extra.altTexts)
    ? extra.altTexts
    : (extra.altText ? [extra.altText] : []);
  return {
    id,
    format,
    origin,
    readiness,
    approval,
    files,
    altText: extra.altText || altTexts[0] || "",
    altTexts,
    aiGenerated: extra.aiGenerated === true
  };
}

function winterPosts() {
  const file = path.join(__dirname, "../../../content/2026-12-campaign/approval/winter-posts.json");
  if (!fs.existsSync(file)) return [];
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  return Array.isArray(data.posts) ? data.posts : [];
}

const POSTS = [
  post("kora-2026-12-02-product_discovery", "carousel", "worn", "ready", [1, 2, 3, 4].map(n => `carousels/2026-12-02_limited-discovery_slide-0${n}.jpg`), "approved"),
  post("kora-2026-12-06-product_discovery", "carousel", "worn", "ready", [1, 2, 3, 4].map(n => `carousels/2026-12-06_resolve-discovery_slide-0${n}.jpg`), "approved"),
  post("kora-2026-12-10-product_discovery", "carousel", "worn", "ready", [1, 2, 3, 4].map(n => `carousels/2026-12-10_origin-discovery_slide-0${n}.jpg`), "approved"),
  post("kora-2026-12-10-direct_conversions", "image", "worn", "draft", ["static/2026-12-10_resolve-conversions_feed.jpg"]),
  post("kora-2026-12-12-direct_conversions", "image", "worn", "draft", ["static/2026-12-12_limited-conversions_feed.jpg"]),
  post("kora-2026-12-14-streetwear_lifestyle", "image", "worn", "ready", ["static/2026-12-14_signature-lifestyle_feed.jpg"]),
  post("kora-2026-12-04-signature-001", "image", "worn", "ready", ["static/2026-12-04_signature-001-feed.jpg"], "approved", {
    aiGenerated: true,
    altText: "Two separate views of the black KORA Signature 001 graphic oversized tee, shown side by side on a dark studio background. On the left, a man faces the camera, with a small rust KORA mountain mark on the chest. On the right, the back of the same tee: rust-orange KORA wordmark, mountain range and red moon, SIGNATURE 001, Built for what moves you, and KORA India."
  }),
  post("kora-2026-12-12-origin-gsm", "image", "worn", "ready", ["static/2026-12-12_origin-gsm-feed.jpg"], "approved", {
    aiGenerated: true,
    altText: "A man stands with his back to the camera, wearing a black ORIGIN oversized hoodie. The back shows the ORIGIN graphic: a white ink-splash orbital swirl, a plus, the coordinates 27.9881 N, 86.9250 E, and the lines ORIGIN, Everything begins within. On-screen type: 400 GSM, 90 percent cotton 10 percent polyester, and the range 240, 300 and 400 GSM."
  }),
  ...winterPosts().map(item => post(item.id, item.format, "worn", "ready", item.files, "approved", {
    aiGenerated: true,
    altTexts: item.altTexts || []
  }))
];

function readJpegSize(buffer) {
  if (!buffer || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 < buffer.length) {
    if (buffer[offset] !== 0xff) return null;
    const marker = buffer[offset + 1];
    if (marker === 0xd8 || marker === 0x01) {
      offset += 2;
      continue;
    }
    if (marker === 0xd9) break;
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xc2 && marker !== 0xc1) {
      return {
        height: buffer.readUInt16BE(offset + 5),
        width: buffer.readUInt16BE(offset + 7),
        progressive: marker === 0xc2
      };
    }
    offset += 2 + length;
  }
  return null;
}

function assessImage(meta) {
  const issues = [];
  if (!meta || meta.width !== FEED_WIDTH || meta.height !== FEED_HEIGHT) {
    issues.push("dimensions");
  }
  if (meta?.progressive) issues.push("progressive_jpeg");
  if (!Number.isFinite(meta?.bytes) || meta.bytes <= 0 || meta.bytes > MAX_IMAGE_BYTES) {
    issues.push("file_size");
  }
  return issues;
}

function assessVideo(meta) {
  const issues = [];
  if (!meta || meta.width !== REEL_WIDTH || meta.height !== REEL_HEIGHT) issues.push("dimensions");
  if (meta?.videoCodec !== "h264") issues.push("video_codec");
  if (meta?.pixFmt !== "yuv420p") issues.push("pixel_format");
  if (meta?.colorRange && meta.colorRange !== "tv") issues.push("color_range");
  const duration = Number(meta?.duration);
  if (!(duration >= 3 && duration <= 90)) issues.push("duration");
  if (meta?.audioCodec !== "aac") issues.push("audio_codec");
  if (meta?.channels !== 1 && meta?.channels !== 2) issues.push("audio_channels");
  const sampleRate = Number(meta?.sampleRate);
  if (!(sampleRate > 0 && sampleRate <= 48000)) issues.push("sample_rate");
  if (!Number.isFinite(meta?.bytes) || meta.bytes <= 0 || meta.bytes > MAX_REEL_BYTES) issues.push("file_size");
  return issues;
}

function shopifyMediaBlocked(file) {
  const filePath = String(file?.path || "");
  if (/(^|[\\/])source-assets([\\/]|$)/i.test(filePath) || CATALOG_FILE.test(filePath)) return true;
  if (!file?.url) return false;
  try {
    const host = new URL(file.url).hostname.toLowerCase();
    return host === "shopify.com" || host.endsWith(".shopify.com") || host.endsWith(".shopifycdn.com") || host.endsWith(".myshopify.com");
  } catch (_) {
    return false;
  }
}

function assessCaption(caption, contentId = "") {
  const text = String(caption || "").trim();
  const issues = [];
  if (!text) {
    issues.push("caption");
    return issues;
  }
  if (winterPosts().some(item => item.id === contentId)) {
    if (text.length > 2200) issues.push("caption_length");
    return issues;
  }
  if (text.length < 280 || text.length > 2200) issues.push("caption_length");
  const lines = text.split(/\n/).map(line => line.trim()).filter(Boolean);
  const hook = lines[0] || "";
  const gsmRange = contentId === "kora-2026-12-12-origin-gsm";
  const exactCopy = gsmRange || contentId === "kora-2026-12-04-signature-001";
  const hookOk = /^🔥\s+[A-Z0-9][A-Z0-9 '&-]*\|\s*[A-Z0-9][A-Z0-9 '&-]*\s+🔥$/.test(hook)
    || (gsmRange && hook === "🔥 KORA | 240 · 300 · 400 GSM 🔥");
  if (!hookOk) issues.push("caption_hook");
  const attitude = lines[1] || "";
  if (!attitude || attitude.length > 90 || attitude.startsWith("🔥") || attitude.startsWith("🧵")) issues.push("caption_attitude");
  const specAt = lines.findIndex(line => line.startsWith("🧵"));
  const body = lines.slice(2, specAt === -1 ? lines.length : specAt).join(" ");
  const seen = body.split(/(?<=[.!?])\s+/).filter(sentence => sentence && !sentence.startsWith("Made to order") && !sentence.startsWith("Prepaid shipping"));
  if (seen.length < 2 || seen.length > (exactCopy ? 4 : 3)) issues.push("caption_seen");
  if (!lines.some(line => /^🧵\s+\d+\s+GSM/.test(line))) issues.push("caption_specs");
  if (!lines.some(line => /^☁️\s+/.test(line) && /cotton/i.test(line))) issues.push("caption_specs");
  if (!lines.some(line => /^👕\s+Oversized fit$/.test(line))) issues.push("caption_specs");
  if (!lines.some(line => /^📏\s+Sizes\s+/.test(line) || (gsmRange && line === "📏 Hoodies S-XXL · tees S-XXL"))) issues.push("caption_specs");
  if (!lines.some(line => /^🎨\s+/.test(line))) issues.push("caption_specs");
  if (!lines.some(line => /^₹\s+[\d,]+$/.test(line) || (gsmRange && line === "₹ Tees from 899 · ORIGIN + RESOLVE 1599 · LIMITED 1699"))) issues.push("caption_specs");
  if (!lines.includes("Made to order.") || !lines.includes("Prepaid shipping is free.") || !lines.includes(SHOP_LINE)) {
    issues.push("caption_cta");
  }
  if (String(contentId).includes("customer_engagement") && !/comment/i.test(text)) issues.push("caption_cta");
  if (/model is 6/i.test(text)) issues.push("caption_model");
  const tags = (lines[lines.length - 1] || "").split(/\s+/);
  if (lines[lines.length - 1] !== tags.join(" ") || tags.length < 12 || tags.length > 14 || tags[0] !== "#WearKora" || tags[1] !== "#KORA" || tags.some(tag => !/^#[A-Za-z0-9_]+$/.test(tag))) {
    issues.push("caption_hashtags");
  }
  if (BANNED_CAPTION_CLAIM.some(pattern => pattern.test(text))) issues.push("caption_claim");
  if (/origin/i.test(text) && /1,?699/.test(text) && contentId !== "kora-2026-12-12-origin-gsm") issues.push("caption_claim");
  return issues;
}

function captionFor(markdown, contentId) {
  const source = String(markdown || "");
  const start = source.indexOf(`· ${contentId}`);
  if (start < 0) return "";
  const lineEnd = source.indexOf("\n", start);
  const next = source.indexOf("\n## ", lineEnd === -1 ? start : lineEnd);
  const body = source.slice(lineEnd === -1 ? source.length : lineEnd + 1, next === -1 ? source.length : next);
  const caption = body.trim();
  if (contentId === "kora-2026-12-04-signature-001" || contentId === "kora-2026-12-12-origin-gsm" || winterPosts().some(item => item.id === contentId)) {
    return caption.replace(/\r\n/g, "\n");
  }
  return caption;
}

function probeVideoFile(file, ffprobeBin) {
  const raw = execFileSync(ffprobeBin, [
    "-v", "error",
    "-show_entries", "format=duration",
    "-show_entries", "stream=codec_type,codec_name,width,height,pix_fmt,color_range,channels,sample_rate",
    "-of", "json",
    file
  ], { encoding: "utf8" });
  const data = JSON.parse(raw);
  const streams = data.streams || [];
  const video = streams.find(stream => stream.codec_type === "video") || {};
  const audio = streams.find(stream => stream.codec_type === "audio") || {};
  return {
    width: video.width,
    height: video.height,
    videoCodec: video.codec_name,
    pixFmt: video.pix_fmt,
    colorRange: video.color_range || "",
    duration: Number(data.format?.duration),
    audioCodec: audio.codec_name,
    channels: audio.channels,
    sampleRate: Number(audio.sample_rate)
  };
}

function inspectCampaign(root, options = {}) {
  const readFile = options.readFile || (file => fs.readFileSync(file));
  const probe = options.probeVideo || (file => probeVideoFile(file, options.ffprobeBin || process.env.FFPROBE_PATH || "ffprobe"));
  const captions = options.captions ?? fs.readFileSync(path.join(root, "captions", "2026-12-campaign-captions.md"), "utf8");
  const posts = POSTS.map(post => {
    const caption = captionFor(captions, post.id);
    const issues = [];
    const files = [];
    assessCaption(caption, post.id).forEach(issue => issues.push(issue));
    if (post.origin !== "worn") issues.push("shopify_catalog");
    for (const relative of post.files) {
      const full = path.join(root, ...relative.split("/"));
      let bytes;
      try {
        bytes = readFile(full);
      } catch (_) {
        issues.push(`missing:${relative}`);
        continue;
      }
      if (post.format === "reel") {
        let meta;
        try {
          meta = probe(full);
        } catch (_) {
          issues.push(`probe:${relative}`);
          continue;
        }
        const videoIssues = assessVideo({ ...meta, bytes: bytes.length });
        videoIssues.forEach(issue => issues.push(`${relative}:${issue}`));
        files.push({ path: relative, bytes: bytes.length });
      } else {
        const size = readJpegSize(bytes);
        if (!size) {
          issues.push(`${relative}:not_jpeg`);
          continue;
        }
        const imageIssues = assessImage({ ...size, bytes: bytes.length });
        imageIssues.forEach(issue => issues.push(`${relative}:${issue}`));
        files.push({ path: relative, bytes: bytes.length, width: size.width, height: size.height });
      }
    }
    return {
      id: post.id,
      format: post.format,
      origin: post.origin,
      readiness: post.readiness,
      approval: post.approval,
      altText: post.altText || "",
      altTexts: post.altTexts || [],
      aiGenerated: post.aiGenerated === true,
      ok: issues.length === 0,
      issues,
      files,
      caption
    };
  });
  return { ok: posts.every(post => post.ok), posts };
}

function loadPostBytes(root, post) {
  return {
    id: post.id,
    format: post.format,
    caption: post.caption,
    files: post.files.map(file => ({
      path: file.path,
      bytes: fs.readFileSync(path.join(root, ...file.path.split("/")))
    }))
  };
}

module.exports = {
  POSTS,
  readJpegSize,
  assessImage,
  assessVideo,
  captionFor,
  assessCaption,
  shopifyMediaBlocked,
  probeVideoFile,
  inspectCampaign,
  loadPostBytes
};

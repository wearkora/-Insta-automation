/**
 * Resolves WearKora Instagram content assets:
 *   media/content  — catalog / campaign stills
 *   media/worn     — on-body / fit photos
 *   media/video    — reel / motion assets
 */

const fs = require("fs");
const path = require("path");
const CONFIG = require("../../../config");

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const VIDEO_EXTS = new Set([".mp4", ".mov", ".m4v"]);

function mediaRoot() {
  return CONFIG.IG_MEDIA_ROOT || path.resolve(CONFIG.ROOT_DIR, "media");
}

function kindDir(kind) {
  const root = mediaRoot();
  const map = {
    content: CONFIG.IG_CONTENT_DIR || path.join(root, "content"),
    worn: CONFIG.IG_WORN_DIR || path.join(root, "worn"),
    video: CONFIG.IG_VIDEO_DIR || path.join(root, "video"),
    prepared: CONFIG.IG_PREPARED_MEDIA_DIR || path.join(root, "prepared")
  };
  const dir = map[kind];
  if (!dir) throw new Error(`Unknown media kind: ${kind}`);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function listFiles(dir, allowedExts) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => !name.startsWith("."))
    .map((name) => path.join(dir, name))
    .filter((p) => fs.statSync(p).isFile())
    .filter((p) => !allowedExts || allowedExts.has(path.extname(p).toLowerCase()))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
}

function listContentImages() {
  return listFiles(kindDir("content"), IMAGE_EXTS);
}

function listWornImages() {
  return listFiles(kindDir("worn"), IMAGE_EXTS);
}

function listVideos() {
  return listFiles(kindDir("video"), VIDEO_EXTS);
}

/**
 * Pick assets for a post.
 * preference: "worn_first" | "content_first" | "worn_only" | "content_only"
 */
function selectStillAssets({ count = 1, preference = "worn_first", explicit = [] } = {}) {
  if (Array.isArray(explicit) && explicit.length) {
    return explicit.map((p) => path.resolve(p));
  }
  const worn = listWornImages();
  const content = listContentImages();
  let pool = [];
  switch (preference) {
    case "worn_only":
      pool = worn;
      break;
    case "content_only":
      pool = content;
      break;
    case "content_first":
      pool = [...content, ...worn];
      break;
    case "worn_first":
    default:
      pool = [...worn, ...content];
      break;
  }
  return pool.slice(0, Math.max(1, count));
}

function selectVideoAsset({ explicit } = {}) {
  if (explicit) return path.resolve(explicit);
  const videos = listVideos();
  return videos[0] || null;
}

/**
 * Map a local prepared file to a public URL Meta can fetch.
 * Requires IG_MEDIA_PUBLIC_BASE_URL, e.g. https://cdn.example.com/ig
 * File must be reachable at `${base}/${relativeFromMediaRoot}` or basename strategy.
 */
function toPublicUrl(localPath) {
  const abs = path.resolve(localPath);
  const base = (CONFIG.IG_MEDIA_PUBLIC_BASE_URL || "").replace(/\/$/, "");
  if (!base) return null;

  const root = mediaRoot();
  let rel;
  if (abs.startsWith(root)) {
    rel = path.relative(root, abs).split(path.sep).join("/");
  } else {
    rel = path.basename(abs);
  }
  return `${base}/${rel}`;
}

function inventory() {
  return {
    root: mediaRoot(),
    content: listContentImages().map((p) => path.basename(p)),
    worn: listWornImages().map((p) => path.basename(p)),
    video: listVideos().map((p) => path.basename(p))
  };
}

module.exports = {
  mediaRoot,
  kindDir,
  listContentImages,
  listWornImages,
  listVideos,
  selectStillAssets,
  selectVideoAsset,
  toPublicUrl,
  inventory
};

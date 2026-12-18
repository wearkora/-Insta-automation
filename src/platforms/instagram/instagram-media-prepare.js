/**
 * Prepares local media for Instagram Graph publishing:
 * - Convert non-JPEG stills to JPEG
 * - Optionally fit aspect into 4:5–1.91:1
 * - Remux/transcode video to H.264 + AAC MP4 when needed
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const CONFIG = require("../../../config");
const logger = require("../../logging/logger");
const { IMAGE } = require("./instagram-media-specs");
const { validateImageFile, validateVideoFile, probeMedia } = require("./instagram-media-validator");

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function preparedDir() {
  const dir = CONFIG.IG_PREPARED_MEDIA_DIR || path.resolve(CONFIG.ROOT_DIR, "media/prepared");
  ensureDir(dir);
  return dir;
}

function stampName(srcPath, suffix, ext) {
  const base = path.basename(srcPath, path.extname(srcPath)).replace(/[^\w.-]+/g, "_");
  return `${base}_${suffix}_${Date.now()}${ext}`;
}

function runFfmpeg(args) {
  execFileSync("ffmpeg", ["-y", ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024
  });
}

/**
 * Convert / normalize an image for IG feed.
 * Returns { path, validation, converted }
 */
function prepareImage(filePath, options = {}) {
  const input = path.resolve(filePath);
  const initial = validateImageFile(input, { allowNonJpegInput: true });
  if (!fs.existsSync(input)) {
    return { path: input, validation: initial, converted: false };
  }

  const needsJpeg = !IMAGE.formats.includes(path.extname(input).toLowerCase());
  const aspect = initial.meta?.aspect;
  const needsAspect =
    options.fixAspect !== false &&
    aspect != null &&
    (aspect < IMAGE.minAspect || aspect > IMAGE.maxAspect);

  if (!needsJpeg && !needsAspect && initial.ok) {
    return { path: input, validation: initial, converted: false };
  }

  const outPath = path.join(preparedDir(), stampName(input, "igimg", ".jpg"));
  const filters = [];

  // Fit inside allowed aspect window: pad toward nearest valid ratio (4:5 or ~1.91:1).
  if (needsAspect && initial.meta?.width && initial.meta?.height) {
    if (aspect < IMAGE.minAspect) {
      filters.push("scale=1080:1350:force_original_aspect_ratio=decrease");
      filters.push("pad=1080:1350:(ow-iw)/2:(oh-ih)/2:black");
    } else {
      filters.push("scale=1080:566:force_original_aspect_ratio=decrease");
      filters.push("pad=1080:566:(ow-iw)/2:(oh-ih)/2:black");
    }
  } else {
    filters.push(`scale='min(iw,${IMAGE.maxWidth})':-2`);
  }

  const vf = filters.join(",");
  logger.info(`Preparing IG image ${path.basename(input)} -> ${path.basename(outPath)}`, {
    action: "IG_MEDIA_PREPARE_IMAGE",
    needsJpeg,
    needsAspect
  });

  runFfmpeg(["-i", input, "-vf", vf, "-q:v", "2", outPath]);
  const validation = validateImageFile(outPath);
  return { path: outPath, validation, converted: true };
}

/**
 * Ensure video is MP4 H.264 + AAC when probe suggests otherwise.
 */
function prepareVideo(filePath, options = {}) {
  const input = path.resolve(filePath);
  const mediaType = options.mediaType || "REELS";
  const initial = validateVideoFile(input, { mediaType });
  if (!fs.existsSync(input)) {
    return { path: input, validation: initial, converted: false };
  }

  const vcodec = initial.meta?.videoCodec || "";
  const acodec = initial.meta?.audioCodec || "";
  const ext = path.extname(input).toLowerCase();
  const needsTranscode =
    options.forceTranscode === true ||
    ![".mp4", ".mov"].includes(ext) ||
    !/(h264|avc1|hevc|hev1|hvc1)/.test(vcodec) ||
    (acodec && !acodec.includes("aac")) ||
    (!acodec && options.requireAudio !== false);

  if (!needsTranscode && initial.ok) {
    return { path: input, validation: initial, converted: false };
  }

  const outPath = path.join(preparedDir(), stampName(input, "igvid", ".mp4"));
  logger.info(`Preparing IG video ${path.basename(input)} -> ${path.basename(outPath)}`, {
    action: "IG_MEDIA_PREPARE_VIDEO",
    vcodec,
    acodec
  });

  // Keep vertical framing; recommend 1080x1920 for reels when forceFitVertical.
  const args = ["-i", input];
  if (options.forceFitVertical) {
    args.push(
      "-vf",
      "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,fps=30"
    );
  }
  args.push(
    "-c:v", "libx264",
    "-pix_fmt", "yuv420p",
    "-profile:v", "high",
    "-level", "4.1",
    "-b:v", "8M",
    "-maxrate", "10M",
    "-bufsize", "16M",
    "-c:a", "aac",
    "-b:a", "128k",
    "-ar", "48000",
    "-ac", "2",
    "-movflags", "+faststart",
    outPath
  );

  // If source has no audio, generate silent track so IG processing is happier.
  if (!acodec) {
    try {
      const probe = probeMedia(input);
      const duration = Number(probe.format?.duration || 5);
      runFfmpeg([
        "-i", input,
        "-f", "lavfi", "-i", `anullsrc=channel_layout=stereo:sample_rate=48000`,
        "-shortest",
        ...(options.forceFitVertical
          ? ["-vf", "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black,fps=30"]
          : []),
        "-c:v", "libx264", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k",
        "-movflags", "+faststart",
        "-t", String(Math.max(duration, 3)),
        outPath
      ]);
    } catch (err) {
      logger.warn(`Silent-audio remux failed, falling back to standard transcode: ${err.message}`);
      runFfmpeg(args);
    }
  } else {
    runFfmpeg(args);
  }

  const validation = validateVideoFile(outPath, { mediaType });
  return { path: outPath, validation, converted: true };
}

module.exports = {
  prepareImage,
  prepareVideo,
  preparedDir
};

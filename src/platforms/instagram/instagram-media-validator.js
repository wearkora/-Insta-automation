/**
 * Validates local image/video files against Instagram Graph publishing specs.
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { IMAGE, REELS, STORIES_VIDEO, CAROUSEL } = require("./instagram-media-specs");

function probeMedia(filePath) {
  const raw = execFileSync(
    "ffprobe",
    ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath],
    { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }
  );
  return JSON.parse(raw);
}

function pickVideoStream(probe) {
  return (probe.streams || []).find((s) => s.codec_type === "video") || null;
}

function pickAudioStream(probe) {
  return (probe.streams || []).find((s) => s.codec_type === "audio") || null;
}

function parseFps(stream) {
  const rate = stream?.avg_frame_rate || stream?.r_frame_rate || "";
  if (!rate || rate === "0/0") return null;
  const [a, b] = rate.split("/").map(Number);
  if (!b) return Number(a) || null;
  return a / b;
}

function validateAspect(width, height, minAspect, maxAspect) {
  if (!width || !height) return { ok: false, reason: "Missing width/height" };
  const aspect = width / height;
  if (aspect + 1e-6 < minAspect || aspect - 1e-6 > maxAspect) {
    return {
      ok: false,
      reason: `Aspect ${aspect.toFixed(3)} outside allowed ${minAspect.toFixed(3)}–${maxAspect.toFixed(3)} (w=${width} h=${height})`,
      aspect
    };
  }
  return { ok: true, aspect };
}

function validateImageFile(filePath, options = {}) {
  const abs = path.resolve(filePath);
  const errors = [];
  const warnings = [];

  if (!fs.existsSync(abs)) {
    return { ok: false, kind: "image", path: abs, errors: ["File not found"], warnings, meta: null };
  }

  const ext = path.extname(abs).toLowerCase();
  const stat = fs.statSync(abs);
  if (stat.size > IMAGE.maxBytes) {
    errors.push(`Image exceeds ${IMAGE.maxBytes} bytes (${stat.size})`);
  }

  if (!IMAGE.formats.includes(ext) && !options.allowNonJpegInput) {
    errors.push(`Instagram requires JPEG; got ${ext || "(no ext)"}`);
  } else if (!IMAGE.formats.includes(ext) && options.allowNonJpegInput) {
    warnings.push(`Non-JPEG input ${ext}; must be converted before publish`);
  }

  let probe;
  try {
    probe = probeMedia(abs);
  } catch (err) {
    return {
      ok: false,
      kind: "image",
      path: abs,
      errors: [`ffprobe failed: ${err.message}`],
      warnings,
      meta: { bytes: stat.size, ext }
    };
  }

  const stream = pickVideoStream(probe); // images appear as video stream in ffprobe
  const width = Number(stream?.width || 0);
  const height = Number(stream?.height || 0);
  if (width && width < IMAGE.minWidth) warnings.push(`Width ${width} < ${IMAGE.minWidth}; Meta may upscale`);
  if (width && width > IMAGE.maxWidth) warnings.push(`Width ${width} > ${IMAGE.maxWidth}; Meta may downscale`);

  const aspectCheck = validateAspect(width, height, IMAGE.minAspect, IMAGE.maxAspect);
  if (!aspectCheck.ok) errors.push(aspectCheck.reason);

  return {
    ok: errors.length === 0,
    kind: "image",
    path: abs,
    errors,
    warnings,
    meta: {
      bytes: stat.size,
      ext,
      width,
      height,
      aspect: aspectCheck.aspect || (width && height ? width / height : null),
      codec: stream?.codec_name || null
    }
  };
}

function validateVideoFile(filePath, { mediaType = "REELS" } = {}) {
  const abs = path.resolve(filePath);
  const errors = [];
  const warnings = [];
  const specs = String(mediaType).toUpperCase() === "STORIES" ? STORIES_VIDEO : REELS;

  if (!fs.existsSync(abs)) {
    return { ok: false, kind: "video", path: abs, errors: ["File not found"], warnings, meta: null };
  }

  const ext = path.extname(abs).toLowerCase();
  const stat = fs.statSync(abs);
  if (!specs.formats.includes(ext)) {
    errors.push(`Unsupported video container ${ext}; expected ${specs.formats.join("|")}`);
  }
  if (stat.size > specs.maxBytes) {
    errors.push(`Video exceeds ${specs.maxBytes} bytes (${stat.size})`);
  }

  let probe;
  try {
    probe = probeMedia(abs);
  } catch (err) {
    return {
      ok: false,
      kind: "video",
      path: abs,
      errors: [`ffprobe failed: ${err.message}`],
      warnings,
      meta: { bytes: stat.size, ext }
    };
  }

  const v = pickVideoStream(probe);
  const a = pickAudioStream(probe);
  const width = Number(v?.width || 0);
  const height = Number(v?.height || 0);
  const duration = Number(probe.format?.duration || v?.duration || 0);
  const fps = parseFps(v);
  const vcodec = String(v?.codec_name || "").toLowerCase();
  const acodec = String(a?.codec_name || "").toLowerCase();

  if (!v) errors.push("No video stream found");
  if (width > specs.maxWidth) errors.push(`Video width ${width} exceeds ${specs.maxWidth}`);
  if (duration && duration < specs.minDurationSec) {
    errors.push(`Duration ${duration.toFixed(2)}s < minimum ${specs.minDurationSec}s`);
  }
  if (duration && duration > specs.maxDurationSec) {
    errors.push(`Duration ${duration.toFixed(2)}s > maximum ${specs.maxDurationSec}s`);
  }
  if (fps != null && (fps < specs.minFps || fps > specs.maxFps)) {
    errors.push(`FPS ${fps.toFixed(2)} outside ${specs.minFps}–${specs.maxFps}`);
  }
  if (vcodec && !REELS.videoCodecHints.some((h) => vcodec.includes(h.replace(".", "")))) {
    warnings.push(`Video codec "${vcodec}" may fail IG processing; prefer H.264/HEVC`);
  }
  if (!a) {
    warnings.push("No audio stream; Reels usually expect AAC audio");
  } else if (acodec && !acodec.includes("aac")) {
    warnings.push(`Audio codec "${acodec}" may fail IG processing; prefer AAC`);
  }
  if (width && height) {
    const aspect = width / height;
    const target = REELS.recommendedAspect;
    if (Math.abs(aspect - target) > 0.08) {
      warnings.push(`Aspect ${aspect.toFixed(3)} differs from recommended 9:16 (${target.toFixed(3)}); may letterbox/crop`);
    }
  }

  return {
    ok: errors.length === 0,
    kind: "video",
    path: abs,
    errors,
    warnings,
    meta: {
      bytes: stat.size,
      ext,
      width,
      height,
      aspect: width && height ? width / height : null,
      duration,
      fps,
      videoCodec: vcodec || null,
      audioCodec: acodec || null,
      mediaType: String(mediaType).toUpperCase()
    }
  };
}

function validateCarouselItems(results) {
  const errors = [];
  if (!Array.isArray(results) || results.length < CAROUSEL.minItems) {
    errors.push(`Carousel needs at least ${CAROUSEL.minItems} items`);
  }
  if (Array.isArray(results) && results.length > CAROUSEL.maxItems) {
    errors.push(`Carousel supports at most ${CAROUSEL.maxItems} items`);
  }
  const failed = (results || []).filter((r) => !r.ok);
  for (const f of failed) {
    errors.push(`${path.basename(f.path)}: ${(f.errors || []).join("; ")}`);
  }
  return { ok: errors.length === 0, errors };
}

function isProbablyUrl(value) {
  return /^https?:\/\//i.test(String(value || "").trim());
}

module.exports = {
  probeMedia,
  validateImageFile,
  validateVideoFile,
  validateCarouselItems,
  validateAspect,
  isProbablyUrl
};

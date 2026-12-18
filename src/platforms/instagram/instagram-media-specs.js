/**
 * Instagram Graph API media specifications (Content Publishing).
 * Source: Meta Instagram Platform content publishing docs.
 */

const IMAGE = {
  formats: [".jpg", ".jpeg"],
  mimeTypes: ["image/jpeg"],
  maxBytes: 8 * 1024 * 1024,
  minWidth: 320,
  maxWidth: 1440,
  // Aspect ratio width/height must be within 4:5 .. 1.91:1
  minAspect: 4 / 5,
  maxAspect: 1.91 / 1,
  colorSpaceHint: "sRGB"
};

const REELS = {
  formats: [".mp4", ".mov"],
  mimeTypes: ["video/mp4", "video/quicktime"],
  maxBytes: 300 * 1024 * 1024,
  minDurationSec: 3,
  maxDurationSec: 15 * 60,
  maxWidth: 1920,
  minFps: 23,
  maxFps: 60,
  recommendedAspect: 9 / 16,
  videoCodecHints: ["h264", "hevc", "h.264", "avc1", "hev1", "hvc1"],
  audioCodecHints: ["aac"]
};

const STORIES_VIDEO = {
  ...REELS,
  maxBytes: 100 * 1024 * 1024,
  maxDurationSec: 60
};

const CAROUSEL = {
  maxItems: 20,
  minItems: 2
};

const PUBLISH = {
  maxPostsPer24h: 100,
  containerPollIntervalMs: 15_000,
  containerPollMaxAttempts: 20,
  containerExpireHours: 24
};

module.exports = {
  IMAGE,
  REELS,
  STORIES_VIDEO,
  CAROUSEL,
  PUBLISH
};

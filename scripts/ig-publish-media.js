#!/usr/bin/env node
/**
 * WearKora Instagram Graph media publisher CLI.
 *
 * Examples:
 *   node scripts/ig-publish-media.js --inventory
 *   node scripts/ig-publish-media.js --format=image --dry-run
 *   node scripts/ig-publish-media.js --format=carousel --preference=worn_first --dry-run
 *   node scripts/ig-publish-media.js --format=reel --video=./media/video/drop.mp4 --dry-run
 *
 * Live publish requires META_ACCESS_TOKEN, IG_USER_ID, POSTING_ENABLED=true,
 * DRY_RUN=false, APPROVAL_MODE=false, and public media URLs (or resumable video).
 */

const path = require("path");
const CONFIG = require("../config");
const InstagramPoster = require("../src/platforms/instagram/instagram-poster");
const assets = require("../src/platforms/instagram/instagram-assets");
const InstagramGraphClient = require("../src/platforms/instagram/instagram-graph-client");

function parseArgs(argv) {
  const out = { _: [] };
  for (const arg of argv.slice(2)) {
    if (arg.startsWith("--")) {
      const [k, ...rest] = arg.slice(2).split("=");
      out[k] = rest.length ? rest.join("=") : true;
    } else {
      out._.push(arg);
    }
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv);

  if (args.help || args.h) {
    console.log(`WearKora IG Graph publisher

Options:
  --inventory              List media/content, media/worn, media/video
  --format=auto|image|reel|carousel
  --image=PATH_OR_URL
  --video=PATH_OR_URL
  --caption="..."
  --productHint="FORM oversized tee"
  --preference=worn_first|content_first|worn_only|content_only
  --count=3                Carousel item count
  --dry-run / --live
  --status                 Show Graph client config (redacted) + publishing limit if token present
`);
    return;
  }

  if (args.inventory) {
    console.log(JSON.stringify(assets.inventory(), null, 2));
    return;
  }

  const client = new InstagramGraphClient();
  if (args.status) {
    const summary = {
      graph: client.configSummary(),
      dryRun: CONFIG.DRY_RUN,
      postingEnabled: CONFIG.POSTING_ENABLED,
      approvalMode: CONFIG.APPROVAL_MODE,
      mediaPublicBase: CONFIG.IG_MEDIA_PUBLIC_BASE_URL || null,
      inventory: assets.inventory()
    };
    if (client.isConfigured() && args.live) {
      try {
        summary.publishingLimit = await client.getContentPublishingLimit();
      } catch (err) {
        summary.publishingLimitError = err.message;
      }
    }
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const poster = new InstagramPoster({ client });
  const options = {
    format: args.format || "auto",
    image: args.image,
    video: args.video,
    caption: args.caption,
    productHint: args.productHint || args.product || "",
    preference: args.preference || "worn_first",
    count: args.count ? Number(args.count) : undefined,
    dryRun: args.live ? false : args["dry-run"] !== undefined ? true : undefined,
    postingEnabled: args.live ? true : undefined,
    approvalMode: args.live ? false : undefined
  };

  const result = await poster.publish(options);
  console.log(JSON.stringify(result, null, 2));
  if (!result.success) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});

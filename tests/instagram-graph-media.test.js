/**
 * WearKora Instagram Graph media pipeline tests.
 * No live Meta calls; validators + dry-run poster + mock Graph client.
 */

process.env.NODE_ENV = process.env.NODE_ENV || "test";
process.env.DRY_RUN = "true";
process.env.POSTING_ENABLED = "false";
process.env.APPROVAL_MODE = "true";
process.env.META_ACCESS_TOKEN = "";
process.env.IG_USER_ID = "";

const assert = require("assert");
const fs = require("fs");
const path = require("path");

const {
  validateImageFile,
  validateVideoFile,
  validateCarouselItems,
  isProbablyUrl
} = require("../src/platforms/instagram/instagram-media-validator");
const { prepareImage, prepareVideo } = require("../src/platforms/instagram/instagram-media-prepare");
const assets = require("../src/platforms/instagram/instagram-assets");
const { fallbackCaption, loadBrand } = require("../src/platforms/instagram/instagram-captions");
const InstagramGraphClient = require("../src/platforms/instagram/instagram-graph-client");
const InstagramPoster = require("../src/platforms/instagram/instagram-poster");
const CONFIG = require("../config");

const FIX = path.resolve(__dirname, "fixtures/ig-media");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ❌ ${name}`);
    console.error(`     ${err.stack || err.message}`);
  }
}

async function run() {
  console.log("\nWearKora Instagram Graph media tests\n");

  await test("brand config is Wear Kora", () => {
    const brand = loadBrand();
    assert.strictEqual(brand.brand, "Wear Kora");
    assert.ok(String(brand.domain).includes("wearkora"));
  });

  await test("fallback caption prefers WearKora, not CodeAir", () => {
    const caption = fallbackCaption({ kind: "worn", productHint: "FORM tee" });
    assert.ok(/Wear\s*Kora/i.test(caption));
    assert.ok(!/CodeAir|PixelGo/i.test(caption));
  });

  await test("isProbablyUrl detects https", () => {
    assert.strictEqual(isProbablyUrl("https://cdn.example.com/a.jpg"), true);
    assert.strictEqual(isProbablyUrl("./media/worn/a.jpg"), false);
  });

  await test("valid 4:5 JPEG passes image validation", () => {
    const res = validateImageFile(path.join(FIX, "fit-4x5.jpg"));
    assert.strictEqual(res.ok, true, res.errors.join("; "));
    assert.ok(res.meta.width === 1080);
    assert.ok(res.meta.height === 1350);
  });

  await test("wide PNG fails JPEG requirement until prepared", () => {
    const raw = validateImageFile(path.join(FIX, "wide.png"));
    assert.strictEqual(raw.ok, false);
    assert.ok(raw.errors.some((e) => /JPEG/i.test(e)));
  });

  await test("prepareImage converts wide PNG into IG-safe JPEG", () => {
    const prepared = prepareImage(path.join(FIX, "wide.png"));
    assert.strictEqual(prepared.converted, true);
    assert.strictEqual(prepared.validation.ok, true, prepared.validation.errors.join("; "));
    assert.ok(prepared.path.endsWith(".jpg"));
    assert.ok(fs.existsSync(prepared.path));
  });

  await test("valid reel passes video validation", () => {
    const res = validateVideoFile(path.join(FIX, "reel-ok.mp4"), { mediaType: "REELS" });
    assert.strictEqual(res.ok, true, res.errors.join("; "));
    assert.ok(res.meta.duration >= 3);
  });

  await test("too-short reel fails validation", () => {
    const res = validateVideoFile(path.join(FIX, "reel-short.mp4"), { mediaType: "REELS" });
    assert.strictEqual(res.ok, false);
    assert.ok(res.errors.some((e) => /Duration/i.test(e)));
  });

  await test("prepareVideo can remux fixture reel", () => {
    const prepared = prepareVideo(path.join(FIX, "reel-ok.mp4"), { mediaType: "REELS" });
    // Already compliant -> may skip convert
    assert.ok(prepared.validation.ok, prepared.validation.errors.join("; "));
    assert.ok(fs.existsSync(prepared.path));
  });

  await test("carousel validator enforces min items", () => {
    const one = [validateImageFile(path.join(FIX, "fit-4x5.jpg"))];
    const bad = validateCarouselItems(one);
    assert.strictEqual(bad.ok, false);
  });

  await test("asset inventory lists configured folders", () => {
    const inv = assets.inventory();
    assert.ok(inv.root);
    assert.ok(Array.isArray(inv.content));
    assert.ok(Array.isArray(inv.worn));
    assert.ok(Array.isArray(inv.video));
  });

  await test("toPublicUrl maps under IG_MEDIA_PUBLIC_BASE_URL", () => {
    const prev = CONFIG.IG_MEDIA_PUBLIC_BASE_URL;
    CONFIG.IG_MEDIA_PUBLIC_BASE_URL = "https://cdn.wearkora.in/ig";
    const sample = path.join(CONFIG.IG_MEDIA_ROOT, "worn", "sample.jpg");
    const url = assets.toPublicUrl(sample);
    assert.strictEqual(url, "https://cdn.wearkora.in/ig/worn/sample.jpg");
    CONFIG.IG_MEDIA_PUBLIC_BASE_URL = prev;
  });

  await test("dry-run image publish with local fixture", async () => {
    const poster = new InstagramPoster();
    const result = await poster.publishImage({
      image: path.join(FIX, "fit-4x5.jpg"),
      kind: "worn",
      dryRun: true,
      postingEnabled: false,
      approvalMode: true,
      caption: "Wear Kora fit check"
    });
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.simulated, true);
    assert.strictEqual(result.format, "IMAGE");
    assert.ok(result.blocker, "should note missing public base URL");
  });

  await test("dry-run reel publish with local fixture", async () => {
    const poster = new InstagramPoster();
    const result = await poster.publishReel({
      video: path.join(FIX, "reel-ok.mp4"),
      dryRun: true,
      postingEnabled: false,
      approvalMode: false,
      caption: "Wear Kora reel"
    });
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.simulated, true);
    assert.strictEqual(result.format, "REELS");
  });

  await test("mock Graph client publishes image without real network secrets leak", async () => {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      const headers = { ...(init.headers || {}) };
      const auth = headers.Authorization || "";
      // Token may only appear in Authorization header, never in URL/body logs we keep
      const safe = {
        url: String(url),
        method: init.method,
        body: init.body,
        hasAuthHeader: Boolean(auth)
      };
      assert.ok(!String(url).includes("SECRETTOKEN"), "token must not appear in URL");
      assert.ok(!String(init.body || "").includes("SECRETTOKEN"), "token must not appear in body");
      calls.push(safe);
      if (String(url).includes("/media_publish")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: "media_9" }) };
      }
      if (String(url).includes("/media")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ id: "container_1" }) };
      }
      return { ok: true, status: 200, text: async () => "{}" };
    };

    const client = new InstagramGraphClient({
      accessToken: "SECRETTOKEN_abc",
      igUserId: "17841400000000000",
      fetchImpl
    });
    assert.strictEqual(client.isConfigured(), true);
    assert.ok(!JSON.stringify(client.configSummary()).includes("SECRETTOKEN_abc"));

    const poster = new InstagramPoster({ client });
    const result = await poster.publishImage({
      image: "https://cdn.wearkora.in/ig/worn/fit.jpg",
      dryRun: false,
      postingEnabled: true,
      approvalMode: false,
      caption: "Live mock"
    });
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.mediaId, "media_9");
    assert.ok(calls.length >= 2);
  });

  await test("live publish without token fails clearly", async () => {
    const poster = new InstagramPoster({
      client: new InstagramGraphClient({ accessToken: "", igUserId: "" })
    });
    const result = await poster.publishImage({
      image: "https://cdn.wearkora.in/ig/worn/fit.jpg",
      dryRun: false,
      postingEnabled: true,
      approvalMode: false
    });
    assert.strictEqual(result.success, false);
    assert.ok(/META_ACCESS_TOKEN|IG_USER_ID/i.test(result.reason));
  });

  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  if (failed) process.exit(1);
}

run();

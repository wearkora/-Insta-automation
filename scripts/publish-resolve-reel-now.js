/**
 * One-off: publish tonight's silent RESOLVE Reel via Graph video_url + cover_url.
 * Explicit Danish ask only. Does not touch schedule.json or other queued feed posts.
 * Never auto-queue Reels generally.
 *
 * Usage:
 *   node --env-file=.env scripts/publish-resolve-reel-now.js
 */

const fs = require("fs");
const http = require("http");
const path = require("path");
const { spawn } = require("child_process");
const { createClientFromConfig } = require("../src/platforms/instagram/instagram-graph");

const ROOT = path.join(__dirname, "..");
const DEFAULT_ASSETS = path.join(
  process.env.USERPROFILE || process.env.HOME || "",
  "AppData",
  "Local",
  "Cursor",
  "AgentStores",
  "cursor_agent_stores",
  "bc-157c976d-27f7-47e9-a1c4-3c2253f53d89",
  "files",
  "media",
  "2026-12-18_resolve-reel"
);
const ASSETS = process.env.RESOLVE_REEL_ASSETS || DEFAULT_ASSETS;
const VIDEO_NAME = "reel-silent-aac.mp4";
const COVER_NAME = "cover-1080x1920.jpg";
const CAPTION_NAME = "caption.txt";

function contentType(filePath) {
  if (/\.mp4$/i.test(filePath)) return "video/mp4";
  if (/\.jpe?g$/i.test(filePath)) return "image/jpeg";
  if (/\.txt$/i.test(filePath)) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

function serveAssets(dir) {
  const allowed = new Set([`/${VIDEO_NAME}`, `/${COVER_NAME}`]);
  const server = http.createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    if (!allowed.has(pathname) || (req.method !== "GET" && req.method !== "HEAD")) {
      res.writeHead(404);
      res.end();
      return;
    }
    const full = path.join(dir, pathname.slice(1));
    if (!full.startsWith(dir)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const type = contentType(full);
    const stat = fs.statSync(full);
    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": String(stat.size),
      "Cache-Control": "no-store"
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(full).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve(server));
    server.on("error", reject);
  });
}

function watchHost(child, pattern, timeoutMs, exitCode) {
  return new Promise((resolve, reject) => {
    let buffer = "";
    let settled = false;
    const fail = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    };
    const timer = setTimeout(() => {
      child.kill();
      fail(Object.assign(new Error("Timed out waiting for a public media host."), { code: "TUNNEL_TIMEOUT", buffer }));
    }, timeoutMs);
    const watch = chunk => {
      buffer += chunk.toString();
      const match = buffer.match(pattern);
      if (!match || settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ url: match[0], child, buffer });
    };
    child.stdout.on("data", watch);
    child.stderr.on("data", watch);
    child.on("exit", code => {
      fail(Object.assign(new Error(`media host exited ${code}`), { code: exitCode, buffer }));
    });
  });
}

function openCloudflare(port) {
  const binary = path.join(ROOT, "tools", "cloudflared.exe");
  if (!fs.existsSync(binary)) {
    const error = new Error("cloudflared is not installed at tools/cloudflared.exe");
    error.code = "TUNNEL_MISSING";
    throw error;
  }
  const child = spawn(binary, ["tunnel", "--url", `http://127.0.0.1:${port}`, "--no-autoupdate"], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"]
  });
  return watchHost(child, /https:\/\/[a-z0-9-]+\.trycloudflare\.com/, 45000, "TUNNEL_EXIT");
}

function openSshHost(port) {
  const child = spawn("ssh", [
    "-T",
    "-o", "RequestTTY=no",
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ExitOnForwardFailure=yes",
    "-o", "ServerAliveInterval=30",
    "-R", `80:127.0.0.1:${port}`,
    "nokey@localhost.run"
  ], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  return watchHost(child, /https:\/\/[a-z0-9]+\.app\.lhr\.life/, 45000, "SSH_TUNNEL_EXIT");
}

async function publicOk(url, expectType) {
  let last = { ok: false, status: 0, type: "", bytes: 0 };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const response = await fetch(url);
      const bytes = Buffer.from(await response.arrayBuffer());
      const type = response.headers.get("content-type") || "";
      last = {
        ok: response.ok && expectType.test(type) && bytes.length > 1000,
        status: response.status,
        type,
        bytes: bytes.length
      };
      if (last.ok) return last;
    } catch (err) {
      last = { ok: false, status: 0, type: err.cause?.code || err.message || "fetch failed", bytes: 0 };
    }
    await new Promise(resolve => setTimeout(resolve, 3000));
  }
  return last;
}

async function openTunnel(port, videoName, coverName) {
  let last = "no host";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let tunnel;
    try {
      tunnel = await openCloudflare(port);
      const videoCheck = await publicOk(`${tunnel.url}/${videoName}`, /mp4|octet-stream|video/i);
      const coverCheck = await publicOk(`${tunnel.url}/${coverName}`, /jpeg|jpg|image/i);
      // Match carousel publisher: DNS lag (ENOTFOUND) can still work for Meta's fetch.
      if ((videoCheck.ok && coverCheck.ok)
        || videoCheck.type === "ENOTFOUND" || videoCheck.type === "EAI_AGAIN"
        || coverCheck.type === "ENOTFOUND" || coverCheck.type === "EAI_AGAIN") {
        return { tunnel, videoCheck, coverCheck, host: "cloudflare" };
      }
      last = `cloudflare video=${videoCheck.status}/${videoCheck.type} cover=${coverCheck.status}/${coverCheck.type}`;
      tunnel.child.kill();
    } catch (err) {
      if (tunnel) tunnel.child.kill();
      if (err.child) err.child.kill();
      last = err.code || "TUNNEL_EXIT";
    }
  }
  let tunnel;
  try {
    tunnel = await openSshHost(port);
    const videoCheck = await publicOk(`${tunnel.url}/${videoName}`, /mp4|octet-stream|video/i);
    const coverCheck = await publicOk(`${tunnel.url}/${coverName}`, /jpeg|jpg|image/i);
    if (videoCheck.ok && coverCheck.ok) {
      return { tunnel, videoCheck, coverCheck, host: "ssh" };
    }
    last = `ssh video=${videoCheck.status}/${videoCheck.type} cover=${coverCheck.status}/${coverCheck.type}`;
    tunnel.child.kill();
  } catch (err) {
    if (tunnel) tunnel.child.kill();
    last = err.code || "SSH_TUNNEL_EXIT";
  }
  const error = new Error(`Public media host did not return the Reel assets (${last}).`);
  error.code = "MEDIA_HOST_BAD";
  throw error;
}

function loadConfig() {
  // eslint-disable-next-line global-require
  return require("../config");
}

async function main() {
  const videoPath = path.join(ASSETS, VIDEO_NAME);
  const coverPath = path.join(ASSETS, COVER_NAME);
  const captionPath = path.join(ASSETS, CAPTION_NAME);
  for (const file of [videoPath, coverPath, captionPath]) {
    if (!fs.existsSync(file)) {
      console.log(JSON.stringify({ ok: false, success: false, code: "ASSET_MISSING", file }));
      return 1;
    }
  }
  const caption = fs.readFileSync(captionPath, "utf8").replace(/\r\n/g, "\n").trimEnd();
  const config = loadConfig();
  const client = createClientFromConfig(config, {
    publishEnabled: true,
    containerPolls: 60,
    containerPollDelayMs: 3000,
    uploadTimeoutMs: 180000
  });

  const server = await serveAssets(ASSETS);
  const port = server.address().port;
  let tunnel;
  try {
    const hosted = await openTunnel(port, VIDEO_NAME, COVER_NAME);
    tunnel = hosted.tunnel;
    const videoUrl = `${tunnel.url}/${VIDEO_NAME}`;
    const coverUrl = `${tunnel.url}/${COVER_NAME}`;

    let aiLabelViaApi = true;
    let published;
    try {
      published = await client.publishPreparedMedia({
        format: "reel",
        caption,
        files: [
          { url: videoUrl, path: VIDEO_NAME, aiGenerated: true },
          { url: coverUrl, path: COVER_NAME, role: "cover" }
        ]
      });
    } catch (err) {
      const aiUnsupported = /is_ai_generated|AI.?label|unexpected parameter|invalid parameter/i.test(String(err.message || ""));
      if (!aiUnsupported) throw err;
      aiLabelViaApi = false;
      published = await client.publishPreparedMedia({
        format: "reel",
        caption,
        files: [
          { url: videoUrl, path: VIDEO_NAME, aiGenerated: false },
          { url: coverUrl, path: COVER_NAME, role: "cover" }
        ]
      });
    }
    const mediaId = published.id || "";
    let permalink = "";
    let isAiGenerated = null;
    try {
      const media = await client.graphGet(mediaId, {
        fields: "id,permalink,media_type,media_product_type,is_ai_generated"
      });
      permalink = media.permalink || "";
      if (Object.prototype.hasOwnProperty.call(media, "is_ai_generated")) {
        isAiGenerated = media.is_ai_generated;
      }
    } catch (_) {
      try {
        const media = await client.graphGet(mediaId, {
          fields: "id,permalink,media_type,media_product_type"
        });
        permalink = media.permalink || "";
      } catch (__) {}
    }

    console.log(JSON.stringify({
      ok: true,
      success: true,
      executed: true,
      mediaId,
      permalink,
      aiLabelViaApi,
      isAiGenerated,
      manualAiLabelRequired: !aiLabelViaApi,
      manualAiLabelHint: aiLabelViaApi
        ? undefined
        : "Toggle Add AI label in the Instagram app for this Reel.",
      music: "none",
      shareToFeed: true,
      note: "One-off silent RESOLVE Reel. Schedule untouched."
    }, null, 2));
    return 0;
  } catch (err) {
    console.log(JSON.stringify({
      ok: false,
      success: false,
      executed: false,
      code: err.code || err.graphCode || "PUBLISH_FAILED",
      message: String(err.message || "").slice(0, 500)
    }, null, 2));
    return 1;
  } finally {
    if (tunnel) tunnel.child.kill();
    server.close();
  }
}

main().then(code => process.exit(code)).catch(err => {
  console.log(JSON.stringify({ ok: false, success: false, code: err.code || "SCRIPT_ERROR", message: String(err.message || "").slice(0, 400) }));
  process.exit(1);
});

/**
 * Phase 1 tests. HTTP is mocked. No live Meta or xAI calls.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { InstagramGraphClient, GraphApiError } = require("../src/platforms/instagram/instagram-graph");
const insights = require("../src/platforms/instagram/instagram-insights");
const { createXaiResponse, extractOutputText } = require("../src/ai/xai-responses");
const commands = require("../src/platforms/instagram/instagram-commands");
const media = require("../src/platforms/instagram/instagram-media");
const CONFIG = require("../config");
const aiRuntime = require("../src/ai/ai-runtime");

const TOKEN = "test-instagram-token";
const APP_SECRET = "test-app-secret";
const IG_ID = "17890000000000001";
const PAGE_ID = "111222333";

let passed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`ok ${passed} ${name}`);
  } catch (err) {
    console.error(`not ok ${name}`);
    console.error(err && err.stack ? err.stack : err);
    process.exitCode = 1;
  }
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body)
  };
}

function baseClient(fetchImpl, extra = {}) {
  return new InstagramGraphClient({
    version: "v27.0",
    accessToken: TOKEN,
    appId: "123",
    appSecret: APP_SECRET,
    instagramAccountId: IG_ID,
    pageId: PAGE_ID,
    fetchImpl,
    timeoutMs: 2000,
    ...extra
  });
}

function route(map) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, options, href: url });
    const path = parsed.pathname;
    for (const [suffix, handler] of Object.entries(map)) {
      if (path.endsWith(suffix)) return handler(parsed, options);
    }
    return jsonResponse(404, { error: { message: "unmocked", code: 100 } });
  };
  return { fetchImpl, calls };
}

function instagramScopes() {
  return ["instagram_basic", "instagram_manage_comments", "instagram_manage_insights"];
}

function validAccountMap(overrides = {}) {
  return {
    "/me": () => jsonResponse(200, { id: "sys-1", name: "WearKORA System User" }),
    [`/${IG_ID}`]: () => jsonResponse(200, {
      id: IG_ID,
      username: "wearkora.in",
      name: "KORA",
      followers_count: 60,
      media_count: 40
    }),
    "/assigned_instagram_accounts": () => jsonResponse(200, { data: [] }),
    [`/${PAGE_ID}`]: () => jsonResponse(200, {
      id: PAGE_ID,
      name: "WearKORA Page",
      instagram_business_account: { id: IG_ID, username: "wearkora.in" }
    }),
    "/debug_token": () => jsonResponse(200, {
      data: {
        is_valid: true,
        type: "SYSTEM_USER",
        scopes: instagramScopes()
      }
    }),
    ...overrides
  };
}

function pageWasCalled(calls) {
  return calls.some(call => call.url.pathname.endsWith(`/${PAGE_ID}`) || call.url.searchParams.get("fields")?.includes("instagram_business_account"));
}

function memoryStore() {
  const posts = {};
  return {
    state: { posts },
    hasPost(id, platform) {
      return Boolean(posts[`${platform}:${id}`]);
    },
    addDiscoveredPost(post, platform) {
      posts[`${platform}:${post.postId}`] = { ...post, platform, status: "DISCOVERED" };
    },
    updatePostStatus(id, status, extra, platform) {
      Object.assign(posts[`${platform}:${id}`], { status, ...extra });
    }
  };
}

function assertNoSecret(value) {
  const text = JSON.stringify(value);
  assert.strictEqual(text.includes(TOKEN), false);
  assert.strictEqual(text.includes(APP_SECRET), false);
}

async function run() {
  await test("missing credentials do not call Graph", async () => {
    let calls = 0;
    const client = new InstagramGraphClient({
      fetchImpl: async () => { calls += 1; return jsonResponse(200, {}); }
    });
    const result = await client.validateConnection();
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, "MISSING_CREDENTIALS");
    assert.ok(result.missing.includes("INSTAGRAM_ACCESS_TOKEN"));
    assert.strictEqual(calls, 0);
  });

  await test("invalid token is reported without echoing the token", async () => {
    const { fetchImpl } = route(validAccountMap({
      "/me": () => jsonResponse(400, { error: { message: "Invalid OAuth access token.", type: "OAuthException", code: 190 } })
    }));
    const result = await baseClient(fetchImpl, { appSecret: "" }).validateConnection();
    assert.strictEqual(result.code, "INVALID_TOKEN");
    assertNoSecret(result);
  });

  await test("unified login authenticates without a Facebook page id", async () => {
    const { fetchImpl, calls } = route(validAccountMap());
    const result = await baseClient(fetchImpl, { pageId: "" }).validateConnection();
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.code, "CONNECTED");
    assert.strictEqual(result.account.id, IG_ID);
    assert.strictEqual(result.account.username, "wearkora.in");
    assert.strictEqual(result.account.name, "KORA");
    assert.strictEqual(result.account.followers_count, 60);
    assert.strictEqual(result.systemUser.id, "sys-1");
    assert.strictEqual(result.discovery.count, 0);
    assert.strictEqual(pageWasCalled(calls), false);
    assert.ok(calls.every(call => call.url.hostname === "graph.facebook.com"));
    assert.ok(calls.every(call => call.url.pathname.startsWith("/v27.0/")));
    assert.ok(calls.every(call => (call.options.method || "GET") === "GET"));
    assertNoSecret(result);
  });

  await test("authentication succeeds without pages_read_engagement", async () => {
    const { fetchImpl } = route(validAccountMap({
      "/debug_token": () => jsonResponse(200, {
        data: { is_valid: true, type: "SYSTEM_USER", scopes: instagramScopes() }
      })
    }));
    const result = await baseClient(fetchImpl, { pageId: "" }).validateConnection();
    assert.strictEqual(result.ok, true);
    assert.ok(!result.permissions.scopes.includes("pages_read_engagement"));
    assert.ok(!result.permissions.scopes.includes("pages_show_list"));
    assert.deepStrictEqual(result.permissions.missingReadPermissions, []);
  });

  await test("direct account lookup returns wearkora.in", async () => {
    const { fetchImpl, calls } = route(validAccountMap());
    const account = await baseClient(fetchImpl, { pageId: "" }).getAccount();
    assert.strictEqual(account.username, "wearkora.in");
    assert.strictEqual(account.id, IG_ID);
    assert.ok(calls[0].url.pathname.endsWith(`/${IG_ID}`));
    assert.strictEqual(calls.some(call => call.url.pathname.includes(PAGE_ID)), false);
  });

  await test("incorrect account id is rejected", async () => {
    const wrongId = "1784142283906802";
    const { fetchImpl, calls } = route({
      "/me": () => jsonResponse(200, { id: "sys-1", name: "WearKORA System User" }),
      [`/${wrongId}`]: () => jsonResponse(400, {
        error: { message: "Unsupported get request. Object with ID does not exist", code: 100, error_subcode: 33 }
      }),
      "/debug_token": () => jsonResponse(200, { data: { is_valid: true, scopes: instagramScopes() } }),
      "/assigned_instagram_accounts": () => jsonResponse(200, { data: [] })
    });
    const result = await baseClient(fetchImpl, { pageId: "", instagramAccountId: wrongId }).validateConnection();
    assert.strictEqual(result.ok, false);
    assert.notStrictEqual(result.code, "CONNECTED");
    assert.ok(calls.some(call => call.url.pathname.endsWith(`/${wrongId}`)));
    const mismatched = await baseClient(route(validAccountMap({
      [`/${IG_ID}`]: () => jsonResponse(200, { id: "999", username: "wearkora.in", name: "KORA" })
    })).fetchImpl, { pageId: "" }).validateConnection();
    assert.strictEqual(mismatched.ok, false);
    assert.strictEqual(mismatched.code, "ACCOUNT_ID_MISMATCH");
  });

  await test("incorrect username is rejected", async () => {
    const { fetchImpl } = route(validAccountMap({
      [`/${IG_ID}`]: () => jsonResponse(200, {
        id: IG_ID,
        username: "other.account",
        name: "Other",
        followers_count: 1,
        media_count: 1
      })
    }));
    const result = await baseClient(fetchImpl, { pageId: "" }).validateConnection();
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, "USERNAME_MISMATCH");
    assert.strictEqual(result.expectedUsername, "wearkora.in");
  });

  await test("facebook page relationship is not called during instagram authentication", async () => {
    let pageCalls = 0;
    const { fetchImpl, calls } = route(validAccountMap({
      [`/${PAGE_ID}`]: () => {
        pageCalls += 1;
        return jsonResponse(200, { id: PAGE_ID, name: "WearKORA Page" });
      }
    }));
    const result = await baseClient(fetchImpl, { pageId: PAGE_ID }).validateConnection();
    assert.strictEqual(result.ok, true);
    assert.strictEqual(pageCalls, 0);
    assert.strictEqual(pageWasCalled(calls), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(result, "page"), false);
  });

  await test("empty assigned instagram accounts do not block direct account authentication", async () => {
    const { fetchImpl } = route(validAccountMap({
      "/assigned_instagram_accounts": () => jsonResponse(200, { data: [] })
    }));
    const result = await baseClient(fetchImpl, { pageId: "" }).validateConnection();
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.discovery.checked, true);
    assert.strictEqual(result.discovery.count, 0);
    assert.strictEqual(result.account.username, "wearkora.in");
  });

  await test("missing permissions fail closed", async () => {
    const { fetchImpl } = route(validAccountMap({
      "/debug_token": () => jsonResponse(200, {
        data: { is_valid: true, type: "SYSTEM_USER", scopes: ["instagram_basic"] }
      })
    }));
    const result = await baseClient(fetchImpl).validateConnection();
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.code, "MISSING_PERMISSIONS");
    assert.ok(result.missing.includes("instagram_manage_insights"));
  });

  await test("own media is read from the account media edge", async () => {
    const { fetchImpl, calls } = route({
      "/media": () => jsonResponse(200, {
        data: [{ id: "media-1", caption: "Hello", permalink: "https://www.instagram.com/p/abc/", username: "wearkora", media_type: "IMAGE" }]
      })
    });
    const media = await baseClient(fetchImpl).listOwnMedia({ limit: 10 });
    assert.strictEqual(media.length, 1);
    assert.strictEqual(media[0].id, "media-1");
    assert.ok(calls[0].url.pathname.endsWith(`/${IG_ID}/media`));
  });

  await test("scan stores only our own media and skips duplicates", async () => {
    const { fetchImpl } = route({
      "/media": () => jsonResponse(200, {
        data: [
          { id: "media-1", caption: "One", permalink: "https://www.instagram.com/p/abc/" },
          { id: "media-1", caption: "One", permalink: "https://www.instagram.com/p/abc/" }
        ]
      })
    });
    const store = memoryStore();
    const client = baseClient(fetchImpl);
    const first = await commands.scanOwnMedia({ client, stateStore: store, limit: 10, audit: () => {} });
    assert.strictEqual(first.stored, 1);
    const second = await commands.scanOwnMedia({ client, stateStore: store, limit: 10, audit: () => {} });
    assert.strictEqual(second.stored, 0);
    assert.strictEqual(second.existing, 2);
  });

  await test("comments are read from our own media and replies are not sent", async () => {
    const { fetchImpl, calls } = route({
      "/comments": () => jsonResponse(200, {
        data: [{ id: "comment-1", text: "Nice", username: "friend" }]
      })
    });
    const client = baseClient(fetchImpl, { commentsWriteEnabled: false });
    const comments = await client.listComments("media-1");
    assert.strictEqual(comments[0].id, "comment-1");
    assert.strictEqual(client.blockWrite("comment").reason, "WRITE_DISABLED");
    assert.ok(calls.every(call => (call.options.method || "GET") === "GET"));
    assert.ok(calls[0].url.pathname.endsWith("/media-1/comments"));
  });

  await test("account and media insights use read requests", async () => {
    const { fetchImpl, calls } = route({
      "/insights": (url) => {
        const metric = url.searchParams.get("metric");
        return jsonResponse(200, { data: [{ name: metric.split(",")[0], values: [{ value: 1 }] }] });
      }
    });
    const client = baseClient(fetchImpl);
    const account = await client.getAccountInsights();
    const media = await client.getMediaInsights("media-1");
    assert.ok(account.daily.length >= 1);
    assert.ok(media.length >= 1);
    assert.ok(calls.every(call => (call.options.method || "GET") === "GET"));
  });

  await test("Graph rate limits are classified and do not expose the token", async () => {
    const { fetchImpl } = route(validAccountMap({
      "/me": () => jsonResponse(403, { error: { message: "Application request limit reached", code: 4 } })
    }));
    const result = await baseClient(fetchImpl, { appSecret: "" }).validateConnection();
    assert.strictEqual(result.code, "RATE_LIMIT");
    assertNoSecret(result);
  });

  await test("unsupported Graph version is rejected before a request", async () => {
    assert.throws(() => new InstagramGraphClient({ version: "latest", accessToken: TOKEN }), GraphApiError);
  });

  await test("authentication does not send publish, comment, or message writes", async () => {
    const { fetchImpl, calls } = route(validAccountMap());
    const client = baseClient(fetchImpl, {
      pageId: "",
      publishEnabled: false,
      commentsWriteEnabled: false,
      messagingEnabled: false
    });
    const result = await client.validateConnection();
    assert.strictEqual(result.ok, true);
    for (const operation of ["publish", "comment", "message"]) {
      assert.strictEqual(client.blockWrite(operation).network, false);
      assert.strictEqual(client.blockWrite(operation).reason, "WRITE_DISABLED");
    }
    assert.ok(calls.every(call => (call.options.method || "GET") === "GET"));
    assert.ok(calls.every(call => !/\/(media|comments|messages)(\/|$)/.test(call.url.pathname)));
  });

  await test("duplicate critical environment names are reported without their values", async () => {
    const report = CONFIG.findDuplicateEnvKeys([
      "INSTAGRAM_ACCESS_TOKEN=secret-one",
      "INSTAGRAM_BUSINESS_ACCOUNT_ID=17890000000000001",
      "INSTAGRAM_ACCESS_TOKEN=secret-two",
      "PUBLISH_ENABLED=false",
      "UNRELATED_TOKEN=secret-three"
    ].join("\n"));
    assert.deepStrictEqual(report, [{ name: "INSTAGRAM_ACCESS_TOKEN", count: 2 }]);
    assert.strictEqual(JSON.stringify(report).includes("secret"), false);
    assert.strictEqual(JSON.stringify(report).includes("17890000000000001"), false);
  });

  await test("write operations stay off the network while disabled", async () => {
    let calls = 0;
    const client = baseClient(async () => { calls += 1; return jsonResponse(200, {}); }, {
      publishEnabled: false,
      commentsWriteEnabled: false,
      messagingEnabled: false
    });
    for (const operation of ["publish", "comment", "message"]) {
      const blocked = client.blockWrite(operation);
      assert.strictEqual(blocked.blocked, true);
      assert.strictEqual(blocked.reason, "WRITE_DISABLED");
      assert.strictEqual(blocked.network, false);
    }
    assert.strictEqual(calls, 0);
    const enabled = baseClient(async () => { calls += 1; return jsonResponse(200, {}); }, {
      publishEnabled: true,
      commentsWriteEnabled: true
    });
    assert.strictEqual(enabled.blockWrite("publish").blocked, false);
    assert.strictEqual(enabled.blockWrite("publish").reason, "READY");
    assert.strictEqual(enabled.blockWrite("comment").reason, "NOT_IMPLEMENTED_IN_PHASE_1");
    assert.strictEqual(calls, 0);
  });

  await test("xAI missing key does not call the network", async () => {
    let calls = 0;
    await assert.rejects(
      () => createXaiResponse({ apiKey: "", fetchImpl: async () => { calls += 1; } }),
      error => error.code === "XAI_KEY_MISSING"
    );
    assert.strictEqual(calls, 0);
  });

  await test("xAI success parses the Responses API output and usage", async () => {
    const { fetchImpl, calls } = route({});
    const fetchImplPost = async (url, options) => {
      calls.push({ url: new URL(url), options });
      const body = JSON.parse(options.body);
      assert.strictEqual(body.model, "grok-4.7");
      assert.strictEqual(body.store, false);
      return jsonResponse(200, {
        id: "resp-1",
        model: "grok-4.7",
        output_text: "{\"summary\":\"ok\"}",
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5, cost_in_usd_ticks: 10 }
      });
    };
    const result = await createXaiResponse({
      apiKey: "xai-test-key",
      baseUrl: "https://api.x.ai/v1",
      model: "grok-4.7",
      input: "hello",
      fetchImpl: fetchImplPost,
      maxRetries: 0
    });
    assert.strictEqual(result.text, "{\"summary\":\"ok\"}");
    assert.strictEqual(result.usage.input_tokens, 3);
    assert.strictEqual(result.usage.cost_in_usd_ticks, 10);
    assert.strictEqual(new URL(calls[0].url).pathname, "/v1/responses");
    assert.strictEqual(extractOutputText({ output: [{ content: [{ text: "from-output" }] }] }), "from-output");
    void fetchImpl;
  });

  await test("xAI errors retry then surface without a provider switch", async () => {
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      if (calls === 1) return jsonResponse(500, { error: { message: "temporary" } });
      return jsonResponse(401, { error: { message: "bad key" } });
    };
    await assert.rejects(
      () => createXaiResponse({
        apiKey: "xai-test-key",
        input: "hello",
        fetchImpl,
        maxRetries: 1,
        retryDelayMs: 0
      }),
      error => error.status === 401 && error.message.includes("bad key")
    );
    assert.strictEqual(calls, 2);
  });

  await test("selected xAI provider does not fall back to Antigravity", async () => {
    const previous = {
      provider: CONFIG.AI_PROVIDER,
      key: CONFIG.XAI_API_KEY,
      retries: CONFIG.XAI_MAX_RETRIES
    };
    const originalFetch = global.fetch;
    let fallback = 0;
    const originalAntigravity = aiRuntime.callAntigravity.bind(aiRuntime);
    aiRuntime.callAntigravity = async () => { fallback += 1; return { ok: true }; };
    global.fetch = async () => jsonResponse(401, { error: { message: "bad key" } });
    CONFIG.AI_PROVIDER = "xai";
    CONFIG.XAI_API_KEY = "xai-test-key";
    CONFIG.XAI_MAX_RETRIES = 0;
    try {
      await assert.rejects(() => aiRuntime.executeAiCall("{\"return\":true}", { retries: 0 }));
      assert.strictEqual(fallback, 0);
    } finally {
      CONFIG.AI_PROVIDER = previous.provider;
      CONFIG.XAI_API_KEY = previous.key;
      CONFIG.XAI_MAX_RETRIES = previous.retries;
      global.fetch = originalFetch;
      aiRuntime.callAntigravity = originalAntigravity;
    }
  });

  await test("analyze refuses to run unless xAI is explicitly selected", async () => {
    let calls = 0;
    const result = await commands.analyzeOwnMedia({
      config: { AI_PROVIDER: "antigravity", XAI_API_KEY: "present" },
      stateStore: memoryStore(),
      aiRuntime: { callAi: async () => { calls += 1; } },
      audit: () => {}
    });
    assert.strictEqual(result.code, "XAI_NOT_SELECTED");
    assert.strictEqual(calls, 0);
    const missing = await commands.analyzeOwnMedia({
      config: { AI_PROVIDER: "xai", XAI_API_KEY: "" },
      stateStore: memoryStore(),
      aiRuntime: { callAi: async () => { calls += 1; } },
      audit: () => {}
    });
    assert.strictEqual(missing.code, "XAI_KEY_MISSING");
    assert.strictEqual(calls, 0);
  });

  function snapshot(metrics, retrievedAt = "2026-11-11T09:00:00.000Z") {
    const rows = Object.entries(metrics).map(([name, value]) => ({
      name,
      period: "lifetime",
      values: [{ value }]
    }));
    return insights.parseInsightSnapshot({ rows, unavailable: [], requested: Object.keys(metrics), retrievedAt });
  }

  await test("unsupported insight metrics stay unavailable and zeroes stay zero", async () => {
    const parsed = insights.parseInsightSnapshot({
      rows: [
        { name: "reposts", period: "lifetime", values: [{ value: 0 }] },
        { name: "views", period: "lifetime", values: [{ value: 12 }] }
      ],
      unavailable: [{ name: "follows", reason: "metric is not supported" }],
      requested: ["views", "reposts", "follows", "profile_visits"],
      retrievedAt: "2026-11-11T09:00:00.000Z"
    });
    assert.strictEqual(parsed.metrics.reposts.status, "available");
    assert.strictEqual(parsed.metrics.reposts.value, 0);
    assert.strictEqual(parsed.metrics.follows.status, "unavailable");
    assert.strictEqual(parsed.metrics.follows.value, null);
    assert.strictEqual(parsed.metrics.profile_visits.status, "unavailable");
    assert.strictEqual(parsed.metrics.views.period, "lifetime");
    assert.strictEqual(parsed.metrics.views.timezoneSource, "not_returned");
    assert.ok(!insights.metricsForProduct("REELS").includes("follows"));
    assert.ok(insights.metricsForProduct("FEED").includes("follows"));
    assert.ok(insights.metricsForProduct("REELS").includes("views"));
  });

  await test("a rejected insight metric is requested alone and not stored as zero", async () => {
    const { fetchImpl, calls } = route({
      "/insights": (url) => {
        const metric = url.searchParams.get("metric");
        if (metric.includes(",")) {
          return jsonResponse(400, { error: { message: "does not support the follows metric", code: 100 } });
        }
        if (metric === "follows") {
          return jsonResponse(400, { error: { message: "does not support the follows metric", code: 100 } });
        }
        return jsonResponse(200, { data: [{ name: metric, period: "lifetime", values: [{ value: 0 }] }] });
      }
    });
    const read = await baseClient(fetchImpl).readInsightMetrics("media-1", ["views", "follows"]);
    const parsed = insights.parseInsightSnapshot({
      ...read,
      requested: ["views", "follows"],
      retrievedAt: "2026-11-11T09:00:00.000Z"
    });
    assert.strictEqual(parsed.metrics.views.status, "available");
    assert.strictEqual(parsed.metrics.views.value, 0);
    assert.strictEqual(parsed.metrics.follows.status, "unavailable");
    assert.strictEqual(parsed.metrics.follows.value, null);
    assert.ok(calls.every(call => (call.options.method || "GET") === "GET"));
    assert.ok(calls.every(call => !/\/(comments|messages)(\/|$)/.test(call.url.pathname)));
  });

  await test("a fatal combined insight request falls back to individual metrics", async () => {
    const { fetchImpl } = route({
      "/insights": (url) => {
        const metric = url.searchParams.get("metric");
        if (metric.includes(",")) return jsonResponse(400, { error: { message: "Fatal", code: -1, error_subcode: 2207086 } });
        if (metric === "crossposted_views") return jsonResponse(400, { error: { message: "Fatal", code: -1, error_subcode: 2207086 } });
        return jsonResponse(200, { data: [{ name: metric, period: "lifetime", values: [{ value: 6 }] }] });
      }
    });
    const read = await baseClient(fetchImpl).readInsightMetrics("media-1", ["views", "crossposted_views"]);
    const parsed = insights.parseInsightSnapshot({ ...read, requested: ["views", "crossposted_views"], retrievedAt: "2026-11-11T09:00:00.000Z" });
    assert.strictEqual(parsed.metrics.views.status, "available");
    assert.strictEqual(parsed.metrics.views.value, 6);
    assert.strictEqual(parsed.metrics.crossposted_views.status, "unavailable");
    assert.strictEqual(parsed.metrics.crossposted_views.value, null);
  });

  await test("a transient fatal insight error is retried once", async () => {
    let calls = 0;
    const { fetchImpl } = route({
      "/insights": () => {
        calls += 1;
        if (calls === 1) return jsonResponse(400, { error: { message: "Fatal", code: 1 } });
        return jsonResponse(200, { data: [{ name: "views", period: "lifetime", values: [{ value: 4 }] }] });
      }
    });
    const read = await baseClient(fetchImpl).readInsightMetrics("media-1", ["views"]);
    assert.strictEqual(calls, 2);
    assert.strictEqual(read.rows[0].values[0].value, 4);
    assert.deepStrictEqual(read.unavailable, []);
  });

  await test("fresh insight snapshots are not queried again and unavailable metrics are not ranked as zero", async () => {
    const now = new Date("2026-11-11T10:00:00.000Z");
    const strong = snapshot({ views: 100, reach: 50, total_interactions: 10 }, "2026-11-11T09:30:00.000Z");
    const quiet = snapshot({ views: 0, reach: 20, total_interactions: 0 }, "2026-11-11T09:30:00.000Z");
    const missing = insights.parseInsightSnapshot({
      rows: [{ name: "reach", period: "lifetime", values: [{ value: 5 }] }],
      unavailable: [{ name: "views", reason: "not_supported" }],
      requested: ["views", "reach", "total_interactions"],
      retrievedAt: "2026-11-11T09:30:00.000Z"
    });
    const store = memoryStore();
    const posts = [
      ["1", "REELS", "VIDEO", "#oversized drop street", strong, 100],
      ["2", "REELS", "VIDEO", "#oversized fit check", strong, 80],
      ["3", "FEED", "IMAGE", "plain caption here", quiet, 4],
      ["4", "FEED", "CAROUSEL_ALBUM", "another plain caption", quiet, 2]
    ];
    for (const [id, product, type, text, snap] of posts) {
      store.state.posts[`instagram:${id}`] = {
        platform: "instagram",
        postId: id,
        status: "DISCOVERED",
        mediaType: type,
        mediaProductType: product,
        timestamp: "2026-11-01T00:00:00+0000",
        url: `https://www.instagram.com/p/${id}/`,
        text,
        insightsSnapshot: id === "4" ? missing : snap
      };
    }
    store.state.posts["instagram:4"].insightsSnapshot = missing;
    let calls = 0;
    const result = await commands.buildPerformanceReport({
      client: {
        instagramAccountId: IG_ID,
        graphGet: async () => { calls += 1; throw new Error("cached media should not be loaded"); },
        readSupportedInsights: async () => { calls += 1; throw new Error("fresh insights should not be loaded"); }
      },
      stateStore: store,
      now,
      maxAgeMs: 24 * 60 * 60 * 1000,
      refresh: false,
      audit: () => {}
    });
    assert.strictEqual(calls, 0);
    assert.strictEqual(result.reused, 4);
    assert.strictEqual(result.fetched, 0);
    assert.strictEqual(result.report.rankings.views.some(item => item.id === "4"), false);
    assert.strictEqual(result.report.rankings.views[0].id, "1");
    assert.strictEqual(result.report.rankings.engagement.some(item => item.value === 0), true);
    assert.strictEqual(result.report.attribution.roas, "not_available");
    assert.strictEqual(JSON.stringify(result.report).includes("\"sales\":0"), false);
    assert.ok(result.report.recommendations.some(line => line.includes("not ROAS")));
    assert.strictEqual(result.report.media[0].publicationTimezone, "UTC");
  });

  await test("stale insights are refreshed and publishing writes are not sent", async () => {
    const store = memoryStore();
    store.state.posts["instagram:9"] = {
      platform: "instagram",
      postId: "9",
      status: "DISCOVERED",
      mediaType: "VIDEO",
      mediaProductType: "REELS",
      timestamp: "2026-11-01T00:00:00+0000",
      url: "https://www.instagram.com/reel/9/",
      text: "old",
      insightsSnapshot: snapshot({ views: 1, reach: 1, total_interactions: 1 }, "2026-11-01T00:00:00.000Z")
    };
    const calls = [];
    const result = await commands.buildPerformanceReport({
      client: {
        instagramAccountId: IG_ID,
        graphGet: async () => { throw new Error("details are already stored"); },
        readSupportedInsights: async () => {
          calls.push("insights");
          return snapshot({ views: 9, reach: 8, total_interactions: 3 }, "2026-11-11T10:00:00.000Z");
        },
        blockWrite: () => { calls.push("write"); return { network: true }; }
      },
      stateStore: store,
      now: new Date("2026-11-11T10:00:00.000Z"),
      maxAgeMs: 60 * 60 * 1000,
      audit: () => {}
    });
    assert.deepStrictEqual(calls, ["insights"]);
    assert.strictEqual(result.fetched, 1);
    assert.strictEqual(result.report.rankings.views[0].value, 9);
    assert.strictEqual(store.state.posts["instagram:9"].status, "DISCOVERED");
    assert.strictEqual(store.state.posts["instagram:9"].insightsSnapshot.metrics.views.value, 9);
  });

  await test("lifetime average daily views is labeled and ratios are medians of posts", async () => {
    const now = "2026-11-11T00:00:00.000Z";
    const heavy = snapshot({ views: 10, reach: 10, total_interactions: 10 }, now);
    const quiet = snapshot({ views: 0, reach: 100, total_interactions: 0 }, now);
    const report = insights.assembleReport([
      { id: "a", mediaType: "VIDEO", mediaProductType: "REELS", timestamp: "2026-11-01T00:00:00+0000", permalink: "https://www.instagram.com/reel/a/", caption: "", snapshot: heavy, insightsHistory: [heavy] },
      { id: "b", mediaType: "IMAGE", mediaProductType: "FEED", timestamp: "2026-11-01T00:00:00+0000", permalink: "https://www.instagram.com/p/b/", caption: "", snapshot: quiet, insightsHistory: [quiet] },
      { id: "c", mediaType: "CAROUSEL_ALBUM", mediaProductType: "FEED", timestamp: "2026-11-01T00:00:00+0000", permalink: "https://www.instagram.com/p/c/", caption: "", snapshot: heavy, insightsHistory: [heavy] }
    ], now);
    assert.strictEqual(report.media[0].lifetimeAverageDailyViews.label, "Lifetime average daily views");
    assert.strictEqual(report.media[0].lifetimeAverageDailyViews.period, "lifetime_average_daily_views");
    assert.strictEqual(report.media[0].paidOrganic.status, "unavailable");
    assert.strictEqual(report.media[0].paidOrganic.value, null);
    assert.strictEqual(report.media[0].growth.status, "unavailable");
    assert.strictEqual(report.formats.find(item => item.format === "Reels").interactionToReach.method, "median_of_post_ratios");
    const ratios = report.media.map(item => item.interactionToReach.value).sort((a, b) => a - b);
    assert.deepStrictEqual(ratios, [0, 1, 1]);
    assert.notStrictEqual(report.formats[0].interactionToReach.median, 10 / 110);
  });

  await test("a later snapshot is appended and the earlier snapshot stays", async () => {
    const store = memoryStore();
    const first = snapshot({ views: 4, reach: 4, total_interactions: 1 }, "2026-11-01T00:00:00.000Z");
    const second = snapshot({ views: 9, reach: 8, total_interactions: 3 }, "2026-11-11T00:00:00.000Z");
    store.state.posts["instagram:9"] = {
      platform: "instagram",
      postId: "9",
      status: "DISCOVERED",
      mediaType: "VIDEO",
      mediaProductType: "REELS",
      timestamp: "2026-10-01T00:00:00+0000",
      url: "https://www.instagram.com/reel/9/",
      text: "old",
      insightsSnapshot: first,
      insightsHistory: [first]
    };
    const result = await commands.buildPerformanceReport({
      client: {
        instagramAccountId: IG_ID,
        graphGet: async () => { throw new Error("details are already stored"); },
        readSupportedInsights: async () => second
      },
      stateStore: store,
      now: new Date("2026-11-11T00:00:00.000Z"),
      maxAgeMs: 60 * 60 * 1000,
      audit: () => {}
    });
    const saved = store.state.posts["instagram:9"];
    assert.strictEqual(saved.insightsHistory.length, 2);
    assert.strictEqual(saved.insightsHistory[0].metrics.views.value, 4);
    assert.strictEqual(saved.insightsHistory[1].metrics.views.value, 9);
    assert.strictEqual(result.report.media[0].growth.metrics.views.value, 5);
    assert.strictEqual(result.report.media[0].growth.metrics.views.status, "available");
  });

  await test("weekly strategy does not publish and keeps sales unavailable", async () => {
    const strategy = require("../src/platforms/instagram/instagram-strategy");
    const now = new Date("2026-11-11T10:00:00.000Z");
    const calendar = strategy.buildCalendar(now);
    const counts = strategy.allocationCounts(calendar);
    assert.strictEqual(calendar.length, 14);
    assert.strictEqual(counts.Reels, 7);
    assert.strictEqual(counts["Feed carousel"], 5);
    assert.strictEqual(counts["Feed image"], 2);
    const reviewed = strategy.analyseWinningPost({
      postId: "18133598752727558",
      url: "https://www.instagram.com/reel/DcoBg2XAJzF/",
      mediaType: "VIDEO",
      mediaProductType: "REELS",
      insightsSnapshot: snapshot({ views: 1728, reach: 1295, total_interactions: 40, ig_reels_avg_watch_time: 5394, reels_skip_rate: 54.7 })
    });
    assert.ok(reviewed.notObserved.includes("audio"));
    assert.ok(reviewed.notObserved.includes("first three seconds of motion"));
    assert.ok(reviewed.engagementPattern.some(item => item.statement.includes("not the length of the video")));
    const weekly = strategy.buildWeeklyReport({
      report: { generatedAt: now.toISOString(), counts: {}, formats: [], rankings: {}, recommendations: [], media: [], attribution: { roas: "not_available", sales: "not_available", conversions: "not_available" } },
      posts: [{ postId: "17897515266610191", url: "https://www.instagram.com/p/DfJwcJoDlxS/", mediaType: "IMAGE", mediaProductType: "FEED", timestamp: "2026-10-31T08:44:21+0000", insightsSnapshot: snapshot({ views: 121, reach: 60, total_interactions: 63, shares: 50 }) }],
      now,
      existingConcepts: {}
    });
    assert.strictEqual(weekly.published, false);
    assert.strictEqual(weekly.measurement.shopifyOrders.status, "unavailable");
    assert.strictEqual(weekly.measurement.roas, "not_available");
    assert.strictEqual(weekly.concepts.some(item => item.status === "tested"), true);
    assert.strictEqual(weekly.concepts.some(item => item.status === "proposed"), true);
    assert.strictEqual(JSON.stringify(weekly).includes("\"shopifyOrders\":{\"status\":\"unavailable\""), true);
  });

  await test("status shows write switches off and does not include secret values", async () => {
    const report = commands.statusReport({
      ...CONFIG,
      INSTAGRAM_ACCESS_TOKEN: TOKEN,
      META_APP_SECRET: APP_SECRET,
      XAI_API_KEY: "xai-test-key",
      PUBLISH_ENABLED: false,
      COMMENTS_WRITE_ENABLED: false,
      MESSAGING_ENABLED: false
    });
    assert.strictEqual(report.publishEnabled, false);
    assert.strictEqual(report.commentsWriteEnabled, false);
    assert.strictEqual(report.messagingEnabled, false);
    assert.strictEqual(report.graphHost, "https://graph.facebook.com");
    assertNoSecret(report);
    assert.strictEqual(JSON.stringify(report).includes("xai-test-key"), false);
  });

  await test("feed images and reels are rejected when the file does not match Instagram", async () => {
    const jpeg = fs.readFileSync(path.join(__dirname, "..", "content", "2026-11-campaign", "static", "2026-11-15_kora-direct-conversions_feed.jpg"));
    const size = media.readJpegSize(jpeg);
    assert.deepStrictEqual({ width: size.width, height: size.height, progressive: size.progressive }, { width: 1080, height: 1350, progressive: false });
    assert.deepStrictEqual(media.assessImage({ ...size, bytes: jpeg.length }), []);
    assert.deepStrictEqual(media.assessImage({ width: 682, height: 875, bytes: 1000 }), ["dimensions"]);
    const reel = {
      width: 1080,
      height: 1920,
      videoCodec: "h264",
      pixFmt: "yuvj420p",
      colorRange: "pc",
      duration: 14.6,
      audioCodec: "aac",
      channels: 1,
      sampleRate: 48000,
      bytes: 1000
    };
    assert.ok(media.assessVideo(reel).includes("pixel_format"));
    assert.ok(media.assessVideo(reel).includes("color_range"));
    assert.deepStrictEqual(media.assessVideo({ ...reel, pixFmt: "yuv420p", colorRange: "tv", channels: 2 }), []);
    const caption = media.captionFor("## 2026-12-05 · kora-2026-12-05-direct_conversions\n\n🔥 SIGNATURE 001 | OVERSIZED TEE 🔥\n\nBlack or white. Same weight.\n\nThis is the oversized tee on a person, with the chest mark visible. The graphic is DTF, not a woven label claim.\n\n🧵 240 GSM\n☁️ 100% cotton\n👕 Oversized fit\n📏 Sizes S-XXL\n🎨 Black or white\n₹ 899\n\nMade to order.\nPrepaid shipping is free.\n🛒 Shop now: https://wearkora.in\n\n#WearKora #KORA #OversizedFit #Streetwear #StreetwearIndia #MadeInIndia #IndianStreetwear #Heavyweight #WearKoraIn #Signature001 #OversizedTee #CottonTee #DTFPrint #KoraTee\n\n## next\n", "kora-2026-12-05-direct_conversions");
    assert.deepStrictEqual(media.assessCaption(caption, "kora-2026-12-05-direct_conversions"), []);
    assert.ok(media.assessCaption("Signature 001.", "kora-2026-12-05-direct_conversions").includes("caption_length"));
    assert.ok(media.assessCaption(`${caption}\nTerry cotton.`, "kora-2026-12-05-direct_conversions").includes("caption_claim"));
    assert.strictEqual(media.shopifyMediaBlocked({ url: "https://cdn.shopify.com/s/files/photo.jpg" }), true);
    assert.strictEqual(media.shopifyMediaBlocked({ url: "https://example.com/worn.jpg" }), false);
  });

  await test("enabled publish uploads image, carousel, and reel bytes without putting the token in the result", async () => {
    let uploads = 0;
    const containers = [];
    const fetchImpl = async (url, options = {}) => {
      const parsed = new URL(url);
      const bodyText = typeof options.body === "string" ? options.body : "";
      const fields = bodyText ? new URLSearchParams(bodyText) : null;
      if (parsed.hostname.includes("rupload")) {
        uploads += 1;
        assert.strictEqual(options.headers.Authorization, `OAuth ${TOKEN}`);
        assert.strictEqual(options.headers.file_size, String(options.body.length));
        return jsonResponse(200, { success: true });
      }
      if (parsed.pathname.endsWith("/media_publish")) {
        assert.ok(fields.get("creation_id"));
        return jsonResponse(200, { id: "published-1" });
      }
      if (parsed.pathname.endsWith(`/${IG_ID}/media`)) {
        const id = `container-${containers.length + 1}`;
        containers.push(fields.get("media_type") || (fields.get("image_url") ? "IMAGE" : ""));
        return jsonResponse(200, { id, uri: `https://rupload.facebook.com/ig-api-upload/v27.0/${id}` });
      }
      if (fields === null) {
        return jsonResponse(200, { id: parsed.pathname.split("/").pop(), status_code: "FINISHED" });
      }
      return jsonResponse(404, { error: { message: "unmocked", code: 100 } });
    };
    const client = baseClient(fetchImpl, { publishEnabled: true, containerPollDelayMs: 0, containerPolls: 3 });
    const image = await client.publishPreparedMedia({
      format: "image",
      caption: "Signature 001.",
      files: [{ url: "https://example.com/feed.jpg", bytes: Buffer.from("jpeg-bytes") }]
    });
    assert.strictEqual(image.id, "published-1");
    assert.strictEqual(uploads, 0);
    assert.deepStrictEqual(containers, ["IMAGE"]);
    containers.length = 0;
    uploads = 0;
    await client.publishPreparedMedia({
      format: "carousel",
      caption: "Four frames.",
      files: [
        { url: "https://example.com/a.jpg", bytes: Buffer.from("a") },
        { url: "https://example.com/b.jpg", bytes: Buffer.from("b") }
      ]
    });
    assert.deepStrictEqual(containers, ["IMAGE", "IMAGE", "CAROUSEL"]);
    assert.strictEqual(uploads, 0);
    containers.length = 0;
    uploads = 0;
    let reelFields = null;
    const reelFetch = async (url, options = {}) => {
      const parsed = new URL(url);
      const bodyText = typeof options.body === "string" ? options.body : "";
      const fields = bodyText ? new URLSearchParams(bodyText) : null;
      if (parsed.hostname.includes("rupload")) {
        uploads += 1;
        return jsonResponse(200, { success: true });
      }
      if (parsed.pathname.endsWith("/media_publish")) {
        return jsonResponse(200, { id: "published-reel" });
      }
      if (parsed.pathname.endsWith(`/${IG_ID}/media`)) {
        reelFields = fields;
        containers.push(fields.get("media_type") || "");
        return jsonResponse(200, { id: "container-reel", uri: `https://rupload.facebook.com/ig-api-upload/v27.0/container-reel` });
      }
      if (fields === null) {
        return jsonResponse(200, { id: parsed.pathname.split("/").pop(), status_code: "FINISHED" });
      }
      return jsonResponse(404, { error: { message: "unmocked", code: 100 } });
    };
    const reelClient = baseClient(reelFetch, { publishEnabled: true, containerPollDelayMs: 0, containerPolls: 3 });
    const reelUrl = await reelClient.publishPreparedMedia({
      format: "reel",
      caption: "RESOLVE.",
      files: [
        { url: "https://example.com/reel.mp4", aiGenerated: true },
        { url: "https://example.com/cover.jpg", role: "cover" }
      ]
    });
    assert.strictEqual(reelUrl.id, "published-reel");
    assert.strictEqual(uploads, 0);
    assert.strictEqual(reelFields.get("media_type"), "REELS");
    assert.strictEqual(reelFields.get("video_url"), "https://example.com/reel.mp4");
    assert.strictEqual(reelFields.get("cover_url"), "https://example.com/cover.jpg");
    assert.strictEqual(reelFields.get("share_to_feed"), "true");
    assert.strictEqual(reelFields.get("is_ai_generated"), "true");
    assert.strictEqual(reelFields.get("upload_type"), null);
    containers.length = 0;
    uploads = 0;
    await client.publishPreparedMedia({
      format: "reel",
      caption: "DISTORT.",
      files: [{ bytes: Buffer.from("mp4") }]
    });
    assert.ok(containers.includes("REELS"));
    assert.strictEqual(uploads, 1);
    await assert.rejects(
      () => baseClient(fetchImpl, { publishEnabled: false }).publishPreparedMedia({ format: "image", caption: "x", files: [{ bytes: Buffer.from("a") }] }),
      error => error.code === "WRITE_DISABLED"
    );
    assert.strictEqual(JSON.stringify(image).includes(TOKEN), false);
    await assert.rejects(
      () => client.publishPreparedMedia({
        format: "image",
        caption: "Signature 001.",
        files: [{ url: "https://cdn.shopify.com/s/files/flat.jpg" }]
      }),
      error => error.code === "SHOPIFY_MEDIA_BLOCKED"
    );
  });

  await test("campaign media check accepts the rendered stills and limited-range reels", async () => {
    const ffprobe = process.env.FFPROBE_PATH;
    assert.ok(ffprobe, "FFPROBE_PATH is required for the campaign file check");
    const report = media.inspectCampaign(path.join(__dirname, "..", "content", "2026-12-campaign"), { ffprobeBin: ffprobe });
    const failed = report.posts.filter(post => !post.ok);
    assert.deepStrictEqual(failed.map(post => ({ id: post.id, issues: post.issues })), []);
    const ready = report.posts.filter(post => post.readiness === "ready").map(post => post.id);
    assert.deepStrictEqual(ready, [
      "kora-2026-12-02-product_discovery",
      "kora-2026-12-06-product_discovery",
      "kora-2026-12-10-product_discovery",
      "kora-2026-12-14-streetwear_lifestyle",
      "kora-2026-12-04-signature-001",
      "kora-2026-12-12-origin-gsm",
      "kora-2026-12-16-vector-single",
      "kora-2026-12-20-signature-full-sleeve",
      "kora-2026-12-22-limited-single",
      "kora-2026-12-26-vector-carousel",
      "kora-2026-12-28-resolve-single",
      "kora-2027-01-01-limited-carousel"
    ]);
    const approved = report.posts.filter(post => post.approval === "approved").map(post => post.id);
    assert.deepStrictEqual(approved, [
      "kora-2026-12-02-product_discovery",
      "kora-2026-12-06-product_discovery",
      "kora-2026-12-10-product_discovery",
      "kora-2026-12-04-signature-001",
      "kora-2026-12-12-origin-gsm",
      "kora-2026-12-16-vector-single",
      "kora-2026-12-20-signature-full-sleeve",
      "kora-2026-12-22-limited-single",
      "kora-2026-12-26-vector-carousel",
      "kora-2026-12-28-resolve-single",
      "kora-2027-01-01-limited-carousel"
    ]);
    assert.ok(report.posts.every(post => post.origin === "worn"));
    const queuedImages = new Set([
      "kora-2026-12-04-signature-001",
      "kora-2026-12-12-origin-gsm",
      "kora-2026-12-16-vector-single",
      "kora-2026-12-22-limited-single",
      "kora-2026-12-28-resolve-single"
    ]);
    assert.ok(report.posts.filter(post => post.format !== "carousel" && !queuedImages.has(post.id)).every(post => post.approval === "pending"));
    assert.strictEqual(report.posts.filter(post => post.readiness === "draft").length, 2);
    assert.strictEqual(report.posts.filter(post => post.format === "reel").length, 0);
    assert.strictEqual(report.posts.length, 14);
  });

  if (process.exitCode) {
    console.error("instagram phase 1 tests failed");
  } else {
    console.log(`\n${passed} tests passed`);
  }
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});

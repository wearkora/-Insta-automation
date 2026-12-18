# WearKORA Instagram Graph API

Phase 1 is a read-only Instagram integration. It uses Meta's official Graph API and does not drive an Instagram browser session.

Repository: https://github.com/wearkora/-Insta-automation

Branch: `agentic-social-v2`

## Authentication

The WearKORA Meta app uses Instagram API with Unified Login, Facebook authentication, and a Business Integration System User access token.

| Choice | Value |
|---|---|
| Graph host | `https://graph.facebook.com` |
| Default version | `v27.0` (latest Graph API version on 10 November 2026) |
| Token | System-user access token |
| Account path | `INSTAGRAM_BUSINESS_ACCOUNT_ID`, not `/me` |

`/me` is the system user. Instagram reads use the professional account id in `INSTAGRAM_BUSINESS_ACCOUNT_ID`. Authentication reads that account directly and checks that its username is `wearkora.in` (override with `INSTAGRAM_USERNAME`). `graph.instagram.com` is for Instagram Login user tokens and is not used here.

Unified Login does not require a Facebook Page for Instagram authentication. `FACEBOOK_PAGE_ID` is not part of `instagram-agent.js auth`. Page reads stay available for Facebook automation and are not called during this check. `GET /me/assigned_instagram_accounts` is diagnostic only. An empty result does not fail authentication when the configured account can be read directly.

`META_GRAPH_API_VERSION` overrides the default when Meta publishes a newer version. The value must look like `v27.0`.

`META_APP_SECRET` is not sent on ordinary reads. It is used only when both the app id and secret are set, to call `debug_token`, and when `META_APPSECRET_PROOF=true`.

## Permissions

Read commands need these Instagram permissions on the system user:

- `instagram_basic`
- `instagram_manage_comments`
- `instagram_manage_insights`

`pages_show_list` and `pages_read_engagement` are not required for Unified Login Instagram authentication.

These are not used in Phase 1. Add them before a later write phase:

- `instagram_content_publish`
- `instagram_manage_messages`

`npm run instagram:status` and `npm run instagram:auth` report duplicate critical `.env` names and how many times each name appears. They do not print the values. Node's `--env-file` keeps the last assignment. The local loader does the same for values that come from `.env`, and it leaves variables that were already set in the process environment unchanged.

## Commands

```bash
npm run instagram:status
npm run instagram:auth
npm run instagram:scan
npm run instagram:insights
npm run instagram:insights -- <media-id>
npm run instagram:report
npm run instagram:report -- --refresh
npm run instagram:weekly
node --env-file=.env instagram-agent.js analyze
node --env-file=.env instagram-agent.js comments <media-id>
node --env-file=.env instagram-agent.js approve
node --env-file=.env instagram-agent.js publish
node --env-file=.env instagram-agent.js dms
```

`scan` reads WearKORA's own media. It does not read other accounts' feeds.

`report` reads lifetime insights for stored media. A snapshot newer than 24 hours is reused, and every distinct snapshot is kept in `insightsHistory`. `INSTAGRAM_INSIGHTS_MAX_AGE_HOURS` changes that age, and `--refresh` reads every post again. Lifetime average daily views divides lifetime views by the age of the post. It is not recent momentum. Interaction-to-reach is calculated on each post, and the format number is the median of those ratios. Feed, Reels, and Stories do not accept the same metrics. A metric the API does not return is `unavailable` with `value: null`. A returned `0` stays `0`. Paid versus organic is unavailable because the response has no breakdown. The report does not estimate ROAS, sales, or conversions.

`weekly` writes the performance summary, the three reviewed posts, a 14-day calendar, and the concept ledger. It does not publish. The experimental mix is 50% Reels, 35% carousels, and 15% static images. Shopify sessions and orders stay unavailable until a real attribution source is connected.

```bash
npm run instagram:weekly
```

`analyze` runs only when `AI_PROVIDER=xai` and `XAI_API_KEY` is set. It does not call Antigravity or Gemini.

`publish` is not a smoke test and it does not run on its own. With no content id it only checks local files and does not call Graph. Feed stills must be baseline 1080×1350 JPEG. Reels must be 1080×1920 H.264, limited-range `yuv420p`, AAC at 48 kHz or below, between 3 and 90 seconds. A reel encoded as full-range `yuvj420p` is rejected before upload.

The active campaign is `content/2026-12-campaign`. It is hoodie-led. Carousel slides must be different frames. Reels are omitted until there is filmed motion. November files stay on disk as the old draft and are not the publish set. A post is rejected when its media is a Shopify catalog flat-lay, when the caption misses the Signature template, when readiness is `draft`, or when approval is still `pending`. Catalog files are source material only. A `cdn.shopify.com` image URL is refused even if the other gates are open.

Every caption follows the Signature template: a caps hook with 🔥 on both sides (`PRODUCT | GARMENT`), one attitude line, two or three sentences, emoji spec lines, then made to order, prepaid shipping, and `🛒 Shop now: https://wearkora.in`. The last line is 12 to 14 hashtags starting `#WearKora #KORA`. The model line stays off unless the photo shows the size chart. Claims that are not on the product page stay out: terry cotton, embroidery, pre-shrunk, bio-washed, a 160 or 180 GSM comparison, Drop 01, and Rs 1,699.

`publish <content-id>` still does not post while the row is draft or approval is pending, or while `PUBLISH_ENABLED` is false, `DRY_RUN` is true, or `--yes` is missing. Do not smoke-post. When a worn, approved post clears the gates, a Reel prefers public `video_url` + optional `cover_url` with `media_type=REELS` and `share_to_feed=true`. Without a public video URL it falls back to a resumable container upload to `rupload.facebook.com`. An image or carousel slide needs a public `image_url` of that worn file. Meta does not accept a resumable image upload. The client waits until the container is `FINISHED`, then calls `media_publish`. When the post is AI-generated, the container sets `is_ai_generated=true`. Reels are never auto-queued; publish only on an explicit one-off ask.

Comment replies (`comments --reply`) and `dms` record an audit block and do not send a Graph write. `COMMENTS_WRITE_ENABLED` and `MESSAGING_ENABLED` stay `false`.

Threads, Facebook, and LinkedIn still use `threads-agent.js`. That entry point no longer logs into Instagram or scrapes its website.

## xAI

The provider calls `POST {XAI_BASE_URL}/responses`. The default base URL is `https://api.x.ai/v1` and the default model is `grok-4.7`. Both are configurable. Responses are requested with `store: false` unless `XAI_STORE=true`.

A Grok subscription inside Cursor does not authorize this API. Put an xAI API key in `.env` as `XAI_API_KEY`. If xAI is selected and the call fails, the runtime does not switch providers.

## Local setup

1. Copy `.env.example` to `.env`.
2. Fill the Meta and, if needed, xAI values locally.
3. Run `npm run test:instagram`.
4. Run `npm run instagram:status`, then `npm run instagram:auth`.

Do not commit `.env`, token files, or app secrets.

## Tests

```bash
npm run test:instagram
```

The tests mock HTTP. They cover Unified Login authentication without a Facebook Page or Page permissions, a direct `wearkora.in` account read, a rejected account id, a rejected username, an empty assigned-account list, missing Instagram permissions, duplicate `.env` names, own media, insights, rate limits, xAI success and failure, and blocked writes.

## Limitations

- Publishing an image, carousel, or Reel is implemented. It stays off until the content id is an approved worn post, `PUBLISH_ENABLED=true`, `DRY_RUN=false`, and `publish <content-id> --yes`. Do not smoke-post. Comment replies and messages are still not implemented.
- `publish` with no id only checks local files. Set `FFPROBE_PATH` when `ffprobe` is not on `PATH`, or a Reel is reported as not probed.
- Insights metrics follow Meta's current account and media metrics. Account insights use a day period. Media insights use a lifetime period. Those periods are not mixed in one ranking. Meta can reject a metric for a media product type. The report records that rejection as unavailable.
- Story insights expire about 24 hours after publication. A story that is too small or too old returns no insight values. That is recorded as unavailable, not as zero.
- Comment reads require `instagram_manage_comments`. Messaging is not read or sent.
- `instagram:auth` requires `META_APP_ID` and `META_APP_SECRET` so it can verify Instagram permissions with `debug_token`. Media reads can still run when that check is unavailable.
- A duplicate critical name in `.env` is reported by name and count. Remove the extra line so the intended value is the one that loads.
- This client does not refresh tokens. Generate or rotate the system-user token in Meta Business Settings.

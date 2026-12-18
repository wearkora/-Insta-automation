/**
 * Read-only Instagram performance report.
 * Media insights are lifetime totals. A missing metric stays unavailable.
 * A numeric 0 returned by Graph stays 0. This module does not estimate revenue.
 */

const METRIC_SUPPORT = {
  FEED: ["views", "reach", "likes", "comments", "saved", "shares", "total_interactions", "reposts", "follows", "profile_visits"],
  REELS: ["views", "reach", "likes", "comments", "saved", "shares", "total_interactions", "reposts", "ig_reels_avg_watch_time", "reels_skip_rate", "crossposted_views", "facebook_views"],
  STORY: ["views", "reach", "shares", "total_interactions", "replies", "navigation", "follows", "profile_visits"],
  AD: ["views", "reach", "total_interactions"]
};

const COMPARABLE_METRICS = ["views", "reach", "total_interactions"];
const STOPWORDS = new Set("the and for with this that from your you our are was were have has not but all into about just more than then them they will wear kora".split(" "));

function metricsForProduct(mediaProductType) {
  const key = String(mediaProductType || "FEED").toUpperCase();
  return [...(METRIC_SUPPORT[key] || METRIC_SUPPORT.AD)];
}

function timezoneOf(endTime) {
  if (!endTime) return { zone: null, source: "not_returned" };
  const match = String(endTime).match(/([+-]\d{2}:?\d{2}|Z)$/);
  if (!match) return { zone: null, source: "not_returned" };
  if (match[1] === "Z" || match[1] === "+0000" || match[1] === "+00:00") {
    return { zone: "UTC", source: "end_time" };
  }
  return { zone: match[1], source: "end_time" };
}

function publicationContext(timestamp) {
  if (!timestamp) {
    return { publishedAt: null, timezone: null, timezoneSource: "not_returned" };
  }
  const zone = timezoneOf(timestamp);
  return { publishedAt: timestamp, timezone: zone.zone, timezoneSource: zone.source === "end_time" ? "media_timestamp" : "not_returned" };
}

function unavailableMetric(name, retrievedAt, reason) {
  return {
    name,
    status: "unavailable",
    value: null,
    period: "lifetime",
    endTime: null,
    timezone: null,
    timezoneSource: "not_returned",
    retrievedAt,
    reason: reason || "not_returned"
  };
}

function parseInsightSnapshot({ rows, unavailable, requested, retrievedAt }) {
  const metrics = {};
  for (const row of rows || []) {
    const entry = Array.isArray(row.values) ? row.values[0] : null;
    const endTime = entry && entry.end_time ? entry.end_time : null;
    const zone = timezoneOf(endTime);
    if (!entry || typeof entry.value !== "number") {
      metrics[row.name] = {
        ...unavailableMetric(row.name, retrievedAt, "no_numeric_value"),
        period: row.period || "lifetime",
        endTime,
        timezone: zone.zone,
        timezoneSource: zone.source
      };
      continue;
    }
    metrics[row.name] = {
      name: row.name,
      status: "available",
      value: entry.value,
      period: row.period || "lifetime",
      endTime,
      timezone: zone.zone,
      timezoneSource: zone.source,
      retrievedAt,
      reason: null
    };
  }
  for (const item of unavailable || []) {
    if (!metrics[item.name]) metrics[item.name] = unavailableMetric(item.name, retrievedAt, item.reason);
  }
  for (const name of requested || []) {
    if (!metrics[name]) metrics[name] = unavailableMetric(name, retrievedAt, "not_returned");
  }
  return { retrievedAt, period: "lifetime", metrics };
}

function snapshotIsFresh(snapshot, nowMs, maxAgeMs) {
  if (!snapshot || !snapshot.retrievedAt || !snapshot.metrics) return false;
  const age = nowMs - Date.parse(snapshot.retrievedAt);
  return Number.isFinite(age) && age >= 0 && age < maxAgeMs;
}

function metricOf(snapshot, name) {
  const metric = snapshot && snapshot.metrics ? snapshot.metrics[name] : null;
  if (!metric || metric.status !== "available" || typeof metric.value !== "number") return null;
  return metric;
}

function formatKey(mediaType, mediaProductType) {
  const product = String(mediaProductType || "").toUpperCase();
  const type = String(mediaType || "").toUpperCase();
  if (product === "REELS") return "Reels";
  if (product === "STORY") return "Stories";
  if (product === "AD") return "Ads";
  if (type === "CAROUSEL_ALBUM") return "Feed carousel";
  if (type === "VIDEO") return "Feed video";
  return "Feed image";
}

function lifetimeAverageDailyViews(row) {
  const views = metricOf(row.snapshot, "views");
  const published = Date.parse(row.timestamp || "");
  const retrieved = Date.parse(row.snapshot && row.snapshot.retrievedAt || "");
  if (!views || !Number.isFinite(published) || !Number.isFinite(retrieved) || retrieved < published) {
    return { status: "unavailable", value: null, period: "lifetime_average_daily_views", timezone: null, timezoneSource: "not_returned", label: "Lifetime average daily views" };
  }
  const days = Math.max((retrieved - published) / 86400000, 1 / 24);
  const publishedZone = publicationContext(row.timestamp);
  return {
    status: "available",
    label: "Lifetime average daily views",
    value: views.value / days,
    period: "lifetime_average_daily_views",
    mediaAgeDays: days,
    publishedAt: row.timestamp,
    retrievedAt: row.snapshot.retrievedAt,
    timezone: publishedZone.timezone,
    timezoneSource: publishedZone.timezoneSource,
    note: "Lifetime views divided by the age of the post. This is an average over the whole life of the post, not recent momentum, and it is not a Graph API metric."
  };
}

function interactionToReach(row) {
  const interactions = metricOf(row.snapshot, "total_interactions");
  const reach = metricOf(row.snapshot, "reach");
  if (!interactions || !reach) {
    return { status: "unavailable", value: null, period: "lifetime" };
  }
  if (reach.value === 0) {
    return { status: "unavailable", value: null, period: "lifetime", reason: "reach_is_zero" };
  }
  return {
    status: "available",
    label: "Interaction-to-reach ratio",
    value: interactions.value / reach.value,
    method: "interactions_divided_by_reach_for_this_post",
    period: interactions.period || "lifetime",
    timezone: interactions.timezone,
    timezoneSource: interactions.timezoneSource,
    retrievedAt: interactions.retrievedAt
  };
}

function round(value) {
  return Math.round(value * 100) / 100;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function rankBy(rows, select, limit = 5) {
  const ranked = rows
    .map(row => ({ row, metric: select(row) }))
    .filter(item => item.metric && item.metric.status === "available" && typeof item.metric.value === "number")
    .sort((a, b) => b.metric.value - a.metric.value);
  return ranked.slice(0, limit).map((item, index) => ({
    rank: index + 1,
    id: item.row.id,
    permalink: item.row.permalink || "",
    format: formatKey(item.row.mediaType, item.row.mediaProductType),
    publishedAt: item.row.timestamp || null,
    value: round(item.metric.value),
    period: item.metric.period,
    timezone: item.metric.timezone,
    timezoneSource: item.metric.timezoneSource,
    retrievedAt: item.metric.retrievedAt || (item.row.snapshot && item.row.snapshot.retrievedAt) || null
  }));
}

function hashtags(caption) {
  return [...new Set(String(caption || "").toLowerCase().match(/#[a-z0-9_]+/g) || [])];
}

function words(caption) {
  return [...new Set(String(caption || "").toLowerCase().replace(/#[a-z0-9_]+/g, " ").match(/[a-z][a-z0-9']{3,}/g) || [])]
    .filter(word => !STOPWORDS.has(word));
}

function recurring(topRows, bottomRows, extract) {
  const count = (list) => {
    const totals = new Map();
    for (const row of list) {
      for (const token of extract(row.caption)) totals.set(token, (totals.get(token) || 0) + 1);
    }
    return totals;
  };
  const top = count(topRows);
  const bottom = count(bottomRows);
  return [...top.entries()]
    .filter(([token, times]) => times >= 2 && times > (bottom.get(token) || 0))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([token, times]) => ({ token, topPosts: times, bottomPosts: bottom.get(token) || 0 }));
}

function mediaAge(row) {
  const published = Date.parse(row.timestamp || "");
  const retrieved = Date.parse(row.snapshot && row.snapshot.retrievedAt || "");
  if (!Number.isFinite(published) || !Number.isFinite(retrieved) || retrieved < published) {
    return { status: "unavailable", value: null, unit: "days" };
  }
  return {
    status: "available",
    value: round((retrieved - published) / 86400000),
    unit: "days",
    timezone: "UTC",
    timezoneSource: "media_timestamp",
    reportedAt: row.snapshot.retrievedAt
  };
}

function paidOrganicClassification() {
  return {
    status: "unavailable",
    value: null,
    reason: "The media insights response did not include a paid versus organic breakdown."
  };
}

function growthBetweenSnapshots(history) {
  const items = (Array.isArray(history) ? history : []).filter(item => item && item.retrievedAt);
  if (items.length < 2) {
    return { status: "unavailable", value: null, reason: "fewer_than_two_snapshots", timezone: "UTC" };
  }
  const previous = items[items.length - 2];
  const current = items[items.length - 1];
  const metrics = {};
  for (const name of ["views", "reach", "total_interactions"]) {
    const before = previous.metrics && previous.metrics[name];
    const after = current.metrics && current.metrics[name];
    if (!before || before.status !== "available" || !after || after.status !== "available") {
      metrics[name] = { status: "unavailable", value: null, reason: "metric_unavailable_in_one_snapshot" };
    } else {
      metrics[name] = { status: "available", value: after.value - before.value, previous: before.value, current: after.value };
    }
  }
  return {
    status: "available",
    from: previous.retrievedAt,
    to: current.retrievedAt,
    timezone: "UTC",
    period: "between_snapshots",
    metrics
  };
}

function preserveInsightHistory(history, previous, next) {
  const items = Array.isArray(history) ? history.filter(item => item && item.retrievedAt).map(item => ({ ...item })) : [];
  for (const snapshot of [previous, next]) {
    if (!snapshot || !snapshot.retrievedAt) continue;
    if (items.some(item => item.retrievedAt === snapshot.retrievedAt)) continue;
    items.push({ ...snapshot });
  }
  items.sort((left, right) => Date.parse(left.retrievedAt) - Date.parse(right.retrievedAt));
  return items;
}

function assembleReport(rows, generatedAt) {
  const prepared = rows.map(row => ({
    ...row,
    format: formatKey(row.mediaType, row.mediaProductType),
    lifetimeAverageDailyViews: lifetimeAverageDailyViews(row),
    interactionToReach: interactionToReach(row)
  }));
  const formats = new Map();
  for (const row of prepared) {
    if (!formats.has(row.format)) formats.set(row.format, []);
    formats.get(row.format).push(row);
  }
  const formatSummary = [...formats.entries()].map(([format, items]) => {
    const take = (name) => items.map(item => metricOf(item.snapshot, name)).filter(Boolean).map(metric => metric.value);
    const daily = items.map(item => item.lifetimeAverageDailyViews).filter(metric => metric.status === "available").map(metric => metric.value);
    const rates = items.map(item => item.interactionToReach).filter(metric => metric.status === "available").map(metric => metric.value);
    return {
      format,
      count: items.length,
      lifetimeViews: { period: "lifetime", median: take("views").length ? round(median(take("views"))) : null, available: take("views").length, unavailable: items.length - take("views").length },
      lifetimeReach: { period: "lifetime", median: take("reach").length ? round(median(take("reach"))) : null, available: take("reach").length, unavailable: items.length - take("reach").length },
      lifetimeInteractions: { period: "lifetime", median: take("total_interactions").length ? round(median(take("total_interactions"))) : null, available: take("total_interactions").length, unavailable: items.length - take("total_interactions").length },
      lifetimeAverageDailyViews: { label: "Lifetime average daily views", period: "lifetime_average_daily_views", median: daily.length ? round(median(daily)) : null, available: daily.length, status: daily.length ? "available" : "unavailable", note: "Median of each post's lifetime views divided by its age. Not recent momentum." },
      interactionToReach: { label: "Median of per-post interaction-to-reach ratios", method: "median_of_post_ratios", period: "lifetime", median: rates.length ? round(median(rates)) : null, available: rates.length, status: rates.length ? "available" : "unavailable" }
    };
  }).sort((a, b) => (b.lifetimeAverageDailyViews.median || -1) - (a.lifetimeAverageDailyViews.median || -1));

  const byDaily = [...prepared].filter(row => row.lifetimeAverageDailyViews.status === "available").sort((a, b) => b.lifetimeAverageDailyViews.value - a.lifetimeAverageDailyViews.value);
  const quarter = byDaily.length >= 4 ? Math.max(1, Math.floor(byDaily.length / 4)) : 0;
  const topCreative = quarter ? byDaily.slice(0, quarter) : [];
  const bottomCreative = quarter ? byDaily.slice(-quarter) : [];
  const creative = {
    sample: quarter ? "top_and_bottom_quartile_by_lifetime_average_daily_views" : "too_few_posts_for_a_quartile",
    hashtags: recurring(topCreative, bottomCreative, row => hashtags(row.caption)),
    words: recurring(topCreative, bottomCreative, row => words(row.caption))
  };

  const underperforming = bottomCreative.map(row => ({
    id: row.id,
    permalink: row.permalink || "",
    format: row.format,
    publishedAt: row.timestamp || null,
    views: metricOf(row.snapshot, "views") ? metricOf(row.snapshot, "views").value : null,
    viewsStatus: metricOf(row.snapshot, "views") ? "available" : "unavailable",
    reach: metricOf(row.snapshot, "reach") ? metricOf(row.snapshot, "reach").value : null,
    interactions: metricOf(row.snapshot, "total_interactions") ? metricOf(row.snapshot, "total_interactions").value : null,
    lifetimeAverageDailyViews: round(row.lifetimeAverageDailyViews.value),
    period: "lifetime_average_daily_views",
    timezone: row.lifetimeAverageDailyViews.timezone,
    timezoneSource: row.lifetimeAverageDailyViews.timezoneSource
  }));

  const recommendations = [];
  const patterned = formatSummary.filter(item => item.count >= 3 && item.lifetimeAverageDailyViews.median !== null);
  if (patterned[0]) {
    recommendations.push(`Publish more ${patterned[0].format} posts. Across ${patterned[0].lifetimeAverageDailyViews.available} posts with views, that format has the highest median lifetime average daily views (${patterned[0].lifetimeAverageDailyViews.median}). This is the average over each post's whole life, not a measure of the last few days.`);
  }
  const bestRate = [...formatSummary].filter(item => item.count >= 3 && item.interactionToReach.median !== null).sort((a, b) => b.interactionToReach.median - a.interactionToReach.median)[0];
  if (bestRate) {
    recommendations.push(`Use ${bestRate.format} when the goal is interaction. Across ${bestRate.interactionToReach.available} posts, the median of the per-post interaction-to-reach ratios is ${bestRate.interactionToReach.median}.`);
  }
  if (creative.hashtags[0]) {
    recommendations.push(`Keep using ${creative.hashtags[0].token}. It appears on ${creative.hashtags[0].topPosts} of the stronger posts and ${creative.hashtags[0].bottomPosts} of the weaker posts.`);
  } else if (creative.words[0]) {
    recommendations.push(`Captions on the stronger posts more often include "${creative.words[0].token}" (${creative.words[0].topPosts} posts) than captions on the weaker posts (${creative.words[0].bottomPosts} posts).`);
  }
  if (!patterned.length) {
    recommendations.push("The stored set does not yet have three posts in a format with views, so a format recommendation would be a guess.");
  }
  recommendations.push("These figures are Instagram views, reach, and interactions. They are not ROAS, sales, or conversion attribution.");

  return {
    generatedAt,
    reportingPeriod: "lifetime",
    comparability: "Views, reach, and total interactions are ranked on the lifetime period returned for each media item. Posts with an unavailable metric are left out of that ranking. A returned 0 stays 0. Lifetime average daily views divides lifetime views by the age of the post. It is not recent momentum. Interaction-to-reach is calculated for each post, and the format figure is the median of those ratios.",
    attribution: {
      roas: "not_available",
      sales: "not_available",
      conversions: "not_available",
      note: "Instagram media insights do not include revenue. This report does not estimate it."
    },
    metricSupport: METRIC_SUPPORT,
    counts: {
      media: prepared.length,
      withViews: prepared.filter(row => metricOf(row.snapshot, "views")).length,
      viewsUnavailable: prepared.filter(row => !metricOf(row.snapshot, "views")).length
    },
    rankings: {
      views: rankBy(prepared, row => metricOf(row.snapshot, "views")),
      reach: rankBy(prepared, row => metricOf(row.snapshot, "reach")),
      engagement: rankBy(prepared, row => metricOf(row.snapshot, "total_interactions")),
      lifetimeAverageDailyViews: rankBy(prepared, row => row.lifetimeAverageDailyViews)
    },
    formats: formatSummary,
    creative,
    underperforming,
    recommendations,
    media: prepared.map(row => ({
      id: row.id,
      format: row.format,
      mediaType: row.mediaType || "",
      mediaProductType: row.mediaProductType || "",
      publishedAt: row.timestamp || null,
      publicationTimezone: publicationContext(row.timestamp).timezone,
      permalink: row.permalink || "",
      reportedAt: row.snapshot && row.snapshot.retrievedAt || generatedAt,
      reportingTimezone: "UTC",
      mediaAge: mediaAge(row),
      paidOrganic: paidOrganicClassification(),
      metrics: row.snapshot ? row.snapshot.metrics : {},
      lifetimeAverageDailyViews: row.lifetimeAverageDailyViews.status === "available" ? { ...row.lifetimeAverageDailyViews, value: round(row.lifetimeAverageDailyViews.value) } : row.lifetimeAverageDailyViews,
      interactionToReach: row.interactionToReach.status === "available" ? { ...row.interactionToReach, value: round(row.interactionToReach.value) } : row.interactionToReach,
      growth: growthBetweenSnapshots(row.insightsHistory)
    }))
  };
}

module.exports = {
  COMPARABLE_METRICS,
  METRIC_SUPPORT,
  metricsForProduct,
  parseInsightSnapshot,
  snapshotIsFresh,
  assembleReport,
  preserveInsightHistory,
  growthBetweenSnapshots,
  lifetimeAverageDailyViews,
  interactionToReach,
  formatKey
};

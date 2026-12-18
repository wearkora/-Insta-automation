/**
 * WearKORA content strategy. Nothing in this module publishes.
 * Visual notes come from a reviewed thumbnail or still. Motion, audio, and
 * the first three seconds are marked not observed when the file was a still.
 */

const ALLOCATION = [
  { format: "Reels", share: 0.5 },
  { format: "Feed carousel", share: 0.35 },
  { format: "Feed image", share: 0.15 }
];

const PILLARS = [
  { id: "brand_awareness", name: "Brand awareness", objective: "Be remembered for heavyweight construction rather than a generic black tee." },
  { id: "product_discovery", name: "Product discovery", objective: "Show the actual garment, mark, and packaging." },
  { id: "streetwear_lifestyle", name: "Streetwear lifestyle", objective: "Show the oversized fit in wear, without borrowing another brand's design." },
  { id: "product_education", name: "Product education", objective: "Explain GSM, fabric, and wash behavior in plain language." },
  { id: "customer_engagement", name: "Customer engagement", objective: "Ask for a specific reply that can be counted." },
  { id: "direct_conversions", name: "Direct conversions", objective: "Send people to wearkora.in. Do not treat views as orders." }
];

const REVIEWED = {
  "https://www.instagram.com/reel/DcoBg2XAJzF/": {
    asset: "thumbnail",
    observed: {
      openingHook: "The still shows the sentence 'Not all black tees are same.' The caption opens with the same claim and contrasts 160-180 GSM with KORA's 240 GSM.",
      visualComposition: "One reviewed frame shows a folded black tee with a small KORA mark, shot from above on concrete in hard daylight, next to black packaging. The frame has black bars above and below the photograph.",
      productVisibility: "The garment and the KORA hem mark are visible in that frame. The tissue and card are also visible.",
      captionStructure: "Claim, comparison, specification list, product name, link in bio, sign-off, hashtags.",
      cta: "Link in bio."
    },
    notObserved: ["first three seconds of motion", "video duration", "editing and transitions", "audio"]
  },
  "https://www.instagram.com/reel/Dc7yiBQg81b/": {
    asset: "thumbnail",
    observed: {
      openingHook: "The still is a text card, 'I ORDERED MY OWN BRAND', over a close selfie. The caption says the founder does not trust the supplier's 240 GSM claim and ordered KORA as a customer.",
      visualComposition: "One reviewed frame is a tight outdoor selfie in a pink polo, with the headline above the face. No garment from the drop is in that frame.",
      productVisibility: "The KORA garment is not visible in the reviewed frame.",
      captionStructure: "Distrust statement, supplier claim, personal test, promise not to sell a failure, comment prompt, link, hashtags.",
      cta: "Comment WASH to see the wash test. Link in bio."
    },
    notObserved: ["first three seconds of motion", "video duration", "editing and transitions", "audio"]
  },
  "https://www.instagram.com/p/DfJwcJoDlxS/": {
    asset: "feed_image",
    observed: {
      openingHook: "The image leads with the words ACID WASH. The caption starts 'ACID WASH. BUILT DIFFERENT.'",
      visualComposition: "A designed poster: front and back of a black acid-wash hoodie, large type, smoke, and a row of spec icons. The back print includes a face graphic and the lines 'SAME THOUGHTS DIFFERENT ANGLES' and 'REFLECT INNER LIGHT DIFFERENT VIEWS'.",
      productVisibility: "Both sides of the hoodie are shown, with the KORA chest mark, 400 GSM, oversized fit, and the price ₹1,699.",
      captionStructure: "Headline, product description, four spec lines, price, attitude line, shop link, hashtags.",
      cta: "Shop now at wearkora.in."
    },
    notObserved: ["motion", "editing and transitions", "audio", "first three seconds"]
  }
};

function metricValue(snapshot, name) {
  const metric = snapshot && snapshot.metrics && snapshot.metrics[name];
  if (!metric || metric.status !== "available" || typeof metric.value !== "number") return null;
  return metric.value;
}

function analyseWinningPost(post) {
  const permalink = post.url || post.permalink || "";
  const review = REVIEWED[permalink] || null;
  const snapshot = post.insightsSnapshot || post.snapshot || null;
  const interactions = metricValue(snapshot, "total_interactions");
  const reach = metricValue(snapshot, "reach");
  const watch = metricValue(snapshot, "ig_reels_avg_watch_time");
  const skip = metricValue(snapshot, "reels_skip_rate");
  const pattern = [];
  if (interactions !== null && reach !== null && reach > 0) {
    pattern.push({
      status: "observed",
      statement: `Interaction-to-reach for this post is ${(interactions / reach).toFixed(2)} (${interactions} interactions / ${reach} reach).`
    });
  }
  const shares = metricValue(snapshot, "shares");
  const likes = metricValue(snapshot, "likes");
  const comments = metricValue(snapshot, "comments");
  if (shares !== null && likes !== null && comments !== null) {
    pattern.push({
      status: "observed",
      statement: `The interaction mix is ${likes} likes, ${comments} comments, and ${shares} shares.`
    });
  }
  if (watch !== null) {
    pattern.push({
      status: "observed",
      statement: `Average watch time is ${(watch / 1000).toFixed(2)} seconds. That is not the length of the video.`
    });
  } else {
    pattern.push({ status: "not_observed", statement: "Average watch time was not returned for this media type." });
  }
  if (skip !== null) {
    pattern.push({
      status: "observed",
      statement: `Reels skip rate is ${skip}. This says how often playback was skipped. It does not identify the frame that caused the skip.`
    });
  }
  return {
    permalink,
    id: post.postId || post.id || "",
    mediaType: post.mediaType || "",
    mediaProductType: post.mediaProductType || "",
    observed: review ? review.observed : {},
    assetReviewed: review ? review.asset : "none",
    notObserved: review ? review.notObserved : ["caption review not stored", "visual review not stored", "audio", "motion"],
    engagementPattern: pattern,
    hypotheses: review ? [
      "A direct claim in the first line may be why the post traveled. That is a hypothesis. The same claim also appears in posts that were not in this set, and this review cannot separate the claim from the timing, the cover, or distribution.",
      "Showing construction details may help product education. The result on this post does not prove that those details caused the views."
    ] : []
  };
}

function measurementPlan() {
  return {
    reach: { status: "tracked", period: "lifetime", source: "media insights" },
    views: { status: "tracked", period: "lifetime", source: "media insights" },
    interactions: { status: "tracked", period: "lifetime", source: "media insights" },
    profileVisits: { status: "tracked_for_feed_only", period: "lifetime", note: "Reels requests do not return profile_visits. A missing Reel value is unavailable, not zero." },
    followsFromContent: { status: "tracked_for_feed_only", period: "lifetime", note: "The follows metric is returned for feed media when the API supports it. It is not returned for Reels in this client." },
    websiteClicks: { status: "unavailable", value: null, reason: "No website-click metric was returned for the stored feed and Reel media." },
    shopifySessions: { status: "unavailable", value: null, reason: "No Shopify session source is connected." },
    shopifyOrders: { status: "unavailable", value: null, reason: "No Shopify order source is connected. Orders are not inferred from views." },
    roas: "not_available",
    conversionRate: "not_available"
  };
}

const CALENDAR = [
  ["Reels", "brand_awareness", "DISTORT. The back print is the product.", "DISTORT. The back print is the product.\n\n240 GSM. 100% cotton. Oversized fit.\nBlack, maroon, or bottle green. Rs 999.\n\nLink in bio.\nwearkora.in\n\n#kora #wearkora #streetwearindia", "Worn DISTORT frame only. Do not cut in a Shopify flat-lay.", "Link in bio.", ["#kora", "#wearkora", "#streetwearindia"]],
  ["Feed carousel", "product_discovery", "Signature 001. Black or white.", "Signature 001. Black or white.\n\nOversized. 240 GSM. 100% cotton. Sizes S–XXL.\nRs 899.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "On-body Signature frames in both colours. No catalog flat-lay.", "Shop now at wearkora.in.", ["#kora", "#wearkora"]],
  ["Reels", "product_education", "FORM. 240 GSM. 100% cotton.", "FORM. 240 GSM. 100% cotton.\n\nBlack, navy, purple, or maroon. Sizes XS–XXL.\nRs 899.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "Hold for a worn FORM frame. A Shopify catalog photo does not qualify.", "Shop now at wearkora.in.", ["#kora", "#wearkora"]],
  ["Feed image", "direct_conversions", "Signature 001. Black or white.", "Signature 001. Black or white.\n\n240 GSM. 100% cotton. Oversized fit. Sizes S–XXL.\nRs 899.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "One worn Signature still. Price only if it is the current store price.", "Shop now at wearkora.in.", ["#kora", "#wearkora"]],
  ["Reels", "customer_engagement", "Comment the DISTORT colour.", "Comment the DISTORT colour.\n\nBlack. Maroon. Bottle green.\n240 GSM. 100% cotton. Rs 999.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "Worn DISTORT frame. Ask for one listed colour. Do not invent a wash result.", "Comment one colour.", ["#kora", "#wearkora"]],
  ["Feed carousel", "streetwear_lifestyle", "Oversized is the fit on the body.", "Oversized is the fit on the body.\n\nShoulder, sleeve, and hem on a model in size L.\nSizes S–XXL.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "A person wearing the KORA tee. No third-party logos and no flat-lay.", "Shop now at wearkora.in.", ["#kora", "#wearkora"]],
  ["Reels", "brand_awareness", "Built for what moves you.", "Built for what moves you.\n\nSignature 001. The chest graphic is a DTF print.\n240 GSM. 100% cotton. Rs 899.\n\nLink in bio.\nwearkora.in\n\n#kora #wearkora #streetwearindia", "Worn Signature frame. Do not call the print embroidery.", "Link in bio.", ["#kora", "#wearkora", "#streetwearindia"]],
  ["Feed carousel", "product_education", "The tee and the hoodie are different cloth.", "The tee and the hoodie are different cloth.\n\nTees: 240 GSM, 100% cotton.\nORIGIN hoodie: 400 GSM, 90% cotton / 10% polyester. Rs 1,599.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "Worn frames for both cloths. Leave a slide out rather than use a catalog hoodie.", "Shop now at wearkora.in.", ["#kora", "#wearkora"]],
  ["Reels", "product_discovery", "This one is STATIC, not DISTORT.", "This one is STATIC, not DISTORT.\n\nThe front stays quiet. The back carries the graphic.\n240 GSM. 100% cotton. Acid-wash. Rs 999.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "Wait for STATIC on a model. The Shopify back-flat is not this Reel.", "Shop now at wearkora.in.", ["#kora", "#wearkora"]],
  ["Feed image", "direct_conversions", "ORIGIN oversized hoodie.", "ORIGIN oversized hoodie.\n\n400 GSM. 90% cotton / 10% polyester.\nBlack, navy, maroon, or bottle green. Rs 1,599.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "Worn ORIGIN frame only. The current price is Rs 1,599.", "Shop now at wearkora.in.", ["#kora", "#wearkora"]],
  ["Reels", "streetwear_lifestyle", "Same tee. Two colours.", "Same tee. Two colours.\n\nSignature 001 in black, then white, on the body.\n240 GSM. 100% cotton. Rs 899.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "Original wear test. No other streetwear print in the background.", "Shop now at wearkora.in.", ["#kora", "#wearkora"]],
  ["Feed carousel", "customer_engagement", "Comment one colour.", "Comment one colour.\n\nSTATIC or DISTORT. Both are Rs 999.\n240 GSM. 100% cotton. Acid-wash varies piece to piece.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "Worn colour frames only. The vote is the point.", "Comment one colour.", ["#kora", "#wearkora"]],
  ["Reels", "product_education", "KORA orders are made to order.", "KORA orders are made to order.\n\nPrepaid shipping is free.\nCash on delivery is Rs 49.\nDelivery is generally 3–5 business days.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "Say the shipping facts over a worn frame, not a ghost-mannequin hoodie.", "Shop now at wearkora.in.", ["#kora", "#wearkora"]],
  ["Feed carousel", "direct_conversions", "Three prices from the store.", "Three prices from the store.\n\nSignature 001, Rs 899.\nDISTORT, Rs 999.\nORIGIN hoodie, Rs 1,599.\n\nShop now at wearkora.in.\n\n#kora #wearkora", "Current products, current prices, worn frames. Remove a slide rather than use a flat-lay.", "Shop now at wearkora.in.", ["#kora", "#wearkora"]]
];

function buildCalendar(now) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return CALENDAR.map((entry, index) => {
    const [format, pillarId, hook, caption, design, cta, hashtags] = entry;
    const pillar = PILLARS.find(item => item.id === pillarId);
    const day = new Date(start.getTime() + index * 86400000);
    const date = day.toISOString().slice(0, 10);
    return {
      id: `kora-${date}-${pillarId}`,
      date,
      timezone: "UTC",
      day: index + 1,
      format,
      pillar: pillar.name,
      pillarId,
      status: "proposed",
      tested: false,
      hook,
      caption,
      cta,
      hashtags,
      targetAudience: "People in India comparing oversized heavyweight tees and hoodies.",
      objective: pillar.objective,
      creativeBrief: `${format} for ${pillar.name}. Hook: ${hook}`,
      requiredAssets: ["Worn or fit photography of the current KORA garment on a model", "Caption in the existing WearKORA shape: short first line, product facts, shop or link CTA, #kora #wearkora"],
      designInstructions: design,
      measurement: {
        reach: "Compare lifetime reach with the format median after the next snapshot.",
        views: "Compare lifetime views with the format median. Do not call the difference sales.",
        interactions: "Compare this post's interaction-to-reach ratio with the format median.",
        profileVisits: format === "Reels" ? "unavailable for Reels" : "Use the profile_visits value if the API returns it.",
        follows: format === "Reels" ? "unavailable for Reels" : "Use the follows value if the API returns it.",
        websiteClicks: "unavailable",
        shopify: "unavailable",
        passRule: "A concept stays unproven until a later snapshot shows the change in views, reach, and interactions. Views alone do not prove an order."
      }
    };
  });
}

function testedConcepts(posts) {
  return posts.filter(post => REVIEWED[post.url || post.permalink || ""]).map(post => {
    const permalink = post.url || post.permalink;
    const snapshot = post.insightsSnapshot || null;
    return {
      id: `tested-${post.postId}`,
      permalink,
      status: "tested",
      testedAt: post.timestamp || null,
      format: post.mediaProductType === "REELS" ? "Reels" : post.mediaType === "IMAGE" ? "Feed image" : post.mediaType || "",
      result: {
        views: metricValue(snapshot, "views"),
        reach: metricValue(snapshot, "reach"),
        interactions: metricValue(snapshot, "total_interactions"),
        viewsStatus: metricValue(snapshot, "views") === null ? "unavailable" : "available",
        note: "Recorded from the stored lifetime snapshot. A second snapshot is required before growth can be measured."
      },
      nextStep: "Keep the claim-and-proof pattern in the proposed calendar. Do not treat one post as a rule."
    };
  });
}

function allocationCounts(calendar) {
  const counts = {};
  for (const item of calendar) counts[item.format] = (counts[item.format] || 0) + 1;
  return counts;
}

function buildWeeklyReport({ report, posts, now, existingConcepts = {} }) {
  const calendar = buildCalendar(now);
  const concepts = [...testedConcepts(posts), ...calendar.map(item => ({
    id: item.id,
    permalink: "",
    status: existingConcepts[item.id] && existingConcepts[item.id].status === "tested" ? "tested" : "proposed",
    format: item.format,
    pillar: item.pillar,
    date: item.date,
    result: existingConcepts[item.id] ? existingConcepts[item.id].result || null : null,
    nextStep: "Not posted. Publishing is off."
  }))];
  const growthReady = (report.media || []).filter(item => item.growth && item.growth.status === "available").length;
  return {
    generatedAt: now.toISOString(),
    reportingTimezone: "UTC",
    published: false,
    allocation: ALLOCATION,
    calendarCounts: allocationCounts(calendar),
    pillars: PILLARS,
    performance: {
      generatedAt: report.generatedAt,
      counts: report.counts,
      formats: report.formats,
      rankings: report.rankings,
      recommendations: report.recommendations,
      growth: {
        status: growthReady ? "available" : "unavailable",
        postsWithTwoSnapshots: growthReady,
        reason: growthReady ? null : "fewer_than_two_snapshots",
        note: "Growth is the change between stored snapshots. One snapshot cannot show it."
      }
    },
    winningPosts: posts.filter(post => REVIEWED[post.url || ""]).map(analyseWinningPost),
    calendar,
    measurement: measurementPlan(),
    concepts,
    attribution: report.attribution
  };
}

module.exports = {
  ALLOCATION,
  PILLARS,
  buildCalendar,
  analyseWinningPost,
  buildWeeklyReport,
  measurementPlan,
  allocationCounts
};

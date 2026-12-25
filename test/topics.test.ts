import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { createApiKeySession, createCsrfToken, createOwnerSession, encodeSessionCookie } from "../agent/lib/auth.ts";
import {
  handleCreateTopic,
  handleExploreTopic,
  handleGetTopicJson,
  handleHomePage,
  handleInsertPost,
  handleListTopicsJson,
  handleRecategorizeTopic,
  handleTopicPage,
} from "../agent/lib/http-handlers.ts";
import { createLocalTopicStore, createMemoryTopicStore, persistTopicDelta, SEED_TOPICS } from "../agent/lib/topic-store.ts";
import { extractXStatusUrls, parseXPostInput, stanceBreakdown, type TopicPost } from "../agent/lib/topics.ts";
import { CATEGORIZATION_POST_BATCH_SIZE, exploreTopicOnX, insertXPostIntoTopic, recategorizeTopic, type GatewayRunner } from "../agent/lib/x-explorer.ts";

const savedEnv = { ...process.env };

beforeEach(() => {
  process.env.SESSION_SECRET = "test-session-secret-at-least-32-chars-long";
  delete process.env.VERCEL;
});

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
});

function makeAuthCookie(apiKey = "vck_test_gateway_key_1234567890") {
  const session = createApiKeySession({ apiKey, displayName: "Jesse" });
  const cookie = encodeSessionCookie(session).split(";")[0]!;
  const csrf = createCsrfToken(session);
  return { session, cookie, csrf };
}

function makeOwnerCookie() {
  const session = createOwnerSession("Owner");
  const cookie = encodeSessionCookie(session).split(";")[0]!;
  const csrf = createCsrfToken(session);
  return { session, cookie, csrf };
}

test("topics: seeded AI Consciousness and JEPA configs exist with JEPA framing angles", () => {
  const slugs = SEED_TOPICS.map((t) => t.slug);
  assert.deepEqual(slugs, ["ai-consciousness", "jepa"]);

  const jepa = SEED_TOPICS.find((t) => t.slug === "jepa")!;
  assert.equal(jepa.kind, "explorer");
  assert.equal(jepa.posts.length, 0);
  assert.ok(jepa.categories.length >= 4);
  const framingText = `${jepa.subtitle} ${jepa.description} ${jepa.framingPrompts.join(" ")}`;
  assert.match(framingText, /360/i);
  assert.match(framingText, /physical/i);
  assert.match(framingText, /autoregressive/i);
  assert.match(framingText, /diffusion/i);
  assert.match(framingText, /what people on X actually think|practitioners.*on X/i);
});

test("topics: parseXPostInput and extractXStatusUrls normalize X URLs and bare IDs safely", () => {
  assert.deepEqual(parseXPostInput("https://x.com/ylecun/status/1987654321098765432?s=20"), {
    statusId: "1987654321098765432",
    authorHandle: "ylecun",
    canonicalUrl: "https://x.com/ylecun/status/1987654321098765432",
  });
  assert.deepEqual(parseXPostInput("https://mobile.twitter.com/karpathy/statuses/1987654321098765433"), {
    statusId: "1987654321098765433",
    authorHandle: "karpathy",
    canonicalUrl: "https://x.com/karpathy/status/1987654321098765433",
  });
  assert.deepEqual(parseXPostInput("1987654321098765434"), {
    statusId: "1987654321098765434",
    authorHandle: null,
    canonicalUrl: "https://x.com/i/web/status/1987654321098765434",
  });
  assert.equal(parseXPostInput("https://evil.example/ylecun/status/1987654321098765432"), null);
  assert.equal(parseXPostInput("not-a-url"), null);

  // Prefers URL with handle over /i/web/status when deduplicating sources + text
  const extracted = extractXStatusUrls(
    "Practitioner thread: https://x.com/robotics_eng/status/1987654321098765432",
    ["https://x.com/i/web/status/1987654321098765432", "https://x.com/skeptic_ml/status/1987654321098765439"],
  );
  assert.equal(extracted.length, 2);
  assert.equal(extracted.find((x) => x.statusId === "1987654321098765432")?.authorHandle, "robotics_eng");
});

test("topic-store: local filesystem store persists new topics & updates across instances while preserving seeds", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "clog-topics-"));
  try {
    const store1 = createLocalTopicStore(dir);
    const initial = await store1.listTopics();
    assert.deepEqual(
      initial.map((t) => t.slug),
      ["ai-consciousness", "jepa"],
    );

    const created = await store1.createTopic({
      title: "Diffusion Language Models",
      subtitle: "What builders on X think about non-autoregressive text generation.",
      description: "Tracking speed vs quality tradeoffs, coding demos, and skepticism around diffusion LLMs on X.",
      accent: "rose",
      categories: [{ name: "Speed & Latency Reports", description: "Real inference benchmarks shared on X." }],
    });
    assert.equal(created.slug, "diffusion-language-models");

    // Reject duplicate and reserved slugs
    await assert.rejects(() =>
      store1.createTopic({
        slug: "jepa",
        title: "Duplicate JEPA",
        subtitle: "Duplicate",
        description: "Duplicate description here.",
      }),
    );
    await assert.rejects(() =>
      store1.createTopic({
        slug: "auth",
        title: "Auth",
        subtitle: "Reserved",
        description: "Reserved slug test.",
      }),
    );

    // Fresh store instance reads persisted topic
    const store2 = createLocalTopicStore(dir);
    const listed = await store2.listTopics();
    assert.equal(listed.length, 3);
    const loaded = await store2.getTopic("diffusion-language-models");
    assert.ok(loaded);
    assert.equal(loaded.categories.length, 1);
    assert.equal(loaded.accent, "rose");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("x-explorer: handles providerExecuted xSearch (toolResults: [] + sources + text), assigns existing & emergent categories", async () => {
  const jepa = SEED_TOPICS.find((t) => t.slug === "jepa")!;
  let capturedSearchModel = "";
  let capturedSearchSystem = "";
  let capturedCatPrompt = "";

  const mockRunner: GatewayRunner = {
    async runXSearch(params) {
      capturedSearchModel = params.model;
      capturedSearchSystem = params.system;
      return {
        model: params.model,
        // Mirrors verified Vercel AI Gateway xai.tools.xSearch() behavior: providerExecuted=true => toolResults=[]
        toolResultsCount: 0,
        sources: [
          { url: "https://x.com/spatial_builder/status/2001000000000000001", title: "360 JEPA post" },
          { url: "https://x.com/llm_skeptic/status/2001000000000000002", title: "Text JEPA critique" },
          { url: "https://x.com/audio_hacker/status/2001000000000000003", title: "Edge robotics hardware" },
        ],
        text: [
          "@spatial_builder (https://x.com/spatial_builder/status/2001000000000000001): Shipping 360° warehouse scene tracking with V-JEPA latent features — way faster than pixel diffusion.",
          "@llm_skeptic (https://x.com/llm_skeptic/status/2001000000000000002): Still nobody ships JEPA for code or text because discrete tokens don't need latent collapse workarounds.",
          "@audio_hacker (https://x.com/audio_hacker/status/2001000000000000003): Quantizing JEPA encoders onto Jetson Orin for low-latency drone obstacle avoidance.",
        ].join("\n"),
      };
    },
    async runCategorization(params) {
      capturedCatPrompt = params.prompt;
      return {
        newCategories: [
          {
            id: "edge-hardware-deployment",
            name: "Edge & Embedded Deployment",
            description: "Engineers running quantized JEPA encoders on constrained robotics and drone hardware.",
            keyQuestions: ["How small can a useful JEPA world model get on edge silicon?"],
          },
        ],
        posts: [
          {
            url: "https://x.com/spatial_builder/status/2001000000000000001",
            authorHandle: "spatial_builder",
            authorRole: "robotics engineer",
            postedAt: "2026-12-10",
            excerpt: "Shipping 360° warehouse scene tracking with V-JEPA latent features — way faster than pixel diffusion.",
            xReactionSummary: "Argues V-JEPA latent features outperform pixel diffusion on latency for 360° physical scene tracking.",
            stance: "pragmatic",
            categoryId: "physical-vision-builds",
          },
          {
            url: "https://x.com/llm_skeptic/status/2001000000000000002",
            authorHandle: "llm_skeptic",
            authorRole: "ML engineer",
            postedAt: "2026-12-11",
            excerpt: "Still nobody ships JEPA for code or text because discrete tokens don't need latent collapse workarounds.",
            xReactionSummary: "Skeptical of non-vision JEPA; contends discrete token domains favor autoregressive transformers.",
            stance: "skeptical",
            categoryId: "beyond-vision-gap",
          },
          {
            url: "https://x.com/audio_hacker/status/2001000000000000003",
            authorHandle: "audio_hacker",
            authorRole: "embedded ML builder",
            postedAt: "2026-12-12",
            excerpt: "Quantizing JEPA encoders onto Jetson Orin for low-latency drone obstacle avoidance.",
            xReactionSummary: "Demonstrates real interest in compact JEPA encoders for edge hardware deployment.",
            stance: "bullish",
            categoryId: "edge-hardware-deployment",
          },
        ],
        editorialSynthesis: {
          headline: "Builders like JEPA for 360° and edge vision, but X stays skeptical outside physical perception",
          summary: [
            "Practitioners on X report concrete wins using V-JEPA latents for 360° scene understanding and quantized edge robotics, where avoiding pixel reconstruction saves latency.",
            "Outside physical vision, skeptics argue autoregressive transformers remain far easier to train and ship on discrete text and code.",
          ],
          takeaways: [
            "Real builds cluster tightly around 360° perception and edge robotics.",
            "Discrete domains remain the main sticking point raised by X skeptics.",
          ],
        },
      };
    },
  };

  const res = await exploreTopicOnX({
    topic: jepa,
    model: "spacexai/grok-4.20-multi-agent",
    credential: { apiKey: "vck_mock", source: "user-api-key", label: "Test" },
    triggeredBy: "Jesse",
    runner: mockRunner,
  });

  assert.equal(capturedSearchModel, "spacexai/grok-4.20-multi-agent");
  assert.match(capturedSearchSystem, /WHAT PEOPLE ON X ACTUALLY THINK/);
  assert.match(capturedSearchSystem, /DO NOT write dry academic paper summaries/);
  assert.match(capturedCatPrompt, /https:\/\/x\.com\/spatial_builder\/status\/2001000000000000001/);

  assert.equal(res.postsAdded, 3);
  assert.equal(res.categoriesCreated, 1);
  assert.equal(res.sourcesCount, 3);
  assert.equal(res.topic.posts.length, 3);
  assert.equal(res.topic.categories.length, 5);
  assert.ok(res.topic.categories.some((c) => c.id === "edge-hardware-deployment" && c.origin === "llm"));
  assert.equal(res.topic.editorialSynthesis?.headline, "Builders like JEPA for 360° and edge vision, but X stays skeptical outside physical perception");

  // Running again with the same posts deduplicates by status ID
  const res2 = await exploreTopicOnX({
    topic: res.topic,
    credential: { apiKey: "vck_mock", source: "user-api-key", label: "Test" },
    runner: mockRunner,
  });
  assert.equal(res2.postsAdded, 0);
  assert.equal(res2.categoriesCreated, 0);
  assert.equal(res2.topic.posts.length, 3);
});

test("x-explorer: single X post insertion works with URL or bare ID, respects note, oEmbed, and category hint", async () => {
  const jepa = SEED_TOPICS.find((t) => t.slug === "jepa")!;

  const mockRunner: GatewayRunner = {
    async fetchOEmbed() {
      return {
        text: "We benchmarked V-JEPA against a diffusion transformer on 360 camera feeds; JEPA won on control latency.",
        authorName: "Dr. Vision",
        authorHandle: "dr_vision",
      };
    },
    async runXSearch(params) {
      return {
        model: params.model,
        toolResultsCount: 0,
        sources: [{ url: "https://x.com/dr_vision/status/2002000000000000099" }],
        text: "Post compares V-JEPA vs DiT for 360 control latency.",
      };
    },
    async runCategorization() {
      return {
        newCategories: [],
        posts: [
          {
            url: "https://x.com/dr_vision/status/2002000000000000099",
            authorHandle: "dr_vision",
            authorName: "Dr. Vision",
            authorRole: "vision researcher",
            excerpt: "We benchmarked V-JEPA against a diffusion transformer on 360 camera feeds; JEPA won on control latency.",
            xReactionSummary: "Reports lower control latency with V-JEPA than a diffusion transformer on 360° feeds.",
            stance: "pragmatic",
            categoryId: "vs-autoregressive-diffusion",
          },
        ],
      };
    },
  };

  const inserted = await insertXPostIntoTopic({
    topic: jepa,
    postUrlOrId: "2002000000000000099", // bare status ID
    userNote: "Great head-to-head DiT vs V-JEPA benchmark",
    categoryHint: "vs-autoregressive-diffusion",
    model: "spacexai/grok-4.3",
    credential: { apiKey: "vck_mock", source: "user-api-key", label: "Test" },
    triggeredBy: "Jesse",
    runner: mockRunner,
  });

  assert.equal(inserted.model, "spacexai/grok-4.3");
  assert.equal(inserted.postsAdded, 1);
  assert.equal(inserted.post.id, "2002000000000000099");
  assert.equal(inserted.post.authorHandle, "dr_vision");
  assert.equal(inserted.post.url, "https://x.com/dr_vision/status/2002000000000000099");
  assert.equal(inserted.post.categoryId, "vs-autoregressive-diffusion");
  assert.equal(inserted.post.userNote, "Great head-to-head DiT vs V-JEPA benchmark");

  // Recategorize preserves userNote and can move posts / add synthesis
  const recat = await recategorizeTopic({
    topic: inserted.topic,
    credential: { apiKey: "vck_mock", source: "user-api-key", label: "Test" },
    runner: {
      ...mockRunner,
      async runCategorization() {
        return {
          newCategories: [],
          posts: [
            {
              url: "https://x.com/dr_vision/status/2002000000000000099",
              authorHandle: "dr_vision",
              excerpt: inserted.post.excerpt,
              xReactionSummary: "Concrete latency win for V-JEPA over DiT in 360° control loops.",
              stance: "pragmatic",
              categoryId: "physical-vision-builds",
            },
          ],
          editorialSynthesis: {
            headline: "Early JEPA signal points to 360° control latency wins",
            summary: ["Benchmark reports on X highlight V-JEPA outperforming diffusion transformers on control latency."],
            takeaways: ["Control latency is where practitioners see JEPA's clearest edge."],
          },
        };
      },
    },
  });

  assert.equal(recat.topic.posts[0]?.categoryId, "physical-vision-builds");
  assert.equal(recat.topic.posts[0]?.userNote, "Great head-to-head DiT vs V-JEPA benchmark");
  assert.match(recat.topic.editorialSynthesis?.headline ?? "", /360° control latency/);
});

test("x-explorer: insert keeps the requested status when surrounding posts are listed first", async () => {
  const jepa = SEED_TOPICS.find((t) => t.slug === "jepa")!;
  const targetId = "2002000000000000099";
  const surroundingId = "2002000000000000088";

  const mockRunner: GatewayRunner = {
    async fetchOEmbed() {
      return {
        text: "Target post: V-JEPA beat a diffusion transformer on 360 camera control latency.",
        authorName: "Dr. Vision",
        authorHandle: "dr_vision",
      };
    },
    async runXSearch(params) {
      return {
        model: params.model,
        toolResultsCount: 0,
        sources: [
          { url: `https://x.com/other_voice/status/${surroundingId}` },
          { url: `https://x.com/dr_vision/status/${targetId}` },
        ],
        text: [
          `@other_voice (https://x.com/other_voice/status/${surroundingId}): Surrounding reply claiming JEPA is only a demo.`,
          `@dr_vision (https://x.com/dr_vision/status/${targetId}): Target post about 360 control latency.`,
        ].join("\n"),
      };
    },
    async runCategorization() {
      return {
        newCategories: [],
        posts: [
          {
            url: `https://x.com/other_voice/status/${surroundingId}`,
            authorHandle: "other_voice",
            authorName: "Other Voice",
            excerpt: "Surrounding reply claiming JEPA is only a demo and not ready for robots.",
            xReactionSummary: "Dismisses JEPA as a lab demo with no shipping robotics evidence.",
            stance: "skeptical",
            categoryId: "x-hype-vs-reality",
          },
          {
            url: `https://x.com/dr_vision/status/${targetId}`,
            authorHandle: "dr_vision",
            authorName: "Dr. Vision",
            excerpt: "Target post: V-JEPA beat a diffusion transformer on 360 camera control latency.",
            xReactionSummary: "Reports lower control latency with V-JEPA than a diffusion transformer on 360° feeds.",
            stance: "pragmatic",
            categoryId: "vs-autoregressive-diffusion",
          },
        ],
      };
    },
  };

  const inserted = await insertXPostIntoTopic({
    topic: jepa,
    postUrlOrId: `https://x.com/dr_vision/status/${targetId}`,
    credential: { apiKey: "vck_mock", source: "user-api-key", label: "Test" },
    runner: mockRunner,
  });

  assert.equal(inserted.post.id, targetId);
  assert.equal(inserted.post.url, `https://x.com/dr_vision/status/${targetId}`);
  assert.equal(inserted.post.authorHandle, "dr_vision");
  assert.match(inserted.post.excerpt, /Target post/);
  assert.equal(inserted.post.stance, "pragmatic");
  assert.equal(inserted.topic.posts.length, 1);
  assert.equal(inserted.topic.posts[0]?.authorHandle, "dr_vision");
});

test("x-explorer: insert falls back to the requested post when categorization returns only surrounding statuses", async () => {
  const jepa = SEED_TOPICS.find((t) => t.slug === "jepa")!;
  const targetId = "2002000000000000199";
  const surroundingId = "2002000000000000188";

  const inserted = await insertXPostIntoTopic({
    topic: jepa,
    postUrlOrId: targetId,
    userNote: "Track the original benchmark post",
    credential: { apiKey: "vck_mock", source: "user-api-key", label: "Test" },
    runner: {
      async fetchOEmbed() {
        return {
          text: "Original target excerpt about V-JEPA control latency on 360 feeds.",
          authorName: "Dr. Vision",
          authorHandle: "dr_vision",
        };
      },
      async runXSearch(params) {
        return {
          model: params.model,
          toolResultsCount: 0,
          sources: [{ url: `https://x.com/other_voice/status/${surroundingId}` }],
          text: `@other_voice (https://x.com/other_voice/status/${surroundingId}): Surrounding reply only.`,
        };
      },
      async runCategorization() {
        return {
          newCategories: [],
          posts: [
            {
              url: `https://x.com/other_voice/status/${surroundingId}`,
              authorHandle: "other_voice",
              excerpt: "Surrounding reply claiming JEPA is only a demo and not ready for robots.",
              xReactionSummary: "Dismisses JEPA as a lab demo with no shipping robotics evidence.",
              stance: "skeptical",
              categoryId: "x-hype-vs-reality",
            },
          ],
        };
      },
    },
  });

  assert.equal(inserted.post.id, targetId);
  assert.equal(inserted.post.authorHandle, "dr_vision");
  assert.match(inserted.post.excerpt, /Original target excerpt/);
  assert.equal(inserted.post.userNote, "Track the original benchmark post");
  assert.doesNotMatch(inserted.post.excerpt, /Surrounding reply/);
});

test("x-explorer: recategorize batches topics larger than the 24-post schema cap", async () => {
  const jepa = SEED_TOPICS.find((t) => t.slug === "jepa")!;
  const postCount = CATEGORIZATION_POST_BATCH_SIZE + 3;
  const posts: TopicPost[] = Array.from({ length: postCount }, (_, index) => {
    const statusId = `20050000000000000${String(index).padStart(2, "0")}`;
    return {
      id: statusId,
      url: `https://x.com/jepa_builder/status/${statusId}`,
      authorHandle: "jepa_builder",
      excerpt: `Practitioner report ${index} on JEPA latency in a 360° control loop.`,
      xReactionSummary: `Original reaction ${index} before recategorization.`,
      stance: "curious",
      categoryId: "x-hype-vs-reality",
      addedAt: "2026-12-18T00:00:00.000Z",
    };
  });
  const topic = { ...jepa, posts };

  let calls = 0;
  const recat = await recategorizeTopic({
    topic,
    credential: { apiKey: "vck_mock", source: "user-api-key", label: "Test" },
    runner: {
      async runXSearch() {
        throw new Error("recategorize should not search X");
      },
      async runCategorization({ prompt }) {
        calls += 1;
        const batchIds = [...prompt.matchAll(/id=(\d+)/g)].map((match) => match[1]!);
        assert.ok(batchIds.length <= CATEGORIZATION_POST_BATCH_SIZE);
        return {
          newCategories: [],
          posts: batchIds.map((statusId) => ({
            url: `https://x.com/jepa_builder/status/${statusId}`,
            authorHandle: "jepa_builder",
            excerpt: `Updated excerpt for ${statusId} after batch recategorization.`,
            xReactionSummary: `Recategorized reaction for status ${statusId}.`,
            stance: "pragmatic" as const,
            categoryId: "physical-vision-builds",
          })),
          editorialSynthesis: {
            headline: `Batch ${calls} refreshed the JEPA discourse`,
            summary: ["Each recategorize batch classified every post it was given."],
            takeaways: ["Topics larger than 24 posts still get a full recategorize pass."],
          },
        };
      },
    },
  });

  assert.equal(calls, 2);
  assert.equal(recat.postPatches?.length, postCount);
  assert.equal(recat.topic.posts.length, postCount);
  assert.ok(recat.topic.posts.every((post) => post.categoryId === "physical-vision-builds"));
  assert.ok(recat.topic.posts.every((post) => post.stance === "pragmatic"));
  assert.equal(recat.topic.posts.find((post) => post.id === posts[24]?.id)?.xReactionSummary, `Recategorized reaction for status ${posts[24]?.id}.`);
});

test("http routes: public reads work anonymously; writes require sign-in; signed-in end-to-end flow persists and renders", async () => {
  const store = createMemoryTopicStore();
  const mockRunner: GatewayRunner = {
    async runXSearch(params) {
      return {
        model: params.model,
        toolResultsCount: 0,
        sources: [{ url: "https://x.com/jepa_builder/status/2003000000000000010" }],
        text: "@jepa_builder (https://x.com/jepa_builder/status/2003000000000000010): Using V-JEPA for 360 camera anomaly detection.",
      };
    },
    async runCategorization() {
      return {
        newCategories: [],
        posts: [
          {
            url: "https://x.com/jepa_builder/status/2003000000000000010",
            authorHandle: "jepa_builder",
            excerpt: "Using V-JEPA for 360 camera anomaly detection in our warehouse fleet.",
            xReactionSummary: "Practitioner deploying V-JEPA on 360° physical camera streams.",
            stance: "pragmatic",
            categoryId: "physical-vision-builds",
          },
        ],
        editorialSynthesis: {
          headline: "JEPA sees real 360° vision deployments while text remains untouched",
          summary: ["Warehouse robotics teams are adopting V-JEPA for 360° anomaly detection."],
          takeaways: ["360° physical perception is the strongest real-world JEPA wedge."],
        },
      };
    },
  };

  // 1. Public reads succeed without auth
  const homeRes = await handleHomePage(new Request("http://localhost:2000/"), "GET", { store });
  assert.equal(homeRes.status, 200);
  const homeHtml = await homeRes.text();
  assert.match(homeHtml, /<h1>What people actually think<\/h1>/);
  assert.doesNotMatch(homeHtml, /What people on X actually think/);
  assert.match(homeHtml, /AI Consciousness/);
  assert.match(homeHtml, /\/topics\/ai-consciousness/);
  assert.match(homeHtml, /\/topics\/jepa/);
  assert.match(homeHtml, /<a class="btn" href="\/auth\?returnTo=%2F">Sign in<\/a>/);
  assert.match(homeHtml, /<a class="btn" href="\/auth\?returnTo=%2F">Sign in to manage topics<\/a>/);
  assert.doesNotMatch(homeHtml, /class="btn secondary"[^>]*>Sign in to manage topics/);
  assert.equal(homeRes.headers.get("vary"), "Cookie");

  const aiTopicRes = await handleTopicPage(new Request("http://localhost:2000/topics/ai-consciousness"), "ai-consciousness", "GET", { store });
  assert.equal(aiTopicRes.status, 200);
  const aiTopicHtml = await aiTopicRes.text();
  assert.match(aiTopicHtml, /<h1>AI Consciousness<\/h1>/);
  assert.match(aiTopicHtml, /what people actually think and argue/);
  assert.match(aiTopicHtml, /methodology used to filter and classify each post/);
  assert.match(aiTopicHtml, /d1-ultra/);
  assert.match(aiTopicHtml, /Decision-1/);
  assert.match(aiTopicHtml, /elephant-1/);
  assert.match(aiTopicHtml, /mammoth-1/);
  assert.match(aiTopicHtml, /id="latest-findings"/);
  assert.match(aiTopicHtml, /Machine consciousness on X: who rejects it/);
  assert.doesNotMatch(aiTopicHtml, /<h1>Machine consciousness on X/);
  assert.match(aiTopicHtml, /id="round7"/);
  assert.match(aiTopicHtml, /577/);
  assert.match(aiTopicHtml, /Sign in to update this topic/);
  assert.match(aiTopicHtml, /<a class="btn" href="\/auth\?returnTo=%2Ftopics%2Fai-consciousness">Sign in<\/a>/);

  const jepaRes = await handleTopicPage(new Request("http://localhost:2000/topics/jepa"), "jepa", "GET", { store });
  assert.equal(jepaRes.status, 200);
  const jepaHtml = await jepaRes.text();
  assert.match(jepaHtml, /Real Builds: 360° Scene Understanding/);
  assert.match(jepaHtml, /JEPA vs\. Autoregressive &amp; Diffusion Transformers/);
  assert.match(jepaHtml, /Sign in to update this topic/);

  const listJson = await handleListTopicsJson({ store });
  assert.equal(listJson.status, 200);
  assert.equal((await listJson.json()).topics.length, 2);

  const singleJson = await handleGetTopicJson("jepa", { store });
  assert.equal(singleJson.status, 200);

  // 2. Unauthenticated write attempts are rejected (401 on JSON API, 303 to /auth on HTML form)
  const unauthApi = await handleExploreTopic(
    new Request("http://localhost:2000/api/topics/jepa/explore", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:2000" },
      body: JSON.stringify({ model: "spacexai/grok-4.7" }),
    }),
    "jepa",
    { store, runner: mockRunner },
  );
  assert.equal(unauthApi.status, 401);

  const unauthForm = await handleCreateTopic(
    new Request("http://localhost:2000/topics", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:2000" },
      body: "title=Test&subtitle=Test+sub&description=Test+description+text",
    }),
    { store },
  );
  assert.equal(unauthForm.status, 303);
  assert.match(unauthForm.headers.get("location") ?? "", /^\/auth/);

  // 3. Owner can explore JEPA, insert a post, recategorize, and create a new topic
  process.env.AI_GATEWAY_API_KEY = "vck_deployment_owner_key_123456";
  const { cookie, csrf } = makeOwnerCookie();

  const exploreRes = await handleExploreTopic(
    new Request("http://localhost:2000/api/topics/jepa/explore", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:2000", cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ model: "spacexai/grok-4.7", focusQuery: "360 vision" }),
    }),
    "jepa",
    { store, runner: mockRunner },
  );
  assert.equal(exploreRes.status, 200);
  const exploreJson = await exploreRes.json();
  assert.equal(exploreJson.ok, true);
  assert.equal(exploreJson.postsAdded, 1);
  assert.equal(exploreJson.model, "spacexai/grok-4.7");

  // Re-fetch /topics/jepa as signed-in user: renders the new post, workbench, private cache-control, and never leaks key
  const jepaAfterRes = await handleTopicPage(new Request("http://localhost:2000/topics/jepa", { headers: { cookie } }), "jepa", "GET", { store });
  assert.equal(jepaAfterRes.status, 200);
  assert.equal(jepaAfterRes.headers.get("cache-control"), "private, no-store");
  const jepaAfterHtml = await jepaAfterRes.text();
  assert.match(jepaAfterHtml, /@jepa_builder/);
  assert.match(jepaAfterHtml, /360 camera anomaly detection/);
  assert.match(jepaAfterHtml, /Run live X exploration/);
  assert.match(jepaAfterHtml, /Analyze &amp; insert post/);
  assert.match(jepaAfterHtml, /Recategorize 1 posts/);
  assert.ok(!jepaAfterHtml.includes("vck_secret_never_leak_987654321"), "gateway key must never appear in HTML");

  // Insert post via HTML form with CSRF token
  const insertFormRes = await handleInsertPost(
    new Request("http://localhost:2000/topics/jepa/posts", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:2000", cookie },
      body: new URLSearchParams({
        _csrf: csrf,
        postUrl: "https://x.com/jepa_builder/status/2003000000000000011",
        userNote: "Follow-up thread",
        categoryHint: "auto",
      }).toString(),
    }),
    "jepa",
    { store, runner: mockRunner },
  );
  assert.equal(insertFormRes.status, 303);
  assert.match(insertFormRes.headers.get("location") ?? "", /^\/topics\/jepa\?notice=/);

  // Recategorize via API
  const recatRes = await handleRecategorizeTopic(
    new Request("http://localhost:2000/api/topics/jepa/recategorize", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:2000", cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ model: "spacexai/grok-4.3" }),
    }),
    "jepa",
    { store, runner: mockRunner },
  );
  assert.equal(recatRes.status, 200);
  assert.equal((await recatRes.json()).postsRecategorized, 1);

  // Create a new topic via form with CSRF
  const createRes = await handleCreateTopic(
    new Request("http://localhost:2000/topics", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:2000", cookie },
      body: new URLSearchParams({
        _csrf: csrf,
        title: "World Models",
        subtitle: "What X thinks about video world models vs simulators.",
        description: "Tracking practitioner takes on Genie, Cosmos, and learned physics simulators.",
        accent: "amber",
      }).toString(),
    }),
    { store },
  );
  assert.equal(createRes.status, 303);
  assert.match(createRes.headers.get("location") ?? "", /^\/topics\/world-models\?notice=/);
  assert.ok(await store.getTopic("world-models"));
});

test("http routes: non-owner sessions cannot write seeded topics or create topics", async () => {
  const store = createMemoryTopicStore();
  const { cookie, csrf } = makeAuthCookie();

  const exploreRes = await handleExploreTopic(
    new Request("http://localhost:2000/api/topics/jepa/explore", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:2000", cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ model: "spacexai/grok-4.7" }),
    }),
    "jepa",
    { store },
  );
  assert.equal(exploreRes.status, 403);

  const aiRes = await handleRecategorizeTopic(
    new Request("http://localhost:2000/api/topics/ai-consciousness/recategorize", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:2000", cookie, "x-csrf-token": csrf },
      body: JSON.stringify({ model: "spacexai/grok-4.7" }),
    }),
    "ai-consciousness",
    { store },
  );
  assert.equal(aiRes.status, 403);
  assert.match((await aiRes.json()).error, /read-only/i);

  const createRes = await handleCreateTopic(
    new Request("http://localhost:2000/api/topics", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "http://localhost:2000", cookie, "x-csrf-token": csrf },
      body: JSON.stringify({
        title: "World Models",
        subtitle: "What X thinks about video world models.",
        description: "Tracking practitioner takes on learned physics simulators.",
      }),
    }),
    { store },
  );
  assert.equal(createRes.status, 403);
  assert.equal(await store.getTopic("world-models"), null);

  const jepaPage = await handleTopicPage(new Request("http://localhost:2000/topics/jepa", { headers: { cookie } }), "jepa", "GET", { store });
  const jepaHtml = await jepaPage.text();
  assert.match(jepaHtml, /shared-store updates require Owner Mode/);
  assert.doesNotMatch(jepaHtml, /Run live X exploration/);
});

test("topic-store: concurrent saves merge new posts without losing either write", async () => {
  const store = createMemoryTopicStore();
  const jepa = (await store.getTopic("jepa"))!;
  const now = new Date().toISOString();

  const postA = {
    id: "2004000000000000001",
    url: "https://x.com/builder_a/status/2004000000000000001",
    authorHandle: "builder_a",
    excerpt: "First concurrent JEPA warehouse build note from X.",
    xReactionSummary: "Reports a real 360 JEPA deployment from the first writer.",
    stance: "pragmatic" as const,
    categoryId: "physical-vision-builds",
    addedAt: now,
  };
  const postB = {
    id: "2004000000000000002",
    url: "https://x.com/builder_b/status/2004000000000000002",
    authorHandle: "builder_b",
    excerpt: "Second concurrent JEPA warehouse build note from X.",
    xReactionSummary: "Reports a real 360 JEPA deployment from the second writer.",
    stance: "bullish" as const,
    categoryId: "physical-vision-builds",
    addedAt: now,
  };

  const [savedA, savedB] = await Promise.all([
    persistTopicDelta(store, "jepa", {
      newPosts: [postA],
      run: {
        id: "run-a",
        ranAt: now,
        kind: "explore",
        model: "spacexai/grok-4.7",
        postsAdded: 1,
        categoriesCreated: 0,
        sourcesCount: 1,
      },
    }),
    persistTopicDelta(store, "jepa", {
      newPosts: [postB],
      run: {
        id: "run-b",
        ranAt: now,
        kind: "explore",
        model: "spacexai/grok-4.7",
        postsAdded: 1,
        categoriesCreated: 0,
        sourcesCount: 1,
      },
    }),
  ]);

  const latest = await store.getTopic("jepa");
  assert.ok(latest);
  const ids = latest.posts.map((p) => p.id).sort();
  assert.deepEqual(ids, ["2004000000000000001", "2004000000000000002"]);
  assert.equal(latest.runs.length, 2);
  assert.ok(savedA.topic.revision >= 1);
  assert.ok(savedB.topic.revision >= 1);
  assert.equal(jepa.posts.length, 0);
});

test("x-explorer: ungrounded exploration posts are dropped and excluded from stance totals", async () => {
  const jepa = SEED_TOPICS.find((t) => t.slug === "jepa")!;
  const mockRunner: GatewayRunner = {
    async runXSearch(params) {
      return {
        model: params.model,
        toolResultsCount: 0,
        sources: [{ url: "https://x.com/grounded_builder/status/2005000000000000001" }],
        text: "@grounded_builder (https://x.com/grounded_builder/status/2005000000000000001): Shipping a 360 JEPA tracker.",
      };
    },
    async runCategorization() {
      return {
        newCategories: [],
        posts: [
          {
            url: "https://x.com/grounded_builder/status/2005000000000000001",
            authorHandle: "grounded_builder",
            excerpt: "Shipping a 360 JEPA tracker on warehouse cameras.",
            xReactionSummary: "Practitioner shipping a grounded 360 JEPA build.",
            stance: "pragmatic",
            categoryId: "physical-vision-builds",
          },
          {
            url: "https://x.com/invented_handle/status/2005000000000000999",
            authorHandle: "invented_handle",
            excerpt: "This status ID was never returned by X Search citations.",
            xReactionSummary: "Ungrounded claim that must not be stored or counted.",
            stance: "bullish",
            categoryId: "physical-vision-builds",
          },
          {
            url: "https://x.com/profile_only",
            authorHandle: "profile_only",
            excerpt: "Author profile URL with no status citation.",
            xReactionSummary: "Profile-only citation that must be dropped.",
            stance: "curious",
            categoryId: "physical-vision-builds",
          },
        ],
      };
    },
  };

  const res = await exploreTopicOnX({
    topic: jepa,
    credential: { apiKey: "vck_mock", source: "user-api-key", label: "Test" },
    runner: mockRunner,
  });

  assert.equal(res.postsAdded, 1);
  assert.equal(res.topic.posts.length, 1);
  assert.equal(res.topic.posts[0]?.id, "2005000000000000001");
  assert.equal(res.topic.posts[0]?.url, "https://x.com/grounded_builder/status/2005000000000000001");
  const breakdown = stanceBreakdown(res.topic.posts);
  assert.equal(breakdown.pragmatic.n, 1);
  assert.equal(breakdown.bullish.n, 0);
  assert.equal(breakdown.curious.n, 0);
});

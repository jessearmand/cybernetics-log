import { z } from "zod";

export const TOPIC_ACCENTS = ["indigo", "teal", "amber", "rose", "slate"] as const;
export type TopicAccent = (typeof TOPIC_ACCENTS)[number];

export const POST_STANCES = ["bullish", "pragmatic", "curious", "skeptical", "critical", "reporting"] as const;
export type PostStance = (typeof POST_STANCES)[number];

export const STANCE_META: Readonly<Record<PostStance, { readonly label: string; readonly color: string; readonly description: string }>> = {
  bullish: { label: "Bullish", color: "#2563eb", description: "Strong conviction, active adoption, or high optimism" },
  pragmatic: { label: "Pragmatic", color: "#0f766e", description: "Hands-on engineering tradeoffs, concrete builds, nuanced constraints" },
  curious: { label: "Curious", color: "#d97706", description: "Open inquiry, probing questions, or weighing competing claims" },
  skeptical: { label: "Skeptical", color: "#ea580c", description: "Doubtful of hype, questioning benchmarks or generalization" },
  critical: { label: "Critical", color: "#dc2626", description: "Direct pushback, strong disagreement, or dismissal" },
  reporting: { label: "Reporting", color: "#64748b", description: "Sharing demos, releases, benchmarks, or summarizing debate neutrally" },
};

export const X_EXPLORER_MODELS = [
  {
    id: "spacexai/grok-4.7",
    label: "Grok 4.7 (Default)",
    mode: "balanced",
    description: "Balanced live X search and practitioner discourse synthesis via Vercel AI Gateway.",
  },
  {
    id: "spacexai/grok-4.20-multi-agent",
    label: "Grok 4.20 Multi-Agent (Deep sweep)",
    mode: "deep",
    description: "Broader multi-angle X sweep for deeper coverage across threads and counter-arguments.",
  },
  {
    id: "spacexai/grok-4.3",
    label: "Grok 4.3 (Fast)",
    mode: "fast",
    description: "Faster, lower-cost X search for quick topic checks or single-post lookups.",
  },
] as const;

export type XExplorerModelId = (typeof X_EXPLORER_MODELS)[number]["id"];
export const DEFAULT_X_EXPLORER_MODEL: XExplorerModelId = "spacexai/grok-4.7";

export function isXExplorerModelId(value: string): value is XExplorerModelId {
  return X_EXPLORER_MODELS.some((m) => m.id === value);
}

export function resolveExplorerModel(value?: string | null): XExplorerModelId {
  if (value && isXExplorerModelId(value)) return value;
  return DEFAULT_X_EXPLORER_MODEL;
}

export const TopicCategorySchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().min(2).max(120),
  description: z.string().min(4).max(600),
  keyQuestions: z.array(z.string().min(4).max(240)).max(6).optional(),
  createdAt: z.string(),
  origin: z.enum(["seed", "llm", "user"]),
});
export type TopicCategory = z.infer<typeof TopicCategorySchema>;

export const TopicPostSchema = z.object({
  id: z.string().min(1).max(128),
  url: z.string().url(),
  authorHandle: z.string().min(1).max(64),
  authorName: z.string().max(120).optional(),
  authorRole: z.string().max(80).optional(),
  postedAt: z.string().max(64).optional(),
  excerpt: z.string().min(4).max(1400),
  xReactionSummary: z.string().min(4).max(600),
  stance: z.enum(POST_STANCES),
  categoryId: z.string().min(1).max(64),
  addedAt: z.string(),
  addedBy: z.string().max(120).optional(),
  sourceModel: z.string().max(120).optional(),
  userNote: z.string().max(500).optional(),
});
export type TopicPost = z.infer<typeof TopicPostSchema>;

export const ExplorationRunSchema = z.object({
  id: z.string().min(1).max(80),
  ranAt: z.string(),
  kind: z.enum(["explore", "insert-post", "recategorize"]),
  model: z.string().min(1).max(120),
  query: z.string().max(500).optional(),
  postsAdded: z.number().int().min(0),
  categoriesCreated: z.number().int().min(0),
  synthesis: z.string().max(1000).optional(),
  sourcesCount: z.number().int().min(0),
  triggeredBy: z.string().max(120).optional(),
});
export type ExplorationRun = z.infer<typeof ExplorationRunSchema>;

export const EditorialSynthesisSchema = z.object({
  headline: z.string().min(6).max(160),
  summary: z.array(z.string().min(10).max(900)).min(1).max(4),
  takeaways: z.array(z.string().min(6).max(280)).max(6),
  updatedAt: z.string(),
  model: z.string().min(1).max(120),
});
export type EditorialSynthesis = z.infer<typeof EditorialSynthesisSchema>;

export const TopicRecordSchema = z.object({
  slug: z.string().min(2).max(64).refine(isValidTopicSlug, "Invalid or reserved topic slug"),
  title: z.string().min(2).max(100),
  subtitle: z.string().min(4).max(360),
  description: z.string().min(8).max(1500),
  accent: z.enum(TOPIC_ACCENTS),
  kind: z.enum(["corpus", "explorer"]),
  framingPrompts: z.array(z.string().min(4).max(600)).max(8),
  editorialSynthesis: EditorialSynthesisSchema.optional(),
  categories: z.array(TopicCategorySchema),
  posts: z.array(TopicPostSchema),
  runs: z.array(ExplorationRunSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
  revision: z.number().int().min(0).default(0),
});
export type TopicRecord = z.infer<typeof TopicRecordSchema>;

export const RESERVED_SLUGS = new Set(["index", "new", "create", "api", "auth", "signin", "logout", "about", "rounds", "topics", "github"]);

export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function isValidTopicSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]?$/.test(slug) && !RESERVED_SLUGS.has(slug);
}

export function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@+/, "").replace(/[^a-zA-Z0-9_]/g, "").slice(0, 40) || "unknown";
}

export interface ParsedXPostInput {
  readonly statusId: string;
  readonly authorHandle: string | null;
  readonly canonicalUrl: string;
}

/**
 * Parses an X/Twitter post URL or a bare numeric status ID into a normalized shape.
 * Rejects non-X domains and malformed inputs.
 */
export function parseXPostInput(rawInput: string): ParsedXPostInput | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Bare status ID (X snowflake IDs are numeric, typically 10–25 digits)
  if (/^\d{8,25}$/.test(trimmed)) {
    return {
      statusId: trimmed,
      authorHandle: null,
      canonicalUrl: `https://x.com/i/web/status/${trimmed}`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed.startsWith("http") ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.toLowerCase();
  if (!/^(?:(?:www|mobile|m)\.)?(?:x\.com|twitter\.com)$/.test(host)) return null;

  // Matches /<handle>/status/<id> or /i/web/status/<id> or /i/status/<id>
  const webMatch = /^\/i\/(?:web\/)?status(?:es)?\/(\d{8,25})(?:\/.*)?$/i.exec(parsed.pathname);
  if (webMatch) {
    const statusId = webMatch[1]!;
    return { statusId, authorHandle: null, canonicalUrl: `https://x.com/i/web/status/${statusId}` };
  }

  const userMatch = /^\/([A-Za-z0-9_]{1,40})\/status(?:es)?\/(\d{8,25})(?:\/.*)?$/i.exec(parsed.pathname);
  if (userMatch) {
    const authorHandle = userMatch[1]!;
    const statusId = userMatch[2]!;
    return { statusId, authorHandle, canonicalUrl: `https://x.com/${authorHandle}/status/${statusId}` };
  }

  return null;
}

/**
 * Extracts normalized X status URLs from arbitrary text and AI SDK source arrays.
 */
export function extractXStatusUrls(text: string, sourceUrls: readonly string[] = []): ParsedXPostInput[] {
  const byId = new Map<string, ParsedXPostInput>();
  const record = (candidate: string) => {
    const parsed = parseXPostInput(candidate);
    if (!parsed) return;
    const prev = byId.get(parsed.statusId);
    // Prefer a URL that includes a real @handle over /i/web/status/<id>
    if (!prev || (!prev.authorHandle && parsed.authorHandle)) {
      byId.set(parsed.statusId, parsed);
    }
  };

  for (const url of sourceUrls) record(url);

  const urlRegex = /https?:\/\/(?:(?:www|mobile|m)\.)?(?:x\.com|twitter\.com)\/[A-Za-z0-9_\/]+\/status(?:es)?\/\d{8,25}/gi;
  for (const match of text.matchAll(urlRegex)) {
    record(match[0]);
  }

  return [...byId.values()];
}

export function stanceBreakdown(posts: readonly TopicPost[]): Record<PostStance, { n: number; pct: number }> {
  const total = posts.length;
  const counts = Object.fromEntries(POST_STANCES.map((s) => [s, 0])) as Record<PostStance, number>;
  for (const p of posts) {
    if (p.stance in counts) counts[p.stance] += 1;
  }
  const result = {} as Record<PostStance, { n: number; pct: number }>;
  for (const s of POST_STANCES) {
    const n = counts[s];
    result[s] = { n, pct: total > 0 ? Math.round((n / total) * 1000) / 10 : 0 };
  }
  return result;
}

/**
 * Merges newly categorized posts and any newly emerged categories into a topic
 * without creating duplicate posts (dedupes by post ID / status ID) or duplicate categories.
 */
export function mergeTopicUpdate(
  topic: TopicRecord,
  update: {
    readonly newCategories?: readonly TopicCategory[];
    readonly newPosts?: readonly TopicPost[];
    readonly replacePosts?: readonly TopicPost[];
    readonly replaceCategories?: readonly TopicCategory[];
    readonly editorialSynthesis?: EditorialSynthesis;
    readonly run?: ExplorationRun;
  },
): { topic: TopicRecord; postsAdded: number; categoriesCreated: number } {
  const now = new Date().toISOString();

  const categoryMap = new Map<string, TopicCategory>();
  const baseCategories = update.replaceCategories ?? topic.categories;
  for (const cat of baseCategories) {
    categoryMap.set(cat.id, cat);
  }

  let categoriesCreated = 0;
  for (const cat of update.newCategories ?? []) {
    const id = normalizeSlug(cat.id || cat.name);
    if (!id) continue;
    if (!categoryMap.has(id)) {
      categoryMap.set(id, { ...cat, id });
      categoriesCreated += 1;
    }
  }

  const validCategoryIds = new Set(categoryMap.keys());
  const fallbackCategoryId = [...validCategoryIds][0] ?? "uncategorized";
  if (!validCategoryIds.has(fallbackCategoryId)) {
    categoryMap.set(fallbackCategoryId, {
      id: fallbackCategoryId,
      name: "General X Discourse",
      description: "Additional posts and reactions on X.",
      createdAt: now,
      origin: "llm",
    });
    validCategoryIds.add(fallbackCategoryId);
  }

  const postMap = new Map<string, TopicPost>();
  const basePosts = update.replacePosts ?? topic.posts;
  for (const post of basePosts) {
    const safeCat = validCategoryIds.has(post.categoryId) ? post.categoryId : fallbackCategoryId;
    postMap.set(post.id, { ...post, categoryId: safeCat });
  }

  let postsAdded = 0;
  for (const post of update.newPosts ?? []) {
    const safeCat = validCategoryIds.has(post.categoryId) ? post.categoryId : fallbackCategoryId;
    const normalized: TopicPost = {
      ...post,
      authorHandle: normalizeHandle(post.authorHandle),
      categoryId: safeCat,
    };
    const existed = postMap.has(normalized.id);
    // Keep newer metadata / note if re-inserting an existing post; count only net new posts
    postMap.set(normalized.id, existed ? { ...postMap.get(normalized.id)!, ...normalized } : normalized);
    if (!existed) postsAdded += 1;
  }

  const runs = update.run ? [update.run, ...topic.runs].slice(0, 30) : [...topic.runs];

  const next: TopicRecord = {
    ...topic,
    categories: [...categoryMap.values()],
    posts: [...postMap.values()].sort((a, b) => (b.addedAt || "").localeCompare(a.addedAt || "")),
    editorialSynthesis: update.editorialSynthesis ?? topic.editorialSynthesis,
    runs,
    updatedAt: now,
  };

  return { topic: next, postsAdded, categoriesCreated };
}

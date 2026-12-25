import { mkdir, open, readdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

import seedAiConsciousness from "../../data/topics/ai-consciousness.json" with { type: "json" };
import seedJepa from "../../data/topics/jepa.json" with { type: "json" };

import { BLOB_PREFIX, blobAccess } from "./config.ts";
import { storeKind } from "./store.ts";
import {
  isValidTopicSlug,
  mergeTopicUpdate,
  normalizeSlug,
  TopicRecordSchema,
  type EditorialSynthesis,
  type ExplorationRun,
  type PostStance,
  type TopicAccent,
  type TopicCategory,
  type TopicPost,
  type TopicRecord,
} from "./topics.ts";

/** Committed seed topics bundled into the build so fresh deployments always have AI Consciousness and JEPA. */
export const SEED_TOPICS: readonly TopicRecord[] = [
  TopicRecordSchema.parse(seedAiConsciousness),
  TopicRecordSchema.parse(seedJepa),
];

export interface CreateTopicInput {
  readonly slug?: string;
  readonly title: string;
  readonly subtitle: string;
  readonly description: string;
  readonly accent?: TopicAccent;
  readonly framingPrompts?: readonly string[];
  readonly categories?: readonly Pick<TopicCategory, "name" | "description">[];
}

export interface TopicPostPatch {
  readonly id: string;
  readonly categoryId: string;
  readonly stance: PostStance;
  readonly xReactionSummary: string;
  readonly authorRole?: string;
}

export interface TopicDelta {
  readonly newCategories?: readonly TopicCategory[];
  readonly newPosts?: readonly TopicPost[];
  readonly postPatches?: readonly TopicPostPatch[];
  readonly editorialSynthesis?: EditorialSynthesis;
  readonly run: ExplorationRun;
}

export class TopicConflictError extends Error {
  constructor(message = "Topic was updated concurrently.") {
    super(message);
    this.name = "TopicConflictError";
  }
}

export interface SaveTopicOptions {
  readonly expectedRevision?: number;
}

export interface TopicStore {
  readonly kind: "blob" | "local" | "memory";
  listTopics(): Promise<TopicRecord[]>;
  getTopic(slug: string): Promise<TopicRecord | null>;
  saveTopic(topic: TopicRecord, opts?: SaveTopicOptions): Promise<TopicRecord>;
  createTopic(input: CreateTopicInput): Promise<TopicRecord>;
}

const MAX_PERSIST_ATTEMPTS = 5;

function defaultLocalDir(): string {
  return process.env.TOPIC_STORE_DIR?.trim() || path.join(process.cwd(), ".eve", "topics");
}

function sortTopics(topics: TopicRecord[]): TopicRecord[] {
  // Keep flagship seeded topics first (ai-consciousness, jepa), then newest user-created topics.
  const pinnedOrder = new Map<string, number>([
    ["ai-consciousness", 0],
    ["jepa", 1],
  ]);
  return [...topics].sort((a, b) => {
    const pa = pinnedOrder.get(a.slug);
    const pb = pinnedOrder.get(b.slug);
    if (pa != null && pb != null) return pa - pb;
    if (pa != null) return -1;
    if (pb != null) return 1;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

function withRevision(topic: TopicRecord, revision: number): TopicRecord {
  return TopicRecordSchema.parse({ ...topic, revision });
}

function buildNewTopicRecord(input: CreateTopicInput): TopicRecord {
  const slug = normalizeSlug(input.slug || input.title);
  if (!isValidTopicSlug(slug)) {
    throw new Error(`Invalid or reserved topic slug "${slug || input.title}". Use letters, numbers, and hyphens.`);
  }
  const now = new Date().toISOString();
  const categories: TopicCategory[] = (input.categories ?? [])
    .filter((c) => c.name.trim().length >= 2)
    .map((c) => ({
      id: normalizeSlug(c.name) || `cat-${Date.now()}`,
      name: c.name.trim().slice(0, 120),
      description: (c.description?.trim() || `X discourse focused on ${c.name.trim()}.`).slice(0, 600),
      createdAt: now,
      origin: "user",
    }));

  const framingPrompts = (input.framingPrompts ?? [])
    .map((p) => p.trim())
    .filter((p) => p.length >= 4)
    .slice(0, 8);

  return TopicRecordSchema.parse({
    slug,
    title: input.title.trim().slice(0, 100),
    subtitle: input.subtitle.trim().slice(0, 360),
    description: input.description.trim().slice(0, 1500),
    accent: input.accent ?? "amber",
    kind: "explorer",
    framingPrompts: framingPrompts.length
      ? framingPrompts
      : [
          `What practitioners, builders, and skeptics on X actually think about ${input.title.trim()} — concrete applications, criticisms, and hype vs. reality.`,
        ],
    categories,
    posts: [],
    runs: [],
    createdAt: now,
    updatedAt: now,
    revision: 0,
  });
}

function applyDeltaToLatest(latest: TopicRecord, delta: TopicDelta): { topic: TopicRecord; postsAdded: number; categoriesCreated: number } {
  if (delta.postPatches?.length) {
    const patchById = new Map(delta.postPatches.map((p) => [p.id, p]));
    const validCategoryIds = new Set([
      ...latest.categories.map((c) => c.id),
      ...(delta.newCategories ?? []).map((c) => c.id),
    ]);
    const patchedPosts = latest.posts.map((post) => {
      const patch = patchById.get(post.id);
      if (!patch) return post;
      return {
        ...post,
        categoryId: validCategoryIds.has(patch.categoryId) ? patch.categoryId : post.categoryId,
        stance: patch.stance,
        xReactionSummary: patch.xReactionSummary,
        authorRole: patch.authorRole ?? post.authorRole,
      };
    });
    const merged = mergeTopicUpdate(latest, {
      newCategories: delta.newCategories,
      replacePosts: patchedPosts,
      editorialSynthesis: delta.editorialSynthesis,
      run: delta.run,
    });
    return merged;
  }

  return mergeTopicUpdate(latest, {
    newCategories: delta.newCategories,
    newPosts: delta.newPosts,
    editorialSynthesis: delta.editorialSynthesis,
    run: delta.run,
  });
}

/**
 * Re-reads the latest stored topic, merges the delta against that revision, and
 * saves with optimistic concurrency. Retries a bounded number of times on conflict.
 */
export async function persistTopicDelta(
  store: TopicStore,
  slug: string,
  delta: TopicDelta,
): Promise<{ topic: TopicRecord; postsAdded: number; categoriesCreated: number }> {
  let lastError: unknown;
  for (let attempt = 0; attempt < MAX_PERSIST_ATTEMPTS; attempt += 1) {
    const latest = await store.getTopic(slug);
    if (!latest) throw new Error("Topic not found.");
    const merged = applyDeltaToLatest(latest, delta);
    try {
      const saved = await store.saveTopic(merged.topic, { expectedRevision: latest.revision });
      return { topic: saved, postsAdded: merged.postsAdded, categoriesCreated: merged.categoriesCreated };
    } catch (error) {
      lastError = error;
      if (!(error instanceof TopicConflictError)) throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new TopicConflictError();
}

const blobJsonPutOpts = (ifMatch?: string) =>
  ({
    access: blobAccess(),
    contentType: "application/json; charset=utf-8",
    addRandomSuffix: false,
    allowOverwrite: Boolean(ifMatch),
    cacheControlMaxAge: 0,
    ...(ifMatch ? { ifMatch } : {}),
  }) as const;

async function blobGetJsonWithEtag(key: string): Promise<{ data: unknown; etag: string } | null> {
  const { get } = await import("@vercel/blob");
  const result = await get(`${BLOB_PREFIX}/${key}`, { access: blobAccess(), useCache: false });
  if (!result) return null;
  if (!result.stream || !result.blob.etag) throw new Error("Missing Blob content or ETag.");
  return { data: await new Response(result.stream).json(), etag: result.blob.etag };
}

async function blobPutJson(key: string, data: unknown, ifMatch?: string): Promise<void> {
  const { put } = await import("@vercel/blob");
  await put(`${BLOB_PREFIX}/${key}`, JSON.stringify(data, null, 2), blobJsonPutOpts(ifMatch));
}

function isBlobConflict(error: unknown): boolean {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  return message.includes("precondition") || message.includes("if-match") || message.includes("etag") || message.includes("conflict") || message.includes("already exists");
}

async function withLocalLock<T>(lockPath: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 40; i += 1) {
    try {
      const handle = await open(lockPath, "wx");
      try {
        return await fn();
      } finally {
        await handle.close();
        await unlink(lockPath).catch(() => undefined);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
  }
  throw new TopicConflictError("Timed out waiting for the local topic write lock.");
}

/** Local filesystem TopicStore (backed by committed seeds + `.eve/topics/`). */
export function createLocalTopicStore(dir: string = defaultLocalDir()): TopicStore {
  const fileFor = (slug: string) => path.join(dir, `${slug}.json`);
  const lockFor = (slug: string) => path.join(dir, `${slug}.lock`);

  const readPersisted = async (slug: string): Promise<TopicRecord | null> => {
    try {
      const raw = await readFile(fileFor(slug), "utf8");
      return TopicRecordSchema.parse(JSON.parse(raw));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("[topic-store] failed reading topic", slug, (error as Error).message);
      }
      return null;
    }
  };

  return {
    kind: "local",
    async getTopic(slug) {
      const clean = normalizeSlug(slug);
      if (!clean) return null;
      const persisted = await readPersisted(clean);
      if (persisted) return persisted;
      return SEED_TOPICS.find((t) => t.slug === clean) ?? null;
    },
    async listTopics() {
      const bySlug = new Map<string, TopicRecord>();
      for (const seed of SEED_TOPICS) bySlug.set(seed.slug, seed);
      try {
        const entries = await readdir(dir);
        for (const entry of entries) {
          if (!entry.endsWith(".json") || entry === "index.json") continue;
          const slug = entry.slice(0, -5);
          const loaded = await readPersisted(slug);
          if (loaded) bySlug.set(loaded.slug, loaded);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          console.error("[topic-store] failed listing local topics", (error as Error).message);
        }
      }
      return sortTopics([...bySlug.values()]);
    },
    async saveTopic(topic, opts) {
      const validated = TopicRecordSchema.parse(topic);
      await mkdir(dir, { recursive: true });
      return withLocalLock(lockFor(validated.slug), async () => {
        const current = (await readPersisted(validated.slug)) ?? SEED_TOPICS.find((t) => t.slug === validated.slug) ?? null;
        const currentRevision = current?.revision ?? 0;
        if (opts?.expectedRevision != null && currentRevision !== opts.expectedRevision) {
          throw new TopicConflictError();
        }
        const next = withRevision(validated, currentRevision + 1);
        await writeFile(fileFor(next.slug), JSON.stringify(next, null, 2), "utf8");
        return next;
      });
    },
    async createTopic(input) {
      const record = buildNewTopicRecord(input);
      const existing = await this.getTopic(record.slug);
      if (existing) throw new Error(`Topic "${record.slug}" already exists.`);
      return this.saveTopic(record, { expectedRevision: 0 });
    },
  };
}

/** Vercel Blob TopicStore (backed by committed seeds + `${BLOB_PREFIX}/topics/...`). */
export function createBlobTopicStore({ read = blobGetJsonWithEtag, write = blobPutJson } = {}): TopicStore {
  const INDEX_KEY = "topics/index.json";
  const topicKey = (slug: string) => `topics/${slug}.json`;

  const readIndex = async (): Promise<{ slugs: string[]; etag?: string }> => {
    const index = await read(INDEX_KEY);
    if (!index) return { slugs: [], etag: undefined };
    const { slugs } = z.object({ slugs: z.array(z.string()) }).parse(index.data);
    return { slugs, etag: index.etag };
  };

  async function registerSlug(slug: string): Promise<void> {
    if (SEED_TOPICS.some((topic) => topic.slug === slug)) return;
    for (let attempt = 1; ; attempt++) {
      const { slugs, etag } = await readIndex();
      if (slugs.includes(slug)) return;
      try {
        await write(INDEX_KEY, { slugs: [...slugs, slug], updatedAt: new Date().toISOString() }, etag);
        return;
      } catch (error) {
        if (!isBlobConflict(error) || attempt >= MAX_PERSIST_ATTEMPTS) throw error;
      }
    }
  }

  return {
    kind: "blob",
    async getTopic(slug) {
      const clean = normalizeSlug(slug);
      if (!isValidTopicSlug(clean)) return null;
      const raw = (await read(topicKey(clean)))?.data;
      if (raw) {
        const parsed = TopicRecordSchema.safeParse(raw);
        if (parsed.success) return parsed.data;
      }
      return SEED_TOPICS.find((t) => t.slug === clean) ?? null;
    },
    async listTopics() {
      const slugs = new Set<string>(SEED_TOPICS.map((t) => t.slug));
      for (const s of (await readIndex()).slugs) slugs.add(s);
      const loaded = await Promise.all([...slugs].map((s) => this.getTopic(s)));
      return sortTopics(loaded.filter((t): t is TopicRecord => t !== null));
    },
    async saveTopic(topic, opts) {
      const validated = TopicRecordSchema.parse(topic);
      const existing = await read(topicKey(validated.slug));
      const currentParsed = existing ? TopicRecordSchema.safeParse(existing.data) : null;
      const current = currentParsed?.success ? currentParsed.data : SEED_TOPICS.find((t) => t.slug === validated.slug) ?? null;
      const currentRevision = existing && currentParsed?.success ? currentParsed.data.revision : (current?.revision ?? 0);
      if (opts?.expectedRevision != null && currentRevision !== opts.expectedRevision) {
        throw new TopicConflictError();
      }
      const next = withRevision(validated, currentRevision + 1);
      // Register first so an index failure cannot strand a committed topic.
      // listTopics ignores pending entries until their topic write succeeds.
      await registerSlug(next.slug);
      try {
        await write(topicKey(next.slug), next, existing?.etag);
      } catch (error) {
        if (isBlobConflict(error)) throw new TopicConflictError();
        throw error;
      }
      return next;
    },
    async createTopic(input) {
      const record = buildNewTopicRecord(input);
      const existing = await this.getTopic(record.slug);
      if (existing) throw new Error(`Topic "${record.slug}" already exists.`);
      return this.saveTopic(record, { expectedRevision: 0 });
    },
  };
}

/** In-memory TopicStore (useful for fast, isolated unit tests). */
export function createMemoryTopicStore(initial: readonly TopicRecord[] = SEED_TOPICS): TopicStore {
  const map = new Map<string, TopicRecord>();
  for (const t of initial) map.set(t.slug, structuredClone(TopicRecordSchema.parse(t)));

  return {
    kind: "memory",
    async getTopic(slug) {
      const clean = normalizeSlug(slug);
      const found = map.get(clean);
      return found ? structuredClone(found) : null;
    },
    async listTopics() {
      return sortTopics([...map.values()].map((t) => structuredClone(t)));
    },
    async saveTopic(topic, opts) {
      const validated = TopicRecordSchema.parse(topic);
      const current = map.get(validated.slug);
      const currentRevision = current?.revision ?? 0;
      if (opts?.expectedRevision != null && currentRevision !== opts.expectedRevision) {
        throw new TopicConflictError();
      }
      const next = withRevision(validated, currentRevision + 1);
      map.set(next.slug, structuredClone(next));
      return structuredClone(next);
    },
    async createTopic(input) {
      const record = buildNewTopicRecord(input);
      if (map.has(record.slug)) throw new Error(`Topic "${record.slug}" already exists.`);
      map.set(record.slug, structuredClone(record));
      return structuredClone(record);
    },
  };
}

/** Returns the active TopicStore for the current runtime (Blob on Vercel, local filesystem otherwise). */
export function getTopicStore(): TopicStore {
  return storeKind() === "blob" ? createBlobTopicStore() : createLocalTopicStore();
}

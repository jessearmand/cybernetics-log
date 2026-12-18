import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import seedAiConsciousness from "../../data/topics/ai-consciousness.json" with { type: "json" };
import seedJepa from "../../data/topics/jepa.json" with { type: "json" };

import { BLOB_PREFIX, blobAccess } from "./config.ts";
import { storeKind } from "./store.ts";
import { isValidTopicSlug, normalizeSlug, TopicRecordSchema, type TopicAccent, type TopicCategory, type TopicRecord } from "./topics.ts";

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

export interface TopicStore {
  readonly kind: "blob" | "local" | "memory";
  listTopics(): Promise<TopicRecord[]>;
  getTopic(slug: string): Promise<TopicRecord | null>;
  saveTopic(topic: TopicRecord): Promise<TopicRecord>;
  createTopic(input: CreateTopicInput): Promise<TopicRecord>;
}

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
  });
}

const blobJsonPutOpts = () =>
  ({
    access: blobAccess(),
    contentType: "application/json; charset=utf-8",
    addRandomSuffix: false,
    allowOverwrite: true,
    cacheControlMaxAge: 0,
  }) as const;

async function blobGetJson<T>(key: string): Promise<T | null> {
  try {
    const { get } = await import("@vercel/blob");
    const result = await get(`${BLOB_PREFIX}/${key}`, { access: blobAccess(), useCache: false });
    if (!result || !result.stream) return null;
    const text = await new Response(result.stream).text();
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

async function blobPutJson(key: string, data: unknown): Promise<void> {
  const { put } = await import("@vercel/blob");
  await put(`${BLOB_PREFIX}/${key}`, JSON.stringify(data, null, 2), blobJsonPutOpts());
}

/** Local filesystem TopicStore (backed by committed seeds + `.eve/topics/`). */
export function createLocalTopicStore(dir: string = defaultLocalDir()): TopicStore {
  const fileFor = (slug: string) => path.join(dir, `${slug}.json`);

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
    async saveTopic(topic) {
      const validated = TopicRecordSchema.parse(topic);
      await mkdir(dir, { recursive: true });
      await writeFile(fileFor(validated.slug), JSON.stringify(validated, null, 2), "utf8");
      return validated;
    },
    async createTopic(input) {
      const record = buildNewTopicRecord(input);
      const existing = await this.getTopic(record.slug);
      if (existing) throw new Error(`Topic "${record.slug}" already exists.`);
      return this.saveTopic(record);
    },
  };
}

/** Vercel Blob TopicStore (backed by committed seeds + `${BLOB_PREFIX}/topics/...`). */
export function createBlobTopicStore(): TopicStore {
  const INDEX_KEY = "topics/index.json";
  const topicKey = (slug: string) => `topics/${slug}.json`;

  const readIndexSlugs = async (): Promise<string[]> => {
    const idx = await blobGetJson<{ slugs?: string[] }>(INDEX_KEY);
    return Array.isArray(idx?.slugs) ? idx.slugs.filter((s): s is string => typeof s === "string") : [];
  };

  return {
    kind: "blob",
    async getTopic(slug) {
      const clean = normalizeSlug(slug);
      if (!clean) return null;
      const raw = await blobGetJson<unknown>(topicKey(clean));
      if (raw) {
        const parsed = TopicRecordSchema.safeParse(raw);
        if (parsed.success) return parsed.data;
      }
      return SEED_TOPICS.find((t) => t.slug === clean) ?? null;
    },
    async listTopics() {
      const slugs = new Set<string>(SEED_TOPICS.map((t) => t.slug));
      for (const s of await readIndexSlugs()) slugs.add(s);
      const loaded = await Promise.all([...slugs].map((s) => this.getTopic(s)));
      return sortTopics(loaded.filter((t): t is TopicRecord => t !== null));
    },
    async saveTopic(topic) {
      const validated = TopicRecordSchema.parse(topic);
      await blobPutJson(topicKey(validated.slug), validated);
      const slugs = new Set<string>([...SEED_TOPICS.map((t) => t.slug), ...(await readIndexSlugs()), validated.slug]);
      await blobPutJson(INDEX_KEY, { slugs: [...slugs], updatedAt: new Date().toISOString() });
      return validated;
    },
    async createTopic(input) {
      const record = buildNewTopicRecord(input);
      const existing = await this.getTopic(record.slug);
      if (existing) throw new Error(`Topic "${record.slug}" already exists.`);
      return this.saveTopic(record);
    },
  };
}

/** In-memory TopicStore (useful for fast, isolated unit tests). */
export function createMemoryTopicStore(initial: readonly TopicRecord[] = SEED_TOPICS): TopicStore {
  const map = new Map<string, TopicRecord>();
  for (const t of initial) map.set(t.slug, structuredClone(t));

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
    async saveTopic(topic) {
      const validated = TopicRecordSchema.parse(topic);
      map.set(validated.slug, structuredClone(validated));
      return structuredClone(validated);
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

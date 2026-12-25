import assert from "node:assert/strict";
import { test } from "node:test";

import { createBlobTopicStore, SEED_TOPICS } from "../agent/lib/topic-store.ts";

const indexKey = "topics/index.json";
const input = (title: string) => ({ title, subtitle: "Topic subtitle", description: "Topic description" });

function fakeBlobs() {
  const files = new Map<string, { data: unknown; etag: string }>();
  const writes: string[] = [];
  const conflicts: string[] = [];
  return {
    files,
    writes,
    conflicts,
    async read(key: string) {
      return files.get(key) ?? null;
    },
    async write(key: string, data: unknown, ifMatch?: string) {
      if (files.get(key)?.etag !== ifMatch) {
        conflicts.push(key);
        throw new Error(ifMatch ? "Precondition failed: ETag mismatch" : "Blob already exists");
      }
      writes.push(key);
      files.set(key, { data, etag: String(writes.length) });
    },
  };
}

test("Blob index survives sequential creates and skips rewrites on topic updates", async () => {
  const blobs = fakeBlobs();
  const store = createBlobTopicStore(blobs);
  const first = await store.createTopic(input("First"));
  await store.createTopic(input("Second"));
  const saved = await store.saveTopic(first, { expectedRevision: first.revision });
  assert.equal(saved.revision, 2);
  assert.equal(blobs.writes.filter((key) => key === indexKey).length, 2);
  assert.deepEqual(blobs.conflicts, []);
  const listed = await createBlobTopicStore(blobs).listTopics();
  assert.deepEqual(listed.map((t) => t.slug).sort(), ["ai-consciousness", "first", "jepa", "second"]);
});

test("Blob index retries concurrent initial creation and stale ETags without repeating topic writes", async () => {
  const blobs = fakeBlobs();
  const store = createBlobTopicStore(blobs);
  for (const pair of [["Alpha", "Beta"], ["Gamma", "Delta"]]) {
    await Promise.all(pair.map((title) => store.createTopic(input(title))));
  }
  assert.deepEqual(blobs.conflicts, [indexKey, indexKey]);
  assert.equal(blobs.writes.filter((key) => key !== indexKey).length, 4);
  const listed = await store.listTopics();
  assert.deepEqual(listed.map((t) => t.slug).sort(), ["ai-consciousness", "alpha", "beta", "delta", "gamma", "jepa"]);
});

test("Blob index failures leave creation retryable and pending entries stay hidden", async () => {
  const blobs = fakeBlobs();
  let failingKey = indexKey;
  const store = createBlobTopicStore({
    read: blobs.read,
    async write(key, data, ifMatch) {
      if (key === failingKey) throw new Error("Write unavailable");
      await blobs.write(key, data, ifMatch);
    },
  });
  await assert.rejects(store.createTopic(input("Pending")), /Write unavailable/);
  assert.equal(blobs.files.size, 0);
  failingKey = "topics/pending.json";
  await assert.rejects(store.createTopic(input("Pending")), /Write unavailable/);
  assert.equal((await store.listTopics()).length, SEED_TOPICS.length);
  failingKey = "";
  await store.createTopic(input("Pending"));
  assert.equal((await store.listTopics()).length, SEED_TOPICS.length + 1);
  assert.deepEqual(blobs.writes, [indexKey, "topics/pending.json"]);
});

test("index is reserved for normalized titles, explicit slugs and direct saves", async () => {
  const blobs = fakeBlobs();
  const store = createBlobTopicStore(blobs);
  await assert.rejects(store.createTopic(input("Index!")), /reserved/);
  await assert.rejects(store.createTopic({ ...input("Other"), slug: "INDEX" }), /reserved/);
  await assert.rejects(store.saveTopic({ ...SEED_TOPICS[0]!, slug: "index" }), /reserved/);
  assert.equal(await store.getTopic("index"), null);
  assert.equal(blobs.files.size, 0);
});

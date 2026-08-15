import { test } from "node:test";
import assert from "node:assert/strict";
import { InMemoryConversationStore } from "../../../dist/agent/index.js";
import type { ConversationStore } from "../../../dist/agent/index.js";
import type { Message } from "../../../dist/llm/index.js";

const USER: Message = { role: "user", content: "amene-moi aux reglages" };
const ANSWER: Message = { role: "assistant", content: "tu y es" };
const LATER: Message = { role: "user", content: "et maintenant" };

/** Annotated as the port, so the test breaks if the shipped store stops implementing it. */
function emptyStore(): ConversationStore {
  return new InMemoryConversationStore();
}

test("a store nothing has been written to holds nothing", async () => {
  const store = emptyStore();
  assert.deepEqual(await store.read(), []);
});

test("what was written is what is read back", async () => {
  const store = emptyStore();

  await store.write([USER, ANSWER]);

  assert.deepEqual(await store.read(), [USER, ANSWER]);
});

test("a write replaces the thread instead of adding to it", async () => {
  const store = emptyStore();

  await store.write([USER, ANSWER]);
  await store.write([USER, ANSWER, LATER]);

  assert.deepEqual(await store.read(), [USER, ANSWER, LATER]);
});

test("the caller's array stops being the stored one once it is written", async () => {
  const store = emptyStore();
  const written: Message[] = [USER, ANSWER];

  await store.write(written);
  written.push(LATER);

  assert.deepEqual(await store.read(), [USER, ANSWER]);
});

// Point 7 of ADR-AGENT-0020: no singleton, no static, no module-level state, so that holding
// several conversations later is purely additive.
test("two stores hold two threads", async () => {
  const one = emptyStore();
  const other = emptyStore();

  await one.write([USER]);

  assert.deepEqual(await one.read(), [USER]);
  assert.deepEqual(await other.read(), []);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { Conversation, InMemoryConversationStore } from "../../dist/agent/index.js";
import type { ConversationDeps, ConversationStore } from "../../dist/agent/index.js";
import type { Message } from "../../dist/llm/index.js";

const PROMPT = "Tu aides une personne a naviguer dans l'application.";

/** One exchange, as the loop would have left it. */
function thread(answer: string): Message[] {
  return [
    { role: "system", content: PROMPT },
    { role: "user", content: "ou suis-je" },
    { role: "assistant", content: answer },
  ];
}

test("a conversation exists with nothing wired, and starts empty", async () => {
  const conversation = new Conversation();

  assert.deepEqual(await conversation.messages(), []);
});

test("replace holds a thread, and messages gives it back", async () => {
  const conversation = new Conversation();

  await conversation.replace(thread("tu es aux reglages"));

  assert.deepEqual(await conversation.messages(), thread("tu es aux reglages"));
});

/**
 * A replacement and not an append, which is what lets the landing instruction leave a thread
 * before it is kept (ADR-AGENT-0011, ADR-AGENT-0020).
 */
test("a second replace puts its thread in place of the first, it does not stack", async () => {
  const conversation = new Conversation();

  await conversation.replace(thread("tu es aux reglages"));
  await conversation.replace([{ role: "user", content: "on recommence" }]);

  assert.deepEqual(await conversation.messages(), [{ role: "user", content: "on recommence" }]);
});

test("the store it is handed is where the thread lives", async () => {
  const store: ConversationStore = new InMemoryConversationStore();
  const deps: ConversationDeps = { store };
  const conversation = new Conversation(deps);

  await conversation.replace(thread("tu es aux reglages"));

  assert.deepEqual(await store.read(), await conversation.messages());
});

test("a conversation resumes from a thread its store already holds", async () => {
  const store: ConversationStore = new InMemoryConversationStore();
  await store.write(thread("tu es aux reglages"));

  const conversation = new Conversation({ store });

  assert.equal((await conversation.messages()).length, 3);
});

// Point 7 of ADR-AGENT-0020: nothing in the class assumes it is the only one.
test("two conversations hold two threads", async () => {
  const first = new Conversation();
  const second = new Conversation();

  await first.replace(thread("premiere"));

  assert.equal((await first.messages()).length, 3);
  assert.deepEqual(await second.messages(), []);
});

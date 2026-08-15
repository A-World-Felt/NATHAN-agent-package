import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AgenticLLM,
  Conversation,
  DEFAULT_LANDING_INSTRUCTION,
  defineAgent,
  InMemoryConversationStore,
} from "../../../../dist/agent/index.js";
import type { AgentDeps, AgentState, ConversationStore } from "../../../../dist/agent/index.js";
import { HeuristicTokenCounter, SlidingWindowStrategy } from "../../../../dist/context/index.js";
import type { ContextStrategy } from "../../../../dist/context/index.js";
import type { LLMResponse, Message } from "../../../../dist/llm/index.js";
import type { Tool } from "../../../../dist/tools/index.js";
import { FakeLLMProvider } from "../../../../dist/testing/index.js";

const PROMPT = "Tu aides une personne a naviguer dans l'application.";

function wideContext(): ContextStrategy {
  return new SlidingWindowStrategy({ maxTokens: 100_000, counter: new HeuristicTokenCounter() });
}

function textResponse(content: string): LLMResponse {
  return { content, toolCalls: [] };
}

function callResponse(id: string, page: string): LLMResponse {
  return { content: "", toolCalls: [{ id, name: "navigate", arguments: { page } }] };
}

function navigateTool(): Tool {
  return {
    name: "navigate",
    description: "Go to a page of the application",
    schema: { type: "object", properties: { page: { type: "string" } }, required: ["page"] },
    async execute(args) {
      return { content: `page = ${String(args.page)}`, isError: false };
    },
  };
}

/** One agent, its scripted provider, and the calls it received: enough for every test here. */
function agentWith(
  responses: LLMResponse[],
  extra: Partial<AgentDeps> = {},
): { agent: AgenticLLM; llm: FakeLLMProvider } {
  const llm = new FakeLLMProvider({ responses });
  const deps: AgentDeps = {
    agent: defineAgent({ name: "navigateur", prompt: PROMPT, tools: [navigateTool()] }),
    llm,
    context: wideContext(),
    ...extra,
  };
  return { agent: new AgenticLLM(deps), llm };
}

/** What the provider was sent on a given call, which is where the accumulated thread shows up. */
function messagesOfCall(llm: FakeLLMProvider, index: number): Message[] {
  return llm.calls[index].messages;
}

test("send answers the request, and says why the run stopped", async () => {
  const { agent } = agentWith([textResponse("tu es deja aux reglages")]);
  const conversation = agent.conversation();

  const result = await conversation.send("ou suis-je");

  assert.equal(result.content, "tu es deja aux reglages");
  assert.equal(result.stopReason, "completed");
  assert.equal(result.iterations, 1);
});

test("the thread holds the request and the answer once the run is over", async () => {
  const { agent } = agentWith([textResponse("tu es deja aux reglages")]);
  const conversation = agent.conversation();

  await conversation.send("ou suis-je");

  assert.deepEqual(await conversation.messages(), [
    { role: "system", content: PROMPT },
    { role: "user", content: "ou suis-je" },
    { role: "assistant", content: "tu es deja aux reglages" },
  ]);
});

test("a second request is sent with the first exchange behind it", async () => {
  const { agent, llm } = agentWith([textResponse("tu es aux reglages"), textResponse("c'est fait")]);
  const conversation = agent.conversation();

  await conversation.send("ou suis-je");
  await conversation.send("mets le theme sombre");

  assert.deepEqual(messagesOfCall(llm, 1), [
    { role: "system", content: PROMPT },
    { role: "user", content: "ou suis-je" },
    { role: "assistant", content: "tu es aux reglages" },
    { role: "user", content: "mets le theme sombre" },
  ]);
});

test("the agent's prompt is seeded once, at the head, not before every request", async () => {
  const { agent } = agentWith([textResponse("un"), textResponse("deux")]);
  const conversation = agent.conversation();

  await conversation.send("premiere");
  await conversation.send("deuxieme");

  const thread = await conversation.messages();
  const systemMessages = thread.filter((message) => message.role === "system");
  assert.equal(systemMessages.length, 1);
  assert.equal(thread[0].role, "system");
});

/**
 * Defect 1 of ADR-AGENT-0020: the directive `land()` writes is a one-off. Carried into the next
 * request it becomes a standing "do not call any more tools", and the agent goes quietly passive.
 */
test("the landing instruction leaves the thread instead of being replayed", async () => {
  const { agent, llm } = agentWith(
    [callResponse("call-1", "reglages"), textResponse("voici ce que j'ai"), textResponse("d'accord")],
    { budget: { maxIterations: 1 } },
  );
  const conversation = agent.conversation();

  const landed = await conversation.send("amene-moi aux reglages");
  await conversation.send("et maintenant");

  assert.equal(landed.stopReason, "budget");
  const thread = await conversation.messages();
  assert.equal(thread.some((message) => message.content === DEFAULT_LANDING_INSTRUCTION), false);
  const secondRequest = messagesOfCall(llm, 2);
  assert.equal(
    secondRequest.some((message) => message.content === DEFAULT_LANDING_INSTRUCTION),
    false,
  );
  // The answer the landing produced is kept: only the directive goes.
  assert.equal(thread.some((message) => message.content === "voici ce que j'ai"), true);
});

test("onIteration reports each iteration and what it added, in order", async () => {
  const seen: { iteration: number; added: readonly Message[] }[] = [];
  const { agent } = agentWith([callResponse("call-1", "reglages"), textResponse("tu y es")]);
  const conversation = agent.conversation({
    onIteration: (state: AgentState, added: readonly Message[]) =>
      seen.push({ iteration: state.iterations, added }),
  });

  await conversation.send("amene-moi aux reglages");

  assert.deepEqual(seen.map((turn) => turn.iteration), [1, 2]);
  assert.deepEqual(seen[0].added, [
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call-1", name: "navigate", arguments: { page: "reglages" } }],
    },
    { role: "tool", content: "page = reglages", toolCallId: "call-1" },
  ]);
  assert.deepEqual(seen[1].added, [{ role: "assistant", content: "tu y es" }]);
});

test("an onIteration that throws does not bring the request down", async () => {
  const { agent } = agentWith([textResponse("la reponse arrive quand meme")]);
  const conversation = agent.conversation({
    onIteration: () => {
      throw new Error("the panel is not on screen yet");
    },
  });

  const result = await conversation.send("ou suis-je");

  assert.equal(result.content, "la reponse arrive quand meme");
});

// Point 7 of ADR-AGENT-0020: nothing in the class assumes it is the only one.
test("two conversations over one agent hold two threads", async () => {
  const { agent } = agentWith([textResponse("un"), textResponse("deux")]);
  const first = agent.conversation();
  const second = agent.conversation();

  await first.send("premiere");
  await second.send("deuxieme");

  assert.deepEqual((await first.messages()).map((message) => message.content), [
    PROMPT,
    "premiere",
    "un",
  ]);
  assert.deepEqual((await second.messages()).map((message) => message.content), [
    PROMPT,
    "deuxieme",
    "deux",
  ]);
});

test("the store it is handed is the one it holds the thread in", async () => {
  const { agent } = agentWith([textResponse("tu es aux reglages")]);
  const store: ConversationStore = new InMemoryConversationStore();
  const conversation = new Conversation({ agent, store });

  await conversation.send("ou suis-je");

  assert.deepEqual(await store.read(), await conversation.messages());
  assert.equal((await store.read()).length, 3);
});

test("a conversation resumes from a thread the store already holds", async () => {
  const { agent, llm } = agentWith([textResponse("c'est fait")]);
  const store: ConversationStore = new InMemoryConversationStore();
  await store.write([
    { role: "system", content: PROMPT },
    { role: "user", content: "ou suis-je" },
    { role: "assistant", content: "tu es aux reglages" },
  ]);
  const conversation = new Conversation({ agent, store });

  await conversation.send("mets le theme sombre");

  assert.equal(messagesOfCall(llm, 0).length, 4);
  assert.equal((await conversation.messages()).length, 5);
});

/**
 * A failure is not a reason to lose what the person said: the request stays in the thread, exactly
 * as it would if the model had simply taken a moment to answer it.
 */
test("a request that fails still leaves what was said in the thread", async () => {
  const { agent } = agentWith([]);
  const conversation = agent.conversation();

  await assert.rejects(() => conversation.send("ou suis-je"));

  assert.deepEqual(await conversation.messages(), [
    { role: "system", content: PROMPT },
    { role: "user", content: "ou suis-je" },
  ]);
});

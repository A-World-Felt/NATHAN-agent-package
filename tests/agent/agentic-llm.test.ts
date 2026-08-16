import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AgenticLLM,
  Conversation,
  DEFAULT_LANDING_INSTRUCTION,
  defineAgent,
  toResult,
} from "../../dist/agent/index.js";
import type { AgentDeps } from "../../dist/agent/index.js";
import { HeuristicTokenCounter, SlidingWindowStrategy } from "../../dist/context/index.js";
import type { ContextStrategy } from "../../dist/context/index.js";
import type { LLMProvider, LLMResponse, Message } from "../../dist/llm/index.js";
import type { Tool } from "../../dist/tools/index.js";
import { FakeLLMProvider } from "../../dist/testing/index.js";

const PROMPT = "Tu aides une personne a naviguer dans l'application.";

function wideContext(): ContextStrategy {
  return new SlidingWindowStrategy({ maxTokens: 100_000, counter: new HeuristicTokenCounter() });
}

function textResponse(content: string): LLMResponse {
  return { content, toolCalls: [] };
}

function callResponse(id: string, name: string, args: Record<string, unknown>): LLMResponse {
  return { content: "", toolCalls: [{ id, name, arguments: args }] };
}

function navigateTool(): Tool & { readonly seen: Record<string, unknown>[] } {
  const seen: Record<string, unknown>[] = [];
  return {
    name: "navigate",
    description: "Go to a page of the application",
    schema: { type: "object", properties: { page: { type: "string" } }, required: ["page"] },
    seen,
    async execute(args) {
      seen.push(args);
      return { content: `page = ${String(args.page)}`, isError: false };
    },
  };
}

function depsFor(responses: LLMResponse[], tools: readonly Tool[]): AgentDeps {
  return {
    agent: defineAgent({ name: "navigateur", prompt: PROMPT, tools }),
    llm: new FakeLLMProvider({ responses }),
    context: wideContext(),
  };
}

/**
 * A provider that always asks for one more tool, and stops itself after `hardStop` calls. The
 * hard stop is what makes a loop that fails to bound itself fail the test instead of hanging it.
 * Every call names a different page, so the repetition detector is never what ends the run.
 */
function endlessCaller(hardStop: number): LLMProvider {
  let made = 0;
  return {
    id: "endless",
    supportsStreaming: () => false,
    models: () => [{ id: "endless-model", supportsTools: true }],
    async complete(): Promise<LLMResponse> {
      made += 1;
      if (made > hardStop) {
        throw new Error(`the loop made ${made} calls without ever bounding itself`);
      }
      return callResponse(`call-${made}`, "navigate", { page: `page-${made}` });
    },
  };
}

test("run returns the agent's answer and why it stopped", async () => {
  const agent = new AgenticLLM(depsFor([textResponse("tu es deja aux reglages")], []));

  const result = await agent.run("ou suis-je");

  assert.equal(result.content, "tu es deja aux reglages");
  assert.equal(result.stopReason, "completed");
  assert.equal(result.iterations, 1);
  assert.deepEqual(result.toolCalls, []);
});

test("run drives a tool round trip to its answer", async () => {
  const navigate = navigateTool();
  const agent = new AgenticLLM(
    depsFor(
      [callResponse("call-1", "navigate", { page: "reglages" }), textResponse("tu y es")],
      [navigate],
    ),
  );

  const result = await agent.run("amene-moi aux reglages");

  assert.deepEqual(navigate.seen, [{ page: "reglages" }]);
  assert.equal(result.content, "tu y es");
  assert.equal(result.stopReason, "completed");
  assert.equal(result.iterations, 2);
  assert.deepEqual(result.toolCalls, [
    { id: "call-1", name: "navigate", arguments: { page: "reglages" } },
  ]);
});

test("run lands on a written answer when the budget falls", async () => {
  const navigate = navigateTool();
  const deps: AgentDeps = {
    ...depsFor(
      [callResponse("call-1", "navigate", { page: "reglages" }), textResponse("voici ce que j'ai")],
      [navigate],
    ),
    budget: { maxIterations: 1 },
  };
  const agent = new AgenticLLM(deps);

  const result = await agent.run("amene-moi aux reglages");

  assert.equal(result.stopReason, "budget");
  assert.equal(result.content, "voici ce que j'ai");
});

test("run still ends when the iteration bound is not a finite number", async () => {
  const navigate = navigateTool();
  const deps: AgentDeps = {
    agent: defineAgent({
      name: "navigateur",
      prompt: "Tu aides une personne a naviguer dans l'application.",
      tools: [navigate],
    }),
    llm: endlessCaller(20),
    context: wideContext(),
    // A bound read from an unset environment variable. The loop's last net has to survive it.
    budget: { maxIterations: Number.NaN },
  };
  const agent = new AgenticLLM(deps);

  const result = await agent.run("amene-moi aux reglages");

  assert.equal(result.stopReason, "budget");
  // Ten iterations on the default bound, then the landing call.
  assert.equal(result.iterations, 11);
});

test("a caller can drive the loop itself, one iteration at a time", async () => {
  const navigate = navigateTool();
  const agent = new AgenticLLM(
    depsFor(
      [callResponse("call-1", "navigate", { page: "reglages" }), textResponse("tu y es")],
      [navigate],
    ),
  );

  let state = agent.initialState("amene-moi aux reglages");
  state = await agent.step(state);
  // This is the seam a consumer interposes on: the tool ran, and nothing has been sent back
  // to the model yet.
  const afterFirstIteration = { calls: state.toolCalls.length, stopReason: state.stopReason };
  state = await agent.step(state);

  assert.deepEqual(afterFirstIteration, { calls: 1, stopReason: undefined });
  assert.deepEqual(toResult(state), {
    content: "tu y es",
    toolCalls: [{ id: "call-1", name: "navigate", arguments: { page: "reglages" } }],
    stopReason: "completed",
    iterations: 2,
  });
});

test("a state read before the run is over does not claim the agent completed", () => {
  const agent = new AgenticLLM(depsFor([textResponse("jamais atteint")], []));

  const result = toResult(agent.initialState("bonjour"));

  assert.equal(result.stopReason, "error");
  assert.equal(result.content, "");
});

test("two runs on the same instance do not share a conversation", async () => {
  const agent = new AgenticLLM(
    depsFor([textResponse("premiere reponse"), textResponse("deuxieme reponse")], []),
  );

  const first = await agent.run("bonjour");
  const second = await agent.run("et maintenant");

  assert.equal(first.content, "premiere reponse");
  assert.equal(second.content, "deuxieme reponse");
  assert.equal(second.iterations, 1);
});

// --- The thread the agent holds: `send`, `use`, and what `run` deliberately leaves alone --------

/** One agent over a scripted provider, plus the provider: what it was sent is half the assertions. */
function sendingAgent(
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

function contentsOf(thread: readonly Message[]): string[] {
  return thread.map((message) => message.content);
}

test("an agent holds a thread from the moment it is constructed, with nothing wired", async () => {
  const { agent } = sendingAgent([]);

  assert.deepEqual(await agent.conversation.messages(), []);
});

test("two agents do not share a default thread", async () => {
  const first = sendingAgent([textResponse("un")]).agent;
  const second = sendingAgent([textResponse("deux")]).agent;

  await first.send("premiere");

  assert.equal((await first.conversation.messages()).length, 3);
  assert.deepEqual(await second.conversation.messages(), []);
});

test("send answers the request, and says why the run stopped", async () => {
  const { agent } = sendingAgent([textResponse("tu es deja aux reglages")]);

  const result = await agent.send("ou suis-je");

  assert.equal(result.content, "tu es deja aux reglages");
  assert.equal(result.stopReason, "completed");
  assert.equal(result.iterations, 1);
});

test("the thread holds the request and the answer once the run is over", async () => {
  const { agent } = sendingAgent([textResponse("tu es deja aux reglages")]);

  await agent.send("ou suis-je");

  assert.deepEqual(await agent.conversation.messages(), [
    { role: "system", content: PROMPT },
    { role: "user", content: "ou suis-je" },
    { role: "assistant", content: "tu es deja aux reglages" },
  ]);
});

test("a second request is sent with the first exchange behind it", async () => {
  const { agent, llm } = sendingAgent([
    textResponse("tu es aux reglages"),
    textResponse("c'est fait"),
  ]);

  await agent.send("ou suis-je");
  await agent.send("mets le theme sombre");

  assert.deepEqual(messagesOfCall(llm, 1), [
    { role: "system", content: PROMPT },
    { role: "user", content: "ou suis-je" },
    { role: "assistant", content: "tu es aux reglages" },
    { role: "user", content: "mets le theme sombre" },
  ]);
});

test("the agent's prompt is seeded once, at the head, not before every request", async () => {
  const { agent } = sendingAgent([textResponse("un"), textResponse("deux")]);

  await agent.send("premiere");
  await agent.send("deuxieme");

  const thread = await agent.conversation.messages();
  const systemMessages = thread.filter((message) => message.role === "system");
  assert.equal(systemMessages.length, 1);
  assert.equal(thread[0].role, "system");
});

/**
 * Defect 1 of ADR-AGENT-0020: the directive `land()` writes is a one-off. Carried into the next
 * request it becomes a standing "do not call any more tools", and the agent goes quietly passive.
 */
test("the landing instruction leaves the thread instead of being replayed", async () => {
  const { agent, llm } = sendingAgent(
    [
      callResponse("call-1", "navigate", { page: "reglages" }),
      textResponse("voici ce que j'ai"),
      textResponse("d'accord"),
    ],
    { budget: { maxIterations: 1 } },
  );

  const landed = await agent.send("amene-moi aux reglages");
  await agent.send("et maintenant");

  assert.equal(landed.stopReason, "budget");
  const thread = await agent.conversation.messages();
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
  const { agent } = sendingAgent(
    [callResponse("call-1", "navigate", { page: "reglages" }), textResponse("tu y es")],
    { onIteration: (state, added) => seen.push({ iteration: state.iterations, added }) },
  );

  await agent.send("amene-moi aux reglages");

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
  const { agent } = sendingAgent([textResponse("la reponse arrive quand meme")], {
    onIteration: () => {
      throw new Error("the panel is not on screen yet");
    },
  });

  const result = await agent.send("ou suis-je");

  assert.equal(result.content, "la reponse arrive quand meme");
});

test("use puts the agent on another thread, and leaves the first one as it was", async () => {
  const { agent } = sendingAgent([textResponse("un"), textResponse("deux")]);
  const first = agent.conversation;

  await agent.send("premiere");
  agent.use(new Conversation());
  await agent.send("deuxieme");

  assert.deepEqual(contentsOf(await first.messages()), [PROMPT, "premiere", "un"]);
  assert.deepEqual(contentsOf(await agent.conversation.messages()), [PROMPT, "deuxieme", "deux"]);
});

test("use brings the agent back onto an earlier thread, and the next request lands behind it", async () => {
  const { agent, llm } = sendingAgent([
    textResponse("un"),
    textResponse("deux"),
    textResponse("trois"),
  ]);
  const first = agent.conversation;

  await agent.send("premiere");
  agent.use(new Conversation());
  await agent.send("deuxieme");
  agent.use(first);
  await agent.send("et la suite");

  assert.deepEqual(contentsOf(messagesOfCall(llm, 2)), [PROMPT, "premiere", "un", "et la suite"]);
  assert.equal((await first.messages()).length, 5);
});

/**
 * `run()` is the single-turn path and stays it (ADR-AGENT-0003, ADR-AGENT-0020): it starts from a
 * fresh `[system, user]` and leaves the thread exactly where `send` left it.
 */
test("run neither reads the thread nor writes to it", async () => {
  const { agent, llm } = sendingAgent([textResponse("un"), textResponse("deux")]);

  await agent.send("premiere");
  const afterSend = await agent.conversation.messages();
  const result = await agent.run("une question sans suite");

  assert.equal(result.content, "deux");
  assert.deepEqual(messagesOfCall(llm, 1), [
    { role: "system", content: PROMPT },
    { role: "user", content: "une question sans suite" },
  ]);
  assert.deepEqual(await agent.conversation.messages(), afterSend);
});

/**
 * A failure is not a reason to lose what the person said: the request stays in the thread, exactly
 * as it would if the model had simply taken a moment to answer it.
 */
test("a request that fails still leaves what was said in the thread", async () => {
  const { agent } = sendingAgent([]);

  await assert.rejects(() => agent.send("ou suis-je"));

  assert.deepEqual(await agent.conversation.messages(), [
    { role: "system", content: PROMPT },
    { role: "user", content: "ou suis-je" },
  ]);
});

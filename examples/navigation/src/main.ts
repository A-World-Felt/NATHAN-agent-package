/**
 * A demo of `@a-world-felt/nathan-agent-core`, consumed exactly as a real project consumes it:
 * through the package's public entry point, never through a relative path into its `dist/`.
 *
 * It gives an agent four tools over a simulated desktop, asks it to "focus the settings window",
 * and prints each iteration: the call the model chose, the result it read back, and the answer it
 * concluded with. The simulator's final state is what proves the tools really shared one state.
 */
import {
  AgenticLLM,
  defineAgent,
  HeuristicTokenCounter,
  LLMError,
  OllamaLLMProvider,
  SlidingWindowStrategy,
  type AgentState,
  type Message,
} from "@a-world-felt/nathan-agent-core";
// Node runs this file directly and strips the types, so there is no build step and no emitted
// file: a relative import names what exists on disk, `.ts`. Inside the package, which is
// compiled, the same import carries `.js`.
import { createSimulatedDesktop, type DesktopState } from "./simulated-desktop.ts";

/** What the demo asks for, deliberately generic (see `simulated-desktop.ts`). */
const REQUEST = "focus the settings window";

const DEFAULT_OLLAMA_HOST = "http://localhost:11434";
const DEFAULT_MODEL = "qwen2.5:0.5b";

/** The agent's system prompt: no product of this package's own, so nothing here is domain-specific. */
const PROMPT = [
  "You control a simulated desktop application on someone's behalf.",
  "Use the tools to check which window is focused, and to focus the one they ask for.",
  "When you call a tool, give each argument its actual value, for example a window name is a",
  "plain word like \"settings\", never the argument's own description or type.",
  "Once you're done, reply in one sentence naming the window that is now focused.",
].join(" ");

/** The library reads `process.env`; loading a `.env` would be the application's job, not its own. */
const ollamaHost = process.env.OLLAMA_HOST ?? DEFAULT_OLLAMA_HOST;
const model = process.env.OLLAMA_MODEL ?? DEFAULT_MODEL;

const isReachable = await isOllamaReachable(ollamaHost);
if (!isReachable) {
  reportUnreachableOllama(ollamaHost);
  process.exitCode = 1;
} else {
  await runDemo();
}

async function runDemo(): Promise<void> {
  const desktop = createSimulatedDesktop();

  // An agent is a prompt plus tools, declared in TypeScript and imported statically: the compiler
  // checks the wiring, and nothing is looked up by name (ADR-AGENT-0005).
  const assistant = defineAgent({
    name: "assistant",
    prompt: PROMPT,
    tools: desktop.tools,
  });

  const agent = new AgenticLLM({
    agent: assistant,
    // A provider is a vendor and its models are declared, never discovered (ADR-AGENT-0017).
    llm: new OllamaLLMProvider({
      baseURL: ollamaHost,
      models: [{ id: model, supportsTools: true }],
    }),
    context: new SlidingWindowStrategy({ maxTokens: 4000, counter: new HeuristicTokenCounter() }),
    // A small bound so the demo lands quickly if the model wanders. Reaching it is a landing, not
    // a cutoff: the agent is asked to conclude and always answers (ADR-AGENT-0011).
    budget: { maxIterations: 5 },
    landingInstruction:
      "You've reached the limit for this request. Do not call any more tools: answer now with " +
      "what you already know, and say what's still missing.",
  });

  console.log(`model   : ${model} (on ${ollamaHost})`);
  console.log(`window  : ${desktop.state.focused}`);
  console.log(`request : "${REQUEST}"`);

  const finalState = await driveTheLoop(agent, REQUEST);
  // Nothing to show when a prerequisite stopped the run: it has already been reported.
  if (finalState === undefined) return;
  reportOutcome(finalState, desktop.state);
}

/**
 * Run the loop one iteration at a time, which is what makes the trace readable: `run()` is the
 * one-liner when nobody is watching, and it is a `while` around this same `step()`
 * (ADR-AGENT-0003).
 *
 * A provider failure propagates as an `LLMError` rather than becoming a result, so the one
 * prerequisite that cannot be checked up front, a model that is declared but not installed, is
 * caught here and reported as `undefined`. Anything else is a genuine bug and is left to surface.
 */
async function driveTheLoop(agent: AgenticLLM, request: string): Promise<AgentState | undefined> {
  let state = agent.initialState(request);
  try {
    while (state.stopReason === undefined) {
      const alreadySeen = state.history.length;
      state = await agent.step(state);
      reportIteration(state, alreadySeen);
    }
  } catch (error) {
    if (error instanceof LLMError && error.code === "MODEL_NOT_FOUND") {
      // The package already builds this message, `ollama pull` command included.
      console.error(`\nModel unavailable.\n${error.message}`);
      process.exitCode = 1;
      return undefined;
    }
    throw error;
  }
  return state;
}

/** What one iteration added to the conversation: the model's move, then what it read back. */
function reportIteration(state: AgentState, alreadySeen: number): void {
  console.log(`\n--- iteration ${state.iterations} ---`);
  const added = state.history.slice(alreadySeen);
  for (const message of added) {
    console.log(describe(message));
  }
}

function describe(message: Message): string {
  if (message.role === "tool") {
    return indent(message.content);
  }
  if (message.role !== "assistant") {
    return `instruction: ${message.content}`;
  }
  const calls = message.toolCalls;
  if (calls === undefined || calls.length === 0) {
    return `answer: ${message.content}`;
  }
  const described = calls.map((call) => `${call.name}(${JSON.stringify(call.arguments)})`);
  return `call: ${described.join(", ")}`;
}

function indent(content: string): string {
  return content
    .split("\n")
    .map((line) => `    ${line}`)
    .join("\n");
}

/**
 * The run as a whole, and the simulator's state next to it. The two together are the point of the
 * demo: the agent's answer is only worth something if the application really moved.
 */
function reportOutcome(state: AgentState, desktop: DesktopState): void {
  const toolsUsed = describeToolsUsed(state);
  console.log("\n=== result ===");
  console.log(`answer         : ${state.lastContent}`);
  console.log(`tools called   : ${toolsUsed}`);
  console.log(`stopReason     : ${state.stopReason}`);
  console.log(`iterations     : ${state.iterations}`);
  console.log("--- simulator state ---");
  console.log(`focused window : ${desktop.focused}`);
  console.log(`window history : ${desktop.history.join(" -> ")}`);
}

/** Every call of the run, in order, so a repetition is visible rather than deduplicated away. */
function describeToolsUsed(state: AgentState): string {
  if (state.toolCalls.length === 0) return "none";
  return state.toolCalls.map((call) => call.name).join(", ");
}

/**
 * Whether an Ollama server answers at all. A demo that dies on a stack trace because nothing is
 * listening teaches the reader nothing, so the prerequisite is checked before the run and reported
 * as the command to type.
 */
async function isOllamaReachable(host: string): Promise<boolean> {
  try {
    const response = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

function reportUnreachableOllama(host: string): void {
  console.error(`No Ollama server is responding on ${host}.`);
  console.error("");
  console.error("  1. Install Ollama : https://ollama.com");
  console.error("  2. Start the server: ollama serve");
  console.error(`  3. Install the model: ollama pull ${model}`);
  console.error("");
  console.error("OLLAMA_HOST and OLLAMA_MODEL let you target a different server or model.");
}

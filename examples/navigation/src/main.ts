/**
 * A demo of `@a-world-felt/nathan-agent-core`, consumed exactly as a real project consumes it:
 * through the package's public entry point, never through a relative path into its `dist/`.
 *
 * It gives an agent three tools over a simulated application, asks it "amène-moi aux réglages",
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
import { createSimulatedApp, type AppState } from "./simulated-app.ts";

/** What the demo asks for, the scenario the design documents use throughout. */
const REQUEST = "amène-moi aux réglages";

const DEFAULT_OLLAMA_HOST = "http://localhost:11434";
const DEFAULT_MODEL = "qwen2.5:0.5b";

/**
 * The agent's system prompt, in French: it is read by the model on behalf of a French-speaking
 * user, so the product's language wins over the repository's.
 */
const PROMPT = [
  "Tu es l'assistant de navigation de NATHAN, un environnement de programmation accessible.",
  "La personne qui te parle ne voit pas l'écran : elle dicte ce qu'elle veut, et c'est toi qui agis.",
  "Sers-toi des outils pour savoir où elle se trouve et pour l'amener sur la bonne page.",
  "Quand c'est fait, réponds en une phrase, en français, en disant où elle se trouve maintenant.",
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
  const app = createSimulatedApp();

  // An agent is a prompt plus tools, declared in TypeScript and imported statically: the compiler
  // checks the wiring, and nothing is looked up by name (ADR-AGENT-0005).
  const navigateur = defineAgent({
    name: "navigateur",
    prompt: PROMPT,
    tools: app.tools,
  });

  const agent = new AgenticLLM({
    agent: navigateur,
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
      "Tu as atteint la limite de cette demande. N'appelle plus aucun outil : réponds maintenant, " +
      "en français, avec ce que tu sais déjà, et dis ce qui manque encore.",
  });

  console.log(`modèle    : ${model} (sur ${ollamaHost})`);
  console.log(`page      : ${app.state.current}`);
  console.log(`demande   : « ${REQUEST} »`);

  const finalState = await driveTheLoop(agent, REQUEST);
  // Nothing to show when a prerequisite stopped the run: it has already been reported.
  if (finalState === undefined) return;
  reportOutcome(finalState, app.state);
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
      console.error(`\nModèle indisponible.\n${error.message}`);
      process.exitCode = 1;
      return undefined;
    }
    throw error;
  }
  return state;
}

/** What one iteration added to the conversation: the model's move, then what it read back. */
function reportIteration(state: AgentState, alreadySeen: number): void {
  console.log(`\n--- itération ${state.iterations} ---`);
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
    return `consigne : ${message.content}`;
  }
  const calls = message.toolCalls;
  if (calls === undefined || calls.length === 0) {
    return `réponse : ${message.content}`;
  }
  const described = calls.map((call) => `${call.name}(${JSON.stringify(call.arguments)})`);
  return `appel : ${described.join(", ")}`;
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
function reportOutcome(state: AgentState, app: AppState): void {
  const toolsUsed = describeToolsUsed(state);
  console.log("\n=== résultat ===");
  console.log(`réponse        : ${state.lastContent}`);
  console.log(`outils appelés : ${toolsUsed}`);
  console.log(`stopReason     : ${state.stopReason}`);
  console.log(`itérations     : ${state.iterations}`);
  console.log("--- état du simulateur ---");
  console.log(`page courante  : ${app.current}`);
  console.log(`pages visitées : ${app.visited.join(" -> ")}`);
}

/** Every call of the run, in order, so a repetition is visible rather than deduplicated away. */
function describeToolsUsed(state: AgentState): string {
  if (state.toolCalls.length === 0) return "aucun";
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
  console.error(`Aucun serveur Ollama ne répond sur ${host}.`);
  console.error("");
  console.error("  1. Installer Ollama    : https://ollama.com");
  console.error("  2. Démarrer le serveur : ollama serve");
  console.error(`  3. Installer le modèle : ollama pull ${model}`);
  console.error("");
  console.error("OLLAMA_HOST et OLLAMA_MODEL permettent de viser un autre serveur ou un autre modèle.");
}

/**
 * A demo of `@a-world-felt/nathan-agent-core`, consumed exactly as a real project consumes it:
 * through the package's public entry point, never through a relative path into its `dist/`.
 *
 * Same agent and simulated application as `examples/navigation`, driven from a chat thread instead
 * of a CLI trace (`ADR-AGENT-0018`). The package ships no UI component, so everything on screen is
 * this demo's own, wired to the DOM by hand the way any consumer would.
 *
 * **This file is the wiring, and nothing else.** The demo is split in two so the boundary is
 * visible from the file tree alone:
 *
 * - `agent/` is the package side: the only code that imports values from
 *   `@a-world-felt/nathan-agent-core` and instantiates them. One file, and it never touches the DOM.
 * - `app/` is this demo: a simulated application, its tools, and the components on screen. Its
 *   files import types from the package and never a value, so they have no runtime dependency on
 *   it at all.
 *
 * Below, in order: the application builds itself, the handler that renders an iteration is
 * declared, the package is handed all of it, and one request function sits under it. That block is
 * the whole conversation between the two sides.
 *
 * The thread that survives between requests belongs to the package (`ADR-AGENT-0020`): the agent
 * holds it, `agent.send()` puts a request on it, and this page only renders what comes back, where
 * it used to hold the accumulated history itself.
 *
 * Everything is constructed before the first `await`, and every component keeps its own state in
 * its own closure, so nothing here can be read before it is initialized.
 */
import {
  BUDGET,
  createAgent,
  LANDING_INSTRUCTION,
  PROMPT,
  type IterationHandler,
} from "./agent/index.ts";
import { createComposer } from "./app/components/composer.ts";
import { createDesktopPanel } from "./app/components/desktop-panel.ts";
import { showModelInfo, showUnreachableNotice } from "./app/components/status.ts";
import { createThread } from "./app/components/thread.ts";
import { createToolList } from "./app/components/tool-list.ts";
import { createTracesPanel } from "./app/components/traces/index.ts";
import { FIRST_REQUEST, INTRO_REQUEST, model, ollamaHost } from "./app/config.ts";
import { isOllamaReachable } from "./app/ollama-health.ts";
import { createSimulatedDesktop } from "./app/simulated-desktop.ts";

// --- The application: a simulated desktop, and the components that show what happens to it ------

const desktop = createSimulatedDesktop();

showModelInfo(model, ollamaHost);
const desktopPanel = createDesktopPanel(desktop);
const toolList = createToolList(desktop.tools);
const thread = createThread();
const traces = createTracesPanel();

// --- Between the two: what the loop reports, and which component receives it --------------------

/** The last iteration's token count, which the summary below reports once the request is over. */
let tokensUsed = 0;

// The package's whole reporting surface for a request in flight: one call per iteration, with the
// loop's state and the messages that iteration added. The pulse is taken down before those
// messages are rendered and put back after, so it stays at the foot of the thread.
const renderIteration: IterationHandler = (state, added) => {
  thread.stopThinking();
  // Three components read the same message and each takes what concerns it: the thread renders
  // it, the tool list flashes the tools it calls, the Tools tab records the call and its result.
  for (const message of added) {
    thread.render(message);
    toolList.flashCallsIn(message);
    traces.recordMessage(message);
  }
  // The full delta, not the curated bubbles: raw `Message[]` as the loop produced them, plus the
  // bookkeeping the chat view never shows. An empty `toolCalls` in the summary below is what
  // "completed with no tool call" looks like on the wire.
  traces.log("step", {
    iteration: state.iterations,
    added,
    tokensUsed: state.tokensUsed,
    repetition: state.repetition,
  });
  tokensUsed = state.tokensUsed;
  thread.startThinking();
};

// --- The package: one call, and the agent is wired ----------------------------------------------
// What it takes is what the application chose: its host, its model, its tools, and where the two
// reporting hooks (the context strategy's, the agent's) should report to. The thread that survives
// between requests comes with it: nothing to construct here, nothing to carry around.

const agent = createAgent({
  ollamaHost,
  model,
  tools: desktop.tools,
  onContextBuild: (report) => traces.recordContext(report),
  onIteration: renderIteration,
});

/**
 * One request, from the page's point of view: show it, hand it to the package, then say what came
 * out of it. `visible` is false for the automatic introduction, the only request nobody typed.
 *
 * `AgenticLLM.send` rejects when the provider fails, and catching it here is what keeps the
 * composer usable: a stopped Ollama server mid-conversation reaches this exact path. The request
 * itself stays in the thread the agent holds, so the next one still has it behind it.
 */
async function send(request: string, visible = true): Promise<void> {
  if (visible) thread.appendRequest(request);
  traces.log("request", { request, visible });
  thread.startThinking();
  try {
    const result = await agent.send(request);
    // The tools moved the simulator during the run; this is where the panel catches up with it.
    desktopPanel.render();
    traces.log("summary", {
      stopReason: result.stopReason,
      iterations: result.iterations,
      tokensUsed,
      toolCalls: result.toolCalls,
    });
  } catch (error) {
    const message = describeError(error);
    thread.appendError(message);
    traces.log("error", { message });
  } finally {
    // Always taken down, on success or failure: an orphaned pulse would say the agent is still
    // thinking about a request that has already failed.
    thread.stopThinking();
  }
}

function describeError(error: unknown): string {
  // The package already builds a MODEL_NOT_FOUND message with the `ollama pull` command to run;
  // any other failure (the server stopped, a network blip) still needs to reach the reader.
  if (error instanceof Error) return error.message;
  return String(error);
}

const composer = createComposer({
  initialRequest: FIRST_REQUEST,
  onSubmit: (request) => send(request),
});

traces.log("config", {
  model,
  host: ollamaHost,
  prompt: PROMPT,
  budget: BUDGET,
  landingInstruction: LANDING_INSTRUCTION,
});

// --- Start: check the prerequisite, then let the agent speak first -------------------------------

const reachable = await isOllamaReachable(ollamaHost);
if (!reachable) {
  // The composer already starts disabled, so there is nothing to lock down: the notice is the page.
  showUnreachableNotice(ollamaHost, model);
} else {
  await send(INTRO_REQUEST, false);
  composer.setEnabled(true);
  composer.focus();
}

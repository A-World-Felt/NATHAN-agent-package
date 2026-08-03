/**
 * A demo of `@a-world-felt/nathan-agent-core`, consumed exactly as a real project consumes it:
 * through the package's public entry point, never through a relative path into its `dist/`.
 *
 * Same agent and simulated application as `examples/navigation`, driven from a chat thread instead
 * of a CLI trace (`ADR-AGENT-0018`): the package ships no UI component, so this file wires
 * `AgenticLLM` to the DOM by hand, the way any consumer would.
 *
 * The conversation persists across requests, unlike `AgenticLLM.run()` (which always starts a
 * fresh `[system, user]` history): `sendRequest()` drives `agent.step()` directly over a hand-built
 * `AgentState` instead, appending each new request to the accumulated history the one before it
 * left behind (`step` is documented as "testable in isolation... a caller that needs to interpose
 * between two iterations drives this", which is exactly this composition). That is also what gives
 * the sliding window strategy something real to manage: a conversation that actually grows past
 * its token budget, rather than a fresh two-message history on every request.
 *
 * The Traces panel is split by what it traces, not just where it happened: **Agent** (one entry
 * per `step()`, the loop's own view), **Context** (one entry per `SlidingWindowStrategy.build()`,
 * via its `onBuild` hook, plus a live view of what is in the window right now), and **Tools** (one
 * entry per call, paired with its result by arrival order, since Ollama does not always send an id
 * to pair by). The state column's tool list flashes on a call too, but only says "this ran, just
 * now"; this tab is the durable record of what was asked and what came back, which the flash
 * cannot hold once it fades.
 */
import {
  AgenticLLM,
  defineAgent,
  HeuristicTokenCounter,
  OllamaLLMProvider,
  SlidingWindowStrategy,
  type AgentState,
  type Message,
  type SlidingWindowReport,
  type StopReason,
  type Tool,
  type ToolCall,
} from "@a-world-felt/nathan-agent-core";
import { createSimulatedDesktop } from "./simulated-desktop.ts";

const DEFAULT_OLLAMA_HOST = "http://localhost:11434";
const DEFAULT_MODEL = "qwen2.5:0.5b";
const FIRST_REQUEST = "focus the settings window";
// Sent automatically on load, before the person types anything, so the thread never opens empty.
// The request itself is never shown (`sendRequest`'s `visible` flag): what appears is only the
// agent's own introduction, exactly as if it had spoken first.
const INTRO_REQUEST = "Introduce yourself in a sentence or two: who you are and what you can help with here.";

const DEBUG_TABS = ["agent", "context", "tools"] as const;
type DebugTab = (typeof DEBUG_TABS)[number];

const NO_CONTEXT_YET = "No context yet. Send a request to see what the agent keeps in its window.";
const NO_TOOL_CALLS_YET = "No tool calls yet. Send a request that needs one to see it here.";

/** Same prompt as `examples/navigation`. Deliberately generic: no product of this package's own. */
const PROMPT = [
  "You control a simulated desktop application on someone's behalf.",
  "Use the tools to check which window is focused, and to focus the one they ask for.",
  "When you call a tool, give each argument its actual value, for example a window name is a",
  "plain word like \"settings\", never the argument's own description or type.",
  "Once you're done, reply in one sentence naming the window that is now focused.",
].join(" ");

// --- State the automatic introduction can already touch -----------------------------------------
// `sendRequest(INTRO_REQUEST, false)` runs from a top-level `await` further down, before the rest
// of this module's top level has had a chance to execute. Anything that call chain reads or writes
// must be declared above that `await`, or it is read while still in its temporal dead zone:
// `ReferenceError: Cannot access '<name>' before initialization`. Two branches read state declared
// here, and they fail differently: `agent.step()` -> `onBuild` -> `renderContextWindow` runs inside
// a callback the package wraps in its own try/catch (`sliding-window-strategy.ts`), so a TDZ read
// there is silent, whatever it was supposed to render just never appears; `renderStep` ->
// `renderMessage` -> `logToolCall`/... runs directly inside `sendRequest`'s own `try`, so a TDZ
// read there surfaces loudly, as a visible error bubble in the thread. Found and fixed here three
// times already (`DEBUG_TABS` above, then `messageIds`/`nextMessageId`, then `pendingToolEntries`):
// a new module-level `let`/`const` that the introduction's call chain can reach belongs in this
// block, not wherever it is topically closest to the function that uses it.

// The conversation accumulates across requests instead of starting fresh each time, which is what
// gives the sliding window strategy something real to manage: a conversation that actually grows
// past its token budget.
let conversation: Message[] = [{ role: "system", content: PROMPT }];

// A message has no id of its own (`Message` carries none): one is assigned the first time this
// page sees the object, and kept for as long as the object exists, so the same message reads as
// the same row whether it is currently kept or was dropped three calls ago.
const messageIds = new WeakMap<Message, number>();
let nextMessageId = 1;

function idFor(message: Message): number {
  let id = messageIds.get(message);
  if (id === undefined) {
    id = nextMessageId;
    nextMessageId += 1;
    messageIds.set(message, id);
  }
  return id;
}

// Pairs a tool call with its result by arrival order: see `logToolCall`/`logToolResult` further
// down for why order is used instead of `call.id`.
const pendingToolEntries: HTMLLIElement[] = [];

// Vite only exposes env vars prefixed `VITE_` to browser code; `process.env` does not exist here.
const ollamaHost = import.meta.env.VITE_OLLAMA_HOST ?? DEFAULT_OLLAMA_HOST;
const model = import.meta.env.VITE_OLLAMA_MODEL ?? DEFAULT_MODEL;

const els = {
  modelInfo: byId("modelInfo"),
  windowList: byId("windowList"),
  history: byId("history"),
  toolList: byId("toolList"),
  toggleDebug: byId("toggleDebug") as HTMLButtonElement,
  debugCol: byId("debugCol"),
  panelAgent: byId("panelAgent"),
  contextWindowList: byId("contextWindowList"),
  contextLog: byId("contextLog"),
  panelTools: byId("panelTools"),
  unreachable: byId("unreachable"),
  unreachableHost: byId("unreachableHost"),
  pullCommand: byId("pullCommand"),
  thread: byId("thread"),
  chatForm: byId("chatForm") as HTMLFormElement,
  request: byId("request") as HTMLInputElement,
  send: byId("send") as HTMLButtonElement,
};

function byId(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`Missing element: #${id}`);
  return el;
}

/** Marks a list as empty on purpose, so it never reads as broken before the first run. */
function showEmptyState(list: HTMLElement, message: string): void {
  list.innerHTML = "";
  const item = document.createElement("li");
  item.className = "empty-state";
  item.textContent = message;
  list.appendChild(item);
}

function clearEmptyState(list: HTMLElement): void {
  list.querySelector(".empty-state")?.remove();
}

els.modelInfo.textContent = `${model} · ${ollamaHost}`;
els.unreachableHost.textContent = ollamaHost;
els.pullCommand.textContent = `ollama pull ${model}`;
els.request.value = FIRST_REQUEST;

const desktop = createSimulatedDesktop();
renderState();
renderToolList();
showEmptyState(els.contextWindowList, NO_CONTEXT_YET);
showEmptyState(els.contextLog, NO_CONTEXT_YET);
showEmptyState(els.panelTools, NO_TOOL_CALLS_YET);

// An agent is a prompt plus tools, declared in TypeScript and imported statically (ADR-AGENT-0005).
const assistant = defineAgent({ name: "assistant", prompt: PROMPT, tools: desktop.tools });

// A small bound so a wandering model lands quickly. Reaching it is a landing, not a cutoff: the
// agent is asked to conclude and always answers (ADR-AGENT-0011).
const budget = { maxIterations: 5 };
const landingInstruction =
  "You've reached the limit for this request. Do not call any more tools: answer now with what " +
  "you already know, and say what's still missing.";

const agent = new AgenticLLM({
  agent: assistant,
  // A provider is a vendor and its models are declared, never discovered (ADR-AGENT-0017).
  llm: new OllamaLLMProvider({ baseURL: ollamaHost, models: [{ id: model, supportsTools: true }] }),
  // `onBuild` is the context strategy's own reporting hook, not part of `ContextStrategy`
  // (`SlidingWindowConfig`, package `src/context/strategies/sliding-window/`): what it kept,
  // what it dropped, and against what budget, on every call, not just the messages it returns.
  context: new SlidingWindowStrategy({
    maxTokens: 4000,
    counter: new HeuristicTokenCounter(),
    onBuild: (report) => logContext(report),
  }),
  budget,
  landingInstruction,
});

logDebug("config", { model, host: ollamaHost, prompt: PROMPT, budget, landingInstruction });

setUpTabs();

els.toggleDebug.addEventListener("click", () => {
  const isHidden = els.debugCol.hasAttribute("hidden");
  if (isHidden) {
    els.debugCol.removeAttribute("hidden");
    els.toggleDebug.textContent = "Hide traces";
  } else {
    els.debugCol.setAttribute("hidden", "");
    els.toggleDebug.textContent = "Show traces";
  }
});

els.chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const request = els.request.value.trim();
  if (request === "") return;
  els.request.value = "";
  setComposerEnabled(false);
  await sendRequest(request);
  setComposerEnabled(true);
  els.request.focus();
});

// `#request`/`#send` already start `disabled` in the markup (index.html), so nothing can reach the
// composer before this module even runs; this call is a no-op that just states the same thing in
// code. The listener above is already wired by this point too, so once the module does start
// running, a keystroke landing anywhere before the reachability check resolves is swallowed by the
// disabled input rather than falling through to a native GET submit.
setComposerEnabled(false);
const reachable = await checkOllamaOnLoad();
if (reachable) {
  await sendRequest(INTRO_REQUEST, false);
  setComposerEnabled(true);
  els.request.focus();
}

/**
 * `visible` controls only the request bubble: false for the automatic introduction, so the
 * thread opens on the agent's own reply, not on a request the person never typed. The reply
 * itself, any tool calls, and every trace still render exactly as they do for a typed request.
 */
async function sendRequest(request: string, visible = true): Promise<void> {
  if (visible) appendMessage("user", request);
  logDebug("request", { request, visible });
  // Built by hand rather than `agent.initialState(request)`, which always starts a fresh
  // `[system, user]` history: this appends to `conversation` instead, so the sliding window keeps
  // managing the same growing conversation across requests rather than a new two-message one each
  // time (`step` is documented as exactly this kind of composition point).
  let state: AgentState = {
    history: [...conversation, { role: "user", content: request }],
    iterations: 0,
    startedAt: Date.now(),
    tokensUsed: 0,
    lastContent: "",
    toolCalls: [],
  };
  try {
    while (state.stopReason === undefined) {
      const alreadySeen = state.history.length;
      const thinking = appendThinking();
      try {
        state = await agent.step(state);
      } finally {
        // Always cleared, on success or failure: an orphaned pulse left on screen would say the
        // agent is still thinking about a request that has already failed.
        thinking.remove();
      }
      renderStep(state, alreadySeen);
      // The full delta, not the curated bubbles: raw `Message[]` as the loop produced them, plus
      // the bookkeeping the chat view never shows (token count, repetition detector). An empty
      // `toolCalls` array here is what "completed with no tool call" looks like on the wire.
      logDebug("step", {
        iteration: state.iterations,
        added: state.history.slice(alreadySeen),
        tokensUsed: state.tokensUsed,
        repetition: state.repetition,
      });
    }
    renderState();
    logDebug("summary", {
      stopReason: state.stopReason,
      iterations: state.iterations,
      tokensUsed: state.tokensUsed,
      toolCalls: state.toolCalls,
    });
  } catch (error) {
    // Never rethrown: an uncaught rejection here would leave the composer disabled forever
    // (`setComposerEnabled(true)` in the submit handler never runs), which is the one failure
    // mode this page exists to avoid (see `checkOllamaOnLoad` below). A stopped Ollama server
    // mid-conversation reaches this exact path.
    const message = describeError(error);
    appendMessage("error", message);
    logDebug("error", { message });
  } finally {
    // Carried forward even after a failure: the request the person asked stays part of the
    // conversation, exactly as it would if the model had simply taken a moment to answer it. That
    // can leave two `user` messages in a row if the next request follows a failed one; neither
    // Ollama nor `SlidingWindowStrategy` treats that as anything but two ordinary units, so
    // nothing breaks. The landing instruction is dropped rather than carried forward: see
    // `dropLandingInstruction` below for why.
    conversation = dropLandingInstruction(state.history, state.stopReason);
  }
}

/**
 * `land()` in `step.ts` appends the landing instruction ("You've reached the limit...") as the
 * second-to-last message, right before the final answer, only when `stopReason` is `"budget"` or
 * `"stuck"`. It was a one-off directive for the request that got stuck, not part of the
 * conversation: dropped here so it is not replayed as a stale command to every request that
 * follows.
 */
function dropLandingInstruction(history: Message[], stopReason: StopReason | undefined): Message[] {
  if (stopReason !== "budget" && stopReason !== "stuck") return history;
  return history.filter((_, index) => index !== history.length - 2);
}

function describeError(error: unknown): string {
  // The package already builds a MODEL_NOT_FOUND message with the `ollama pull` command to run;
  // any other failure (the server stopped, a network blip) still needs to reach the reader.
  if (error instanceof Error) return error.message;
  return String(error);
}

/** What one iteration added to the conversation: the model's move, then what it read back. */
function renderStep(state: AgentState, alreadySeen: number): void {
  const added = state.history.slice(alreadySeen);
  for (const message of added) {
    renderMessage(message);
  }
}

function renderMessage(message: Message): void {
  if (message.role === "tool") {
    appendCall("result", message.content);
    logToolResult(message.content);
    return;
  }
  if (message.role !== "assistant") {
    // The only non-assistant, non-tool message mid-run is the landing instruction (ADR-AGENT-0011).
    appendMessage("system", message.content);
    return;
  }
  const calls = message.toolCalls;
  if (calls === undefined || calls.length === 0) {
    appendMessage("assistant", message.content);
    return;
  }
  for (const call of calls) {
    appendCall("tool", `${call.name}(${JSON.stringify(call.arguments)})`);
    flashTool(call.name);
    logToolCall(call);
  }
}

function appendMessage(kind: "user" | "assistant" | "system" | "error", text: string): void {
  const item = document.createElement("li");
  item.className = `msg msg--${kind}`;
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = text;
  item.appendChild(bubble);
  els.thread.appendChild(item);
  item.scrollIntoView({ block: "end" });
}

function appendCall(label: string, text: string): void {
  const item = document.createElement("li");
  item.className = "call";
  const eyebrow = document.createElement("span");
  eyebrow.className = "call-label";
  eyebrow.textContent = label;
  const body = document.createElement("code");
  body.textContent = text;
  item.append(eyebrow, body);
  els.thread.appendChild(item);
  item.scrollIntoView({ block: "end" });
}

/** A processing indicator: one round-trip to the model, made visible while it is in flight. */
function appendThinking(): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "thinking";
  item.setAttribute("role", "status");
  item.setAttribute("aria-label", "Waiting for the model");
  for (let i = 0; i < 4; i++) {
    item.appendChild(document.createElement("span"));
  }
  els.thread.appendChild(item);
  item.scrollIntoView({ block: "end" });
  return item;
}

/** Every window that exists, the focused one highlighted: not just "where is it", "where could it go". */
function renderState(): void {
  els.windowList.innerHTML = "";
  for (const [name, description] of Object.entries(desktop.windows)) {
    els.windowList.appendChild(windowStateRow(name, description, name === desktop.state.focused));
  }
  // A visible line, not a `title` attribute: a tooltip only reaches a mouse hovering over it,
  // never a screen reader or a keyboard-only visit.
  els.history.textContent = `Focus history: ${desktop.state.history.join(" → ")}`;
}

function windowStateRow(name: string, description: string, focused: boolean): HTMLLIElement {
  const row = document.createElement("li");
  if (focused) row.classList.add("focused");
  const nameEl = document.createElement("span");
  nameEl.className = "window-name";
  nameEl.textContent = focused ? `${name} (focused)` : name;
  const descriptionEl = document.createElement("span");
  descriptionEl.className = "window-description";
  descriptionEl.textContent = description;
  row.append(nameEl, descriptionEl);
  return row;
}

/** The tool list is static (the agent's tool set never changes mid-run): rendered once, on load. */
function renderToolList(): void {
  els.toolList.innerHTML = "";
  for (const tool of desktop.tools) {
    els.toolList.appendChild(toolRow(tool));
  }
}

function toolRow(tool: Tool): HTMLLIElement {
  const row = document.createElement("li");
  row.id = `tool-${tool.name}`;
  const name = document.createElement("span");
  name.className = "tool-name";
  name.textContent = tool.name;
  const description = document.createElement("span");
  description.className = "tool-description";
  description.textContent = tool.description;
  row.append(name, description);
  return row;
}

/** Briefly highlights a tool in the state column's list when the model actually calls it. */
function flashTool(name: string): void {
  const row = document.getElementById(`tool-${name}`);
  if (row === null) return;
  row.classList.add("active");
  setTimeout(() => row.classList.remove("active"), 1200);
}

function setComposerEnabled(enabled: boolean): void {
  els.request.disabled = !enabled;
  els.send.disabled = !enabled;
}

// --- Traces panel: three sections, three questions about the same run ---

function setUpTabs(): void {
  for (const tab of DEBUG_TABS) {
    tabButton(tab).addEventListener("click", () => setActiveTab(tab));
  }
}

function setActiveTab(tab: DebugTab): void {
  for (const name of DEBUG_TABS) {
    const active = name === tab;
    tabButton(name).setAttribute("aria-selected", String(active));
    tabPanel(name).hidden = !active;
  }
}

function tabButton(tab: DebugTab): HTMLElement {
  return byId(`tab${capitalize(tab)}`);
}

function tabPanel(tab: DebugTab): HTMLElement {
  return byId(`panel${capitalize(tab)}`);
}

function capitalize(text: string): string {
  return text[0].toUpperCase() + text.slice(1);
}

/** The Agent tab: one JSON entry per event the loop itself produces. */
function logDebug(kind: string, payload: unknown): void {
  appendLogEntry(els.panelAgent, kind, payload);
}

/**
 * The Context tab: the raw report, and a live view of the window it describes. Not
 * `aria-live` anywhere in this panel, deliberately: it is a supplementary debugging view, and
 * announcing a JSON dump or a redrawn list on every iteration would drown out the conversation's
 * own live region.
 */
function logContext(report: SlidingWindowReport): void {
  appendLogEntry(els.contextLog, "context", report);
  renderContextWindow(report);
}

function appendLogEntry(list: HTMLElement, kind: string, payload: unknown): void {
  clearEmptyState(list);
  const item = document.createElement("li");
  item.className = `debug-entry debug-entry--${kind}`;
  const label = document.createElement("span");
  label.className = "debug-label";
  label.textContent = kind;
  const body = document.createElement("pre");
  body.textContent = JSON.stringify(payload, null, 2);
  item.append(label, body);
  list.appendChild(item);
  item.scrollIntoView({ block: "end" });
}

/** Redraws the live window to `report.kept`, and flashes `report.dropped` briefly on its way out. */
function renderContextWindow(report: SlidingWindowReport): void {
  const pinnedIds = new Set(report.pinned.map(idFor));
  els.contextWindowList.innerHTML = "";
  for (const message of report.kept) {
    const id = idFor(message);
    els.contextWindowList.appendChild(windowRow(id, message, pinnedIds.has(id), false));
  }
  for (const message of report.dropped) {
    const row = windowRow(idFor(message), message, false, true);
    els.contextWindowList.appendChild(row);
    setTimeout(() => row.remove(), 1600);
  }
}

/**
 * A `<details>` per row, not a plain one: the simplified view stays a glance (id, role, a short
 * preview) until opened, and only then shows the message in full, native disclosure semantics
 * included (keyboard, screen reader) for free. Redrawn from scratch on every `onBuild` call along
 * with the rest of the list, so an open row closes again once the message it showed moves on.
 */
function windowRow(id: number, message: Message, pinned: boolean, dropping: boolean): HTMLLIElement {
  const row = document.createElement("li");
  if (pinned) row.classList.add("pinned");
  if (dropping) row.classList.add("dropping");
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  const idBadge = document.createElement("span");
  idBadge.className = "msg-id";
  idBadge.textContent = `#${id}`;
  const roleBadge = document.createElement("span");
  roleBadge.className = "msg-role";
  roleBadge.textContent = message.role;
  const preview = document.createElement("span");
  preview.className = "msg-preview";
  preview.textContent = previewOf(message.content);
  summary.append(idBadge, roleBadge, preview);
  const full = document.createElement("pre");
  full.className = "msg-full";
  full.textContent = JSON.stringify(message, null, 2);
  details.append(summary, full);
  row.appendChild(details);
  return row;
}

function previewOf(text: string): string {
  return text.length > 50 ? `${text.slice(0, 47)}…` : text;
}

// --- Tools tab: one row per call, filled in with its response as soon as it arrives ---

// `pendingToolEntries` (declared near the top of the file, see the comment there) pairs a call
// with its result by arrival order, not by `call.id`: Ollama does not always send one, and the
// package's own fallback (`ollama-llm-provider.ts`, `id: c.id ?? \`call_${i}\``) is an index into
// that one response, so it repeats across responses and cannot be used as a DOM id. `runToolCalls`
// in `step.ts` is documented "sequential, never concurrent", and `dispatchTool` never throws, so
// every call gets exactly one result, in the order it was made: a queue pairs them correctly
// without ever needing an id.

function logToolCall(call: ToolCall): void {
  clearEmptyState(els.panelTools);
  const item = document.createElement("li");
  item.className = "tool-entry";
  const header = document.createElement("div");
  header.className = "tool-entry-header";
  const name = document.createElement("span");
  name.className = "tool-entry-name";
  name.textContent = call.name;
  const args = document.createElement("code");
  args.className = "tool-entry-args";
  args.textContent = JSON.stringify(call.arguments);
  header.append(name, args);
  const result = document.createElement("p");
  result.className = "tool-entry-result tool-entry-result--pending";
  result.textContent = "waiting for a result…";
  item.append(header, result);
  els.panelTools.appendChild(item);
  pendingToolEntries.push(item);
  item.scrollIntoView({ block: "end" });
}

/** Fills in the oldest row still waiting: see `pendingToolEntries` above for why order is enough. */
function logToolResult(content: string): void {
  const item = pendingToolEntries.shift();
  if (item === undefined) return;
  const result = item.querySelector(".tool-entry-result");
  if (result === null) return;
  result.className = "tool-entry-result";
  result.textContent = content;
}

/**
 * Whether an Ollama server answers at all, checked once on load. A demo that fails silently on the
 * first message teaches the reader nothing, so the prerequisite is checked up front and reported
 * as the commands to run, the same way `examples/navigation` does on the CLI.
 */
async function checkOllamaOnLoad(): Promise<boolean> {
  const reachable = await isOllamaReachable(ollamaHost);
  if (reachable) return true;
  els.unreachable.hidden = false;
  setComposerEnabled(false);
  return false;
}

async function isOllamaReachable(host: string): Promise<boolean> {
  try {
    const response = await fetch(`${host}/api/tags`, { signal: AbortSignal.timeout(2000) });
    return response.ok;
  } catch {
    return false;
  }
}

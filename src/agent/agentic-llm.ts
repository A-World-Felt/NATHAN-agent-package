import type { Message } from "../llm/models/index.js";
import type { AgentDeps, AgentInput, AgentResult, AgentState } from "./application/dtos/index.js";
import { continuedState, initialState, step, toResult } from "./application/use-cases/step.js";
import { Conversation } from "./conversation.js";
import { dropLandingInstruction } from "./services/index.js";

/**
 * The agentic loop, and the package's public API.
 *
 * A class rather than a factory because a published library needs a **discoverable** surface:
 * `agent.` offers `send`, `run`, `use`, `step` and `initialState` to autocompletion, where a
 * function returned by a factory offers nothing (ADR-AGENT-0009). The mechanics stay pure
 * functions; this is the handle a consumer holds.
 *
 * ```ts
 * const agent = new AgenticLLM({ agent: navigateur, llm, context });
 * await agent.send("amene-moi aux reglages");   // the thread exists already
 * await agent.send("et maintenant les notes");  // and it remembers
 * ```
 *
 * **Two contracts, and only one of them touches the thread.** `send()` is the conversation: it
 * reads what the agent already holds, adds the request to it, and keeps what came out.
 * `run()` is the single shot: a fresh `[system, user]`, dropped when the run ends, so two runs on
 * the same instance share the wiring and nothing else (ADR-AGENT-0003). Neither one is sugar for
 * the other, and picking the wrong one is visible in the name.
 *
 * One request at a time on a given thread: `send` reads it, extends it, and writes it back, so two
 * overlapping calls would each keep only part of what the other did.
 */
export class AgenticLLM {
  private readonly deps: AgentDeps;
  private active: Conversation;

  constructor(deps: AgentDeps) {
    this.deps = deps;
    // The thread exists from here, in memory, with nothing to wire: the one-line path is
    // `agent.send(...)`, not an object a consumer has to build first (ADR-AGENT-0020).
    this.active = new Conversation();
  }

  /**
   * Say something to the agent, on the thread it is holding.
   *
   * It reads that thread, adds the request to it, runs the loop until it stops, and keeps what the
   * run produced, the landing instruction excepted: that directive was addressed to the request
   * that ran out of room, and carried forward it becomes a standing "do not call any more tools"
   * (ADR-AGENT-0011, ADR-AGENT-0020). The caller adds nothing to the thread and puts nothing back.
   *
   * Rejects rather than swallowing: a provider failure is an `LLMError` a caller has to see, while
   * a failing tool comes back as a result the model reads (safety rules). What was already said is
   * kept either way, so a request lost to a stopped server is not also lost to the thread.
   */
  async send(input: AgentInput): Promise<AgentResult> {
    // Read once, and write back to the same thread: a `use()` mid-request moves what comes next,
    // never where the answer to this one belongs.
    const thread = this.active;
    const held = await thread.messages();
    let state = this.startingState(held, input);
    try {
      while (state.stopReason === undefined) {
        const alreadyReported = state.history.length;
        state = await step(state, this.deps);
        this.reportIteration(state, state.history.slice(alreadyReported));
      }
      return toResult(state);
    } finally {
      const kept = dropLandingInstruction(state.history, state.stopReason);
      await thread.replace(kept);
    }
  }

  /**
   * Put the agent back on another thread: an earlier session reopened, or a second subject started
   * alongside the first.
   *
   * Several threads at once want several agents rather than several threads on one, since an agent
   * is cheap to construct and its context strategy follows its thread (ADR-AGENT-0020, point 7).
   */
  use(conversation: Conversation): void {
    this.active = conversation;
  }

  /** The thread the agent is on, to read and display. `send()` is what writes to it. */
  get conversation(): Conversation {
    return this.active;
  }

  /**
   * Run until the agent stops, and say why it stopped. **A single request, with no memory of any
   * other**: it starts from a fresh state and leaves the thread `send()` holds untouched.
   *
   * The loop always ends: `step` sets a reason on the natural path, and otherwise a bound
   * eventually forces a landing, which sets one unconditionally. `maxIterations` defaults to 10
   * precisely so a bound exists even when a consumer configures nothing, and a bound configured
   * with a non-finite number falls back to that default rather than disabling itself.
   */
  async run(input: AgentInput): Promise<AgentResult> {
    let state = this.initialState(input);
    while (state.stopReason === undefined) {
      state = await step(state, this.deps);
    }
    return toResult(state);
  }

  /**
   * One iteration, for a caller that drives the loop itself. Suspension is the primitive and
   * `run()` is the sugar (ADR-AGENT-0003): a consumer that needs to interpose between two
   * iterations, to ask a user to confirm an action for instance, drives this instead.
   */
  async step(state: AgentState): Promise<AgentState> {
    return step(state, this.deps);
  }

  /** The state a run starts from. Pairs with `step()` for a caller driving the loop. */
  initialState(input: AgentInput): AgentState {
    return initialState(input, this.deps);
  }

  /**
   * The state a request starts from over a thread that already exists, so a caller driving the
   * loop across several requests does not have to assemble an `AgentState` by hand.
   */
  continuedState(history: readonly Message[], input: AgentInput): AgentState {
    return continuedState(history, input, this.deps);
  }

  /**
   * An empty thread starts the way a run does, with the agent's prompt at the head; anything else
   * continues from what is held, and the prompt is already the first message of it.
   */
  private startingState(held: readonly Message[], input: AgentInput): AgentState {
    if (held.length === 0) return this.initialState(input);
    return this.continuedState(held, input);
  }

  /**
   * Guarded the same way the loop guards `observe` and the sliding window guards `onBuild`: a
   * consumer's own rendering code is not this class's business to crash on, and losing a frame is
   * less bad than losing the answer owed to whoever asked for it.
   */
  private reportIteration(state: AgentState, added: readonly Message[]): void {
    const onIteration = this.deps.onIteration;
    if (onIteration === undefined) return;
    try {
      onIteration(state, added);
    } catch {
      return;
    }
  }
}

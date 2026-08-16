import type { Message } from "../llm/models/index.js";
import type { AgenticLLM } from "./agentic-llm.js";
import type { AgentInput, AgentResult, AgentState } from "./application/dtos/index.js";
import { toResult } from "./application/use-cases/step.js";
import type { ConversationStore } from "./interfaces/index.js";
import { dropLandingInstruction } from "./services/index.js";

/**
 * Called once per iteration, as soon as it lands, with the loop's state and the messages that
 * iteration added. The smallest surface that lets an interface render turns while a request is
 * still running: everything else it might want (which tools ran, how many tokens, whether the run
 * is over) is already on the state.
 *
 * It is never awaited and never allowed to fail a request, for the reason `observe` is not either.
 */
export type IterationHandler = (state: AgentState, added: readonly Message[]) => void;

/** Everything a conversation needs from the outside. It constructs none of it (ADR-AGENT-0020). */
export type ConversationDeps = {
  /** The wiring a request runs on. Two conversations may share one instance. */
  agent: AgenticLLM;
  /** Where the thread lives. `InMemoryConversationStore` unless a consumer says otherwise. */
  store: ConversationStore;
  onIteration?: IterationHandler;
};

/**
 * One conversation: the thread that survives between requests, and the loop driven over it.
 *
 * `AgentState.history` is what one run threads through `step` and drops when it ends
 * (ADR-AGENT-0003). This is the other lifetime, the session's: it appends each request to what is
 * already held, drives the loop to its stop, and keeps what came out of it. `AgenticLLM.run()`
 * stays what it was, a single-turn request.
 *
 * It is a class by ADR-AGENT-0009's criterion: public API, state of its own, several operations.
 * There is **no singleton, no static, and no module-level state**, and it receives its agent and
 * its store rather than constructing them, so holding several conversations later is purely
 * additive and "do two of them share a strategy?" stays an open question (ADR-AGENT-0020, point 7).
 *
 * ```ts
 * const conversation = agent.conversation();
 * const result = await conversation.send("focus the settings window");
 * ```
 *
 * One request at a time: `send` reads the thread, extends it, and writes it back, so two
 * overlapping calls on the same conversation would each keep only part of what the other did.
 */
export class Conversation {
  private readonly agent: AgenticLLM;
  private readonly store: ConversationStore;
  private readonly onIteration?: IterationHandler;

  constructor(deps: ConversationDeps) {
    this.agent = deps.agent;
    this.store = deps.store;
    this.onIteration = deps.onIteration;
  }

  /**
   * Add a request to the thread, run the loop until it stops, and keep what it produced.
   *
   * Rejects rather than swallowing: a provider failure is an `LLMError` a caller has to see, while
   * a failing tool comes back as a result the model reads (safety rules). What was already said is
   * kept either way, so a request lost to a stopped server is not also lost to the thread.
   */
  async send(request: AgentInput): Promise<AgentResult> {
    const held = await this.store.read();
    let state = this.startingState(held, request);
    try {
      while (state.stopReason === undefined) {
        const alreadyReported = state.history.length;
        state = await this.agent.step(state);
        this.reportIteration(state, state.history.slice(alreadyReported));
      }
      return toResult(state);
    } finally {
      // The landing directive is a one-off addressed to the request that ran out of room; kept in
      // the thread it would be replayed as a standing command (ADR-AGENT-0011, ADR-AGENT-0020).
      const kept = dropLandingInstruction(state.history, state.stopReason);
      await this.store.write(kept);
    }
  }

  /** The whole thread, oldest first, for whoever displays it. */
  async messages(): Promise<readonly Message[]> {
    return this.store.read();
  }

  /**
   * An empty thread starts the way a run does, with the agent's prompt at the head; anything else
   * continues from what is held, and the prompt is already the first message of it.
   */
  private startingState(held: readonly Message[], request: AgentInput): AgentState {
    if (held.length === 0) return this.agent.initialState(request);
    return this.agent.continuedState(held, request);
  }

  /**
   * Guarded the same way the loop guards `observe` and the sliding window guards `onBuild`: a
   * consumer's own rendering code is not this class's business to crash on, and losing a frame is
   * less bad than losing the answer owed to whoever asked for it.
   */
  private reportIteration(state: AgentState, added: readonly Message[]): void {
    if (this.onIteration === undefined) return;
    try {
      this.onIteration(state, added);
    } catch {
      return;
    }
  }
}

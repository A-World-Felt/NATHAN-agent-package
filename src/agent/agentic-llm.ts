import type { Message } from "../llm/models/index.js";
import type { AgentDeps, AgentInput, AgentResult, AgentState } from "./application/dtos/index.js";
import { continuedState, initialState, step, toResult } from "./application/use-cases/step.js";
import { Conversation } from "./conversation.js";
import type { IterationHandler } from "./conversation.js";
import { InMemoryConversationStore } from "./infrastructure/index.js";
import type { ConversationStore } from "./interfaces/index.js";

/**
 * What `conversation()` lets a caller choose. The agent is the instance the factory is called on,
 * and everything here has a default, so `agent.conversation()` is a complete call.
 */
export type ConversationWiring = {
  /** Where the thread lives. In memory unless a consumer brings an adapter of its own. */
  store?: ConversationStore;
  onIteration?: IterationHandler;
};

/**
 * The agentic loop, and the package's public API.
 *
 * A class rather than a factory because a published library needs a **discoverable** surface:
 * `agent.` offers `run`, `step`, `initialState` and `conversation` to autocompletion, where a
 * function returned by a factory offers nothing (ADR-AGENT-0009). The mechanics stay pure
 * functions; this is the handle a consumer holds.
 *
 * ```ts
 * const agent = new AgenticLLM({ agent: navigateur, llm, context });
 * const result = await agent.run("amene-moi aux reglages");       // one request
 * const conversation = agent.conversation();                       // a thread of them
 * ```
 */
export class AgenticLLM {
  private readonly deps: AgentDeps;

  constructor(deps: AgentDeps) {
    this.deps = deps;
  }

  /**
   * Run until the agent stops, and say why it stopped.
   *
   * The loop always ends: `step` sets a reason on the natural path, and otherwise a bound
   * eventually forces a landing, which sets one unconditionally. `maxIterations` defaults to 10
   * precisely so a bound exists even when a consumer configures nothing, and a bound configured
   * with a non-finite number falls back to that default rather than disabling itself.
   *
   * Each run starts from a fresh state, so two runs on the same instance share the wiring and
   * nothing else.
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
   * A conversation over this agent: the thread that survives between requests (ADR-AGENT-0020).
   *
   * The discoverable factory, and the only place the package picks a store for anyone: in memory,
   * because the `.` barrel must stay importable with no disk access, so nothing persistent can
   * ever be the default here. A consumer that wants its thread elsewhere writes an adapter behind
   * `ConversationStore` and passes it.
   *
   * Nothing is shared between two calls: each conversation gets its own store, and they share this
   * agent's wiring exactly as two `run()` calls do.
   */
  conversation(wiring: ConversationWiring = {}): Conversation {
    return new Conversation({
      agent: this,
      store: wiring.store ?? new InMemoryConversationStore(),
      onIteration: wiring.onIteration,
    });
  }
}

import type { Message } from "../llm/models/index.js";
import { InMemoryConversationStore } from "./infrastructure/index.js";
import type { ConversationStore } from "./interfaces/index.js";

/**
 * What a conversation needs from the outside. Everything has a default, so `new Conversation()` is
 * a complete call and nothing has to be wired to hold a thread (ADR-AGENT-0020).
 */
export type ConversationDeps = {
  /** Where the thread lives. In memory unless a consumer brings an adapter of its own. */
  store?: ConversationStore;
};

/**
 * One thread: what was said, and where it is held. Nothing else.
 *
 * `AgentState.history` is what one run threads through `step` and drops when it ends
 * (ADR-AGENT-0003). This is the other lifetime, the session's, and it is a **value with a home**
 * rather than an engine: it holds no agent, drives no loop, and calls no port of the loop's.
 * `AgenticLLM` owns the active one and is what reads it, extends it, and puts it back
 * (ADR-AGENT-0020).
 *
 * A class rather than a bare array because the thread has a home to hide (`ConversationStore`, so
 * a consumer can hold it anywhere) and because it is what `agent.use(...)` is handed. It is what an
 * application displays:
 *
 * ```ts
 * for (const message of await agent.conversation.messages()) render(message);
 * ```
 *
 * There is **no singleton, no static, and no module-level state**: two instances are two threads,
 * and an object holding several is purely additive (ADR-AGENT-0020, point 7).
 */
export class Conversation {
  private readonly store: ConversationStore;

  constructor(deps: ConversationDeps = {}) {
    // The only place the package picks a store for anyone, and it can only be this one: the `.`
    // barrel must stay importable with no disk access, so nothing persistent is ever the default.
    this.store = deps.store ?? new InMemoryConversationStore();
  }

  /** The whole thread, oldest first, for whoever displays it. */
  async messages(): Promise<readonly Message[]> {
    return this.store.read();
  }

  /**
   * Hold this thread, in place of the one held.
   *
   * A replacement rather than an append, because a request does not only add to what was said: the
   * landing instruction a forced exit wrote has to leave the thread before it is kept, or it is
   * replayed as a standing command (ADR-AGENT-0011, ADR-AGENT-0020). `AgenticLLM.send()` is what
   * calls this; a caller driving `step` itself does the same with what it produced.
   */
  async replace(history: readonly Message[]): Promise<void> {
    await this.store.write(history);
  }
}

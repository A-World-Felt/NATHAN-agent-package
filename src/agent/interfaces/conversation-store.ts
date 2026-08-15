import type { Message } from "../../llm/models/index.js";

/**
 * Where a conversation's thread is held (ADR-AGENT-0020, point 2).
 *
 * One store holds one conversation. No identifier is passed: nothing is persisted yet, and
 * inventing a key before there is a second thread to tell apart is exactly what point 7 defers.
 * A consumer holding several conversations gives each one its own store, and an object that holds
 * several stays purely additive.
 *
 * The package ships `InMemoryConversationStore` and nothing else. Anything persistent (disk,
 * database, remote) is an adapter a consumer writes behind this port, the same arrangement as a
 * consumer's own `LLMProvider`, and it cannot ship through the `.` barrel, which must stay
 * importable with no disk access.
 *
 * **Both members are async from day one**, even though the only implementer answers instantly:
 * a store that may one day answer over a network makes the same demand `ContextStrategy.build`
 * already made, and adding `async` later to a published interface breaks every implementer.
 */
export interface ConversationStore {
  /** The whole thread, oldest message first. Empty until something is written. */
  read(): Promise<readonly Message[]>;
  /**
   * Hold this thread, in place of whatever was held before.
   *
   * A replacement rather than an append: the landing instruction has to leave the thread before it
   * is retained (ADR-AGENT-0011, ADR-AGENT-0020), and an append-only store could not express that.
   */
  write(history: readonly Message[]): Promise<void>;
}

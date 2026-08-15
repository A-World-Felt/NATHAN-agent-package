import type { Message } from "../../llm/models/index.js";
import type { ConversationStore } from "../interfaces/index.js";

/**
 * The thread, held in this object and nowhere else: the one store the package ships.
 *
 * It is what a conversation uses when the consumer wires nothing, and it is deliberately all the
 * package offers. Persistence is a consumer's adapter behind the same port (ADR-AGENT-0020,
 * point 2), because the `.` barrel must stay importable with no disk access.
 *
 * No static, no module-level state: two instances are two independent threads.
 */
export class InMemoryConversationStore implements ConversationStore {
  private held: readonly Message[] = [];

  async read(): Promise<readonly Message[]> {
    return this.held;
  }

  /** Copied on the way in, so a caller still mutating its own array cannot rewrite the past. */
  async write(history: readonly Message[]): Promise<void> {
    this.held = [...history];
  }
}

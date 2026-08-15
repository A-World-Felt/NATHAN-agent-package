import type { Message } from "../../llm/models/index.js";

/**
 * A group of messages kept or dropped together: an assistant message that calls tools, plus the
 * tool messages answering it. Splitting one would emit a `tool` message whose call the model can
 * no longer see, which strict providers reject.
 */
export type AtomicUnit = Message[];

/**
 * Group a history so that a tool call and the results answering it stay together.
 *
 * Grouping is by adjacency: a `tool` message joins the unit currently open when it answers that
 * unit's call. That is what the loop produces, and what providers require. A malformed history
 * whose results are separated from their call is tolerated without a crash, but its messages are
 * then grouped as they arrive.
 *
 * A pure function in `services/` rather than a private helper of one strategy: cutting a history
 * on unit boundaries is what every truncation faces, the sliding window being the first of them
 * (ADR-AGENT-0020, point 6).
 */
export function toAtomicUnits(messages: readonly Message[]): AtomicUnit[] {
  const units: AtomicUnit[] = [];
  for (const message of messages) {
    const openUnit = units[units.length - 1];
    const continuesOpenUnit =
      openUnit !== undefined && message.role === "tool" && answersUnit(openUnit, message.toolCallId);
    if (continuesOpenUnit) {
      openUnit.push(message);
      continue;
    }
    units.push([message]);
  }
  return units;
}

/** True when `toolCallId` answers a call made by this unit's leading assistant message. */
function answersUnit(unit: AtomicUnit, toolCallId: string): boolean {
  const head = unit[0];
  if (head === undefined) return false;
  if (head.role !== "assistant") return false;
  if (head.toolCalls === undefined) return false;
  return head.toolCalls.some((call) => call.id === toolCallId);
}

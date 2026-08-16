import type { Message } from "../../llm/models/index.js";
import type { StopReason } from "../application/dtos/index.js";

/**
 * Take the landing instruction out of a history that is about to be kept.
 *
 * When a bound falls, `land()` writes the one-off directive ("you have reached the budget, do not
 * call any more tools") into the history, right before the answer it forces, and only then
 * (ADR-AGENT-0011). It was addressed to the request that ran out of room, not to the conversation:
 * carried forward, it is replayed as a standing command and the agent quietly goes passive from
 * there on. `AgenticLLM.send` calls this before keeping a thread; a consumer driving `step` itself
 * needs it for the same reason, which is why it ships (ADR-AGENT-0020).
 *
 * Positional, and deliberately so: it removes the second-to-last message, which is exactly where
 * `land()` puts the directive and nowhere else. A history the loop did not produce is returned
 * whole rather than searched, and one too short to hold a directive is left alone.
 */
export function dropLandingInstruction(
  history: readonly Message[],
  stopReason: StopReason | undefined,
): Message[] {
  const landed = stopReason === "budget" || stopReason === "stuck";
  if (!landed) return [...history];

  const instructionIndex = history.length - 2;
  if (instructionIndex < 0) return [...history];
  return history.filter((_, index) => index !== instructionIndex);
}

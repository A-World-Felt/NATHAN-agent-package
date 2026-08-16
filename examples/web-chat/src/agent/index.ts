/**
 * PACKAGE SIDE, the barrel: the demo's whole surface onto
 * `@a-world-felt/nathan-agent-core`.
 *
 * `main.ts` imports from here and from nowhere else in this folder, so the boundary is one import
 * statement wide. It is one file behind this barrel: holding the thread between requests used to
 * be another forty lines here, and is now the agent's own, reached through `agent.send()`.
 *
 * `IterationHandler` is re-exported so `main.ts` can name the handler it hands over without
 * importing the package itself: the boundary stays where the file tree says it is.
 */
export { BUDGET, createAgent, LANDING_INSTRUCTION, PROMPT, type AgentWiring } from "./create-agent.ts";
export type { IterationHandler } from "@a-world-felt/nathan-agent-core";

/**
 * PACKAGE SIDE, the barrel: the demo's whole surface onto
 * `@a-world-felt/nathan-agent-core`.
 *
 * `main.ts` imports from here and from nowhere else in this folder, so the boundary is one import
 * statement wide. It is one file behind this barrel: holding the thread between requests used to
 * be another forty lines here, and is now `Conversation`, obtained from the agent itself.
 */
export { BUDGET, createAgent, LANDING_INSTRUCTION, PROMPT, type AgentWiring } from "./create-agent.ts";

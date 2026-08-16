# ADR-AGENT-0021: The framework's façade lives at its root, not among its use cases

- **Status**: ✅ Accepted, refines ADR-AGENT-0001's placement rule, complements ADR-AGENT-0009
- **Date**: 2026-08-15
- **Deciders**: Arthur-Olivier Fortin
- **Scope**: `@a-world-felt/nathan-agent-core`

## Context

ADR-AGENT-0001's placement rule has five entries, and `application/use-cases/` is described as "orchestration ONLY". `AgenticLLM` was filed there, next to `step.ts`.

That was never quite right. ADR-AGENT-0009 already describes what the class is: "the class is the API, the functions are the mechanics". `run()` is a `while` around `step()`, and `step()` is the orchestration. `AgenticLLM` is the handle a consumer holds, which is a different job from orchestrating an iteration.

The mismatch stayed harmless until ADR-AGENT-0020 gave the class a thread of its own. Two things then made the filing untenable:

1. **It constructs a concrete adapter.** The default conversation is held in memory, and nothing else can be the default: the `.` barrel must stay importable with no disk access (ADR-AGENT-0002, ADR-AGENT-0012), so a persistent store can never ship as the fallback. The class therefore imports `InMemoryConversationStore` from `infrastructure/`, and a use case that reaches into infrastructure is the dependency direction the hexagon exists to forbid.
2. **It holds state.** The active thread is state, and "orchestration ONLY" describes something stateless by construction.

The question is whether the import is misplaced, or the class is.

## Options considered

- **A: keep the filing, document the import as an exception.** One annotated edge from `application/` to `infrastructure/`. Cheap, and dishonest: it labels as an exception something that will recur every time the façade picks a default, and it leaves a contributor reading the placement rule with no way to predict where the next such class goes.
- **B: remove the default, require a store.** `new AgenticLLM({ ..., store })` at every call site. The edge disappears, and so does the promise: ADR-AGENT-0020 chose the active thread precisely so that `agent.send("...")` is a complete call with nothing to wire. Trading the package's plug-and-play path for a diagram is the wrong side of that bargain.
- **C (chosen): the class is misfiled, not the import.** `AgenticLLM` is the framework's façade, so it lives at the framework's root.

## Decision

**Option C.** `src/agent/agentic-llm.ts` and `src/agent/conversation.ts` sit at the root of the framework. Everything a consumer manipulates is one level in; everything else stays where it was, under `models/`, `interfaces/`, `services/`, `application/` and `infrastructure/`.

This adds a case to the placement rule rather than bending the existing ones around it, as entry 7 in `.claude/CLAUDE.md`:

> **7. The framework's façade, the class a consumer holds and whatever state it owns → the framework's own root.** It is not a use case: `application/use-cases/` holds the mechanics one call deep (`step`), and the façade is what wraps them.

Two things follow that the rule text leaves implicit, and that this ADR states so a reader does not have to infer them. A façade **may hold state**, which ADR-AGENT-0009 already allowed in words ("public API with state and several operations") but which nothing in the package had exercised. And a façade **may pick a default adapter**, because selecting defaults is what a composition point does; the edge to `infrastructure/` is therefore not a tolerated exception but defined behaviour.

What remains forbidden is unchanged, and worth restating so the new case is not read as a loophole: `services/` never imports `interfaces/`, and nothing under `application/use-cases/` constructs an adapter.

`VoiceAgenticLLM` (V4) is the same kind of object and takes the same place when it lands.

## Consequences

**Positive**

- The file tree answers "what do I import as a consumer" without reading a barrel: the root of `agent/` is the public surface, the subfolders are the mechanics.
- The default conversation stays free for the caller, which is the whole point of ADR-AGENT-0020's active thread.
- A contributor adding the next façade has a rule to follow instead of a precedent to interpret.

**Negative**

- One more entry in a placement list whose value is being short. Mitigated by it removing a case the existing entries answered wrongly, rather than adding one they did not cover.
- `.claude/CLAUDE.md` and `ROADMAP.md`'s target tree both documented the old location. The tree in `ROADMAP.md` spans V1 to V4, so `VoiceAgenticLLM` moves in it too, ahead of existing.
- Nothing changes for consumers: imports go through the barrel, which absorbs the move.

## Relations

- Refines ADR-AGENT-0001's placement rule with one added case. The existing entries are untouched, and so is the reasoning behind them.
- Complements ADR-AGENT-0009, which said `AgenticLLM` is the API rather than the mechanics without drawing the placement consequence, and which allowed a façade to hold state without anything exercising it.
- Made necessary by ADR-AGENT-0020: the façade acquired an active thread and a default store, which is what turned a filing quirk into a broken dependency direction. That ADR records the move as a consequence; this one records why the move, rather than the import, was the thing to fix.

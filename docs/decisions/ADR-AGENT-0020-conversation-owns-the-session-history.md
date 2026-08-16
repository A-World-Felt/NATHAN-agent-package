# ADR-AGENT-0020: `Conversation` owns the session history behind a `ConversationStore` port, and the agent holds the active one

- **Status**: ✅ Accepted, complements ADR-AGENT-0003, ADR-AGENT-0009 and ADR-AGENT-0016
- **Date**: 2026-08-15, **amended the same day**, before this branch was pushed or shared
- **Deciders**: Arthur-Olivier Fortin
- **Scope**: `@a-world-felt/nathan-agent-core`

> **Amendment, 2026-08-15.** The first version of this ADR gave the thread to a `Conversation` that
> held an `AgenticLLM` and drove the loop, obtained from `agent.conversation()`. Two objections in
> review moved the state one level up: **the agent holds the active thread**, `agent.send(request)`
> is the whole call, and `Conversation` is data and its storage. What changed, and why, is in
> § *Why the shape moved*; option B, decision points 1 and 7, and open questions 2 and 3 below are
> rewritten rather than left standing. The concern this ADR names, and the port it introduces, are
> unchanged.

## Context

Nothing in the package holds a conversation between two requests.

- `AgenticLLM` has one field, `deps`. No state.
- `AgentInput = string`, commented "a single utterance for now".
- `initialState(input, deps)` always returns a fresh `[system, user]`.
- `AgentState.history` is a value threaded through `step` and discarded when the run ends.

That is a deliberate and good property for a single request (ADR-AGENT-0003: a value, not an object with behaviour, which is what makes an iteration testable in isolation and a run suspendable). It leaves an unnamed gap for anything multi-turn.

`examples/web-chat` hit that gap first and had to write about forty lines to fill it: hold the accumulated history, build an `AgentState` by hand rather than through `initialState`, loop on `step`, and strip the landing instruction between requests.

**Two defects surfaced while writing them, and neither is a missing convenience.**

1. **The landing instruction leaks into the next request.** When a bound falls, `land()` appends the one-off directive ("you have reached the budget, do not call any more tools") as the second-to-last message of `history` (ADR-AGENT-0011). Nothing documents that it has to be removed before that history is reused. A consumer that carries the history forward replays a stale command on every later request, and the symptom is quiet: the agent simply becomes passive after any budget landing.
2. **`observe()` never sees the user.** In `step.ts` it is called with `[assistant]` or `[assistant, ...toolResults]`. The user's own message enters through `history` and is only ever read by `build()`. A V3 `MemoryStrategy` meant to retain "this person prefers X" would never see the sentence where they said it, because `build` produces context, it does not learn.

**A missing concern in the existing framing.** `docs/theory/memory/README.md` separates three concerns: fit the window, long-term memory, termination. It omits a fourth that sits between the first two: **holding the session's thread**. Retention (how much is kept, in messages) and window budget (how many tokens this model accepts, recomputed every iteration) are different questions with different units. Conflating them is what makes the sliding window look like "session memory", which it is not: it stores nothing, it selects from what it is handed.

| Concern | Nature | Owner before this ADR |
|---|---|---|
| **Hold the session thread** (the stock) | state, between requests | **nobody** |
| Fit the window (the filter) | plumbing, every iteration | `ContextStrategy` |
| Remember across sessions | optional capability | V3, deferred |
| Terminate | stop condition | ADR-AGENT-0014 |

## Options considered

- **A: nothing, the application copes.** The status quo. Every consumer that wants a chat thread rewrites the same forty lines, and every one of them walks into defect 1 above without being told. The package's own demo is the existence proof that the first consumer to try it did exactly that.
- **B: `AgenticLLM` becomes stateful. Partially retained, and this is the amendment.** The version read as "one agent, one conversation, forever", and in that form it is still refused: it would have closed the door on several threads and it would have made `run()` mean something else. What survives of it is the part the objections below make necessary: the agent holds **one active thread**, which it can be moved off with `use()`. The two fears the first reading attached to it do not materialise. The documented guarantee that "two runs on the same instance share the wiring and nothing else" is a guarantee about **`run()`**, and `run()` is untouched: it still starts from a fresh state and never reads or writes the thread, which a test now pins. And `step` stays a free function of `(state, deps)`, testable with no agent instance at all, because the state the agent gained is the thread between requests, not the loop's.
- **C: an input port that notifies subscribers.** The request arrives, and whoever is subscribed (a conversation holder, the context strategy, a future memory) is notified and feeds itself. Seriously considered, and it correctly identifies defect 2. Rejected for three reasons. The hook already exists: `ContextStrategy.observe(exchange)` is that notification, and what it lacks is the user's message and something that outlives a run, both fixable without a bus. Subscribers that each mutate private state scatter the loop's state, make notification order significant, and run against ADR-AGENT-0003's value-threading. And a generic notification mechanism built for three subscribers, two of which do not exist yet, is one instance and two intentions: `docs/theory/memory/README.md` states the rule-of-three discipline that forbids exactly this, and it is the overhead the permanent constraint rules out.
- **D: a `ConversationManager` facade that hides where the conversation lives.** The intent is right, the shape does not deliver it. A facade protects *obtaining* a conversation (`manager.get(id)`) and not *using* it: sending on a thread and reading its messages are what break when storage moves off-process, and the facade shields neither. The amendment adds a second reason: with the agent holding the active thread, nothing would populate such a manager. The package also has no `Manager` anywhere, by convention: its six classes are named for what they do (`Provider`, `Strategy`, `Counter`, `Collector`), and "manager" is the name taken before that is decided.
- **E (chosen): a `Conversation` class that owns the thread, with storage behind a `ConversationStore` port**, and, after the amendment, the agent holding the active one.

## Decision

**Option E, with the retained half of B**, and the following points settled.

**1. `Conversation` owns the session stock, and `AgenticLLM` owns the active `Conversation`.** The thread is data with a home: what was said, and the store it lives in. The agent is what drives it, in one method:

```ts
await agent.send("focus the settings window");   // the thread already exists
await agent.send("and now the notes");           // and it remembers
agent.use(previousConversation);                 // back onto an earlier thread
const messages = await agent.conversation.messages();   // read it, to display it
```

`send()` reads the thread, adds the request, loops on `step`, takes the landing instruction back out if a bound fell, and puts the thread back. The caller adds nothing and stores nothing. `Conversation` stays a class by ADR-AGENT-0009's criterion (state of its own, several operations, and it is what `use()` is handed), but it holds no agent and drives no loop: `messages()` for whoever displays it, `replace(history)` for the agent that just extended it. Its constructor takes `{ store? }` and defaults to memory, so `new Conversation()` is a complete call and the port stays invisible until someone persists something.

`run()` keeps its meaning as a single-turn request with no memory, and is unchanged. The two contracts sit side by side in the class, because the only way to pick the wrong one is to not know which touches the thread.

**2. Storage sits behind `ConversationStore`.** The package ships the in-memory implementer. Anything persistent (disk, database, remote) is an adapter, and by the roadmap's own packaging constraint it cannot ship through the `.` barrel, which must stay importable with no disk access: it needs its own subpath, like `./tools`. A consumer repo writing its own adapter behind the port is the same arrangement as `ExternalLLMProvider`.

**3. Reads are async from day one.** `ContextStrategy.build` set the precedent: async even where the only implementer is synchronous, "because adding `async` later to a published interface would break every implementer". A store that may one day answer over a network makes the same demand. This is the one place where anticipation beats the rule of three, because it is the *signature* being frozen, not an ecosystem of adapters.

**4. A strategy receives the data, never the object.** `build(history: readonly Message[])`, not `build(conversation)`. Passing an array in JavaScript passes a reference, so a strategy already reads the whole thread at no copying cost and takes whatever slice it wants; what a reference to the object would add is not reading power but a dependency edge from `context/` to `agent/`, inverting the direction that holds the hexagon together, and the need to construct a conversation in order to test a window. `readonly` is added to the port: a compile-time guarantee only, which is the level of rigour the rest of the package applies.

**5. `observe()` must see the user's message.** Defect 2 is fixed as part of this work, not deferred: a memory strategy blind to half the conversation cannot do its job, and the fix is inside `step.ts`.

**6. Retention is optional and unlimited by default, and it comes after `observe`.** Two constraints. Any message reaches `observe` before retention may drop it, or long-term memory acquires silent holes. And truncation cuts on atomic units, never between an assistant message carrying `toolCalls` and the `tool` message answering it, which breaks the shape providers expect. `toAtomicUnits` already implements this, privately, in `sliding-window-strategy.ts`; this is its second use, so it moves to `context/services/` by the placement rule.

**7. Several threads are reachable through `use()`, and several at once want several agents.** No `ConversationManager`, no list with one element, no identifiers invented before anything is persisted: nothing would populate such an object, since the agent holds the active thread and hands it over on request. Coming back to an earlier thread is `agent.use(conversation)`, and running two at the same time is two agents, which is cheap: an agent is a constructor call over wiring the two can share, and each then has its own thread and its own context strategy (see open question 2). What keeps that true is three properties, unchanged by the amendment: no singleton, no static, no module-level state in either class; a store injected rather than self-constructed; and nothing in `Conversation` that assumes it is the only one. An object holding several is then purely additive.

**8. `onIteration` is part of the wiring, not of a request.** A caller that wants to render turns as they land passes it in `AgentDeps`, once, when the agent is constructed. It is the one member of the deps `step` never reads: it belongs to the agent the way `onBuild` belongs to the sliding window's own config rather than to the `ContextStrategy` port (ADR-AGENT-0016). It is guarded against a handler that throws, exactly as `observe` and `onBuild` are: losing a frame is less bad than losing the answer owed to whoever asked for it.

## Why the shape moved

The first version of this ADR put the thread in a `Conversation` that held the agent, obtained from `agent.conversation()` and used as `conversation.send(request)`. Two objections took it down. Both are recorded here because the shape they rule out is the one a reader will propose again.

**1. A plug-and-play package owes a one-line path.** The promise is "install it, wire your provider, talk to your agent". A consumer who wants a chat thread, which is the ordinary case and not the exotic one, had to know a second class existed, construct it, and carry it next to the agent for the rest of the program. The state was already there, in an object the consumer was made to hold on the package's behalf. Moving it one level up removes an object from the consumer's hands and removes nothing from the model: an agent that remembers is what the word suggests. This is the same argument ADR-AGENT-0009 makes about discoverability, applied to the state rather than to the methods: `agent.send(...)` is found by autocompletion, `agent.conversation().send(...)` has to be read about first.

**2. Mutating an argument is a side effect no signature declares.** The variant `agent.send(conversation, request)` was the natural way to keep the agent stateless, and it is the one to refuse. Nothing in `send(conversation, request): Promise<AgentResult>` says the conversation comes back changed. The caller holds the object, the engine writes to it, and the only way to know is to read the implementation or to be bitten by it: two agents handed the same conversation, a conversation reused after being displayed, a caller who assumed a value. A method acting on the state its own object holds says what it does by construction, and `use()` makes the substitution explicit at the point where it happens. Between "state named on the object" and "invisible mutation through the parameter list", the first is the one a reader can be wrong about out loud.

What the objections did **not** move: the concern (holding the session thread), the port (`ConversationStore`), the async reads, the landing-instruction fix, and `observe` seeing the user's message. Those are points 2 through 6, and they stand as written.

## Consequences

**Positive**

- The four concerns each have an owner, and the boundary V3 has to respect is now nameable: `Conversation` holds the session, a memory strategy holds what outlives it.
- The landing-instruction trap is fixed once, in the package, instead of being rediscovered by each consumer.
- The shortest useful program is one call: construct an agent, `send`. Nothing to wire, and `ConversationStore` stays invisible until a consumer persists something.
- `examples/web-chat` loses its hand-rolled conversation and becomes what it should be, a consumer of the package rather than a compensation for it.
- Where a conversation is stored becomes a wiring decision, not a rewrite.

**Negative**

- One more public class and one more port on a package whose standing constraint is "no overhead". The mitigation is scope: `Conversation` is now barely more than its two methods, the port has one shipped implementer, and neither replaces anything.
- Async reads impose `await` on consumers whose store is in memory and never needs it. Accepted as the cheaper of the two errors.
- `AgentState` and `Conversation` both hold a history, at different lifetimes (one run, one session). The distinction has to stay explicit in the documentation or it will read as duplication.
- **`AgenticLLM` is no longer stateless**, and one instance serves one thread at a time. Two requests overlapping on the same agent would each keep only part of what the other did; concurrent threads are concurrent agents. The documentation says so where `send` is documented, and `run()` is left as the escape hatch for a request that must not touch anything.
- `AgenticLLM` and `Conversation` leave `application/use-cases/` for the root of `agent/`. A facade is not a use-case, and the placement rule in `CLAUDE.md` gains that case rather than being bent around it. `VoiceAgenticLLM` will land beside them in V4.

## Relations

- Complements ADR-AGENT-0003: the value-threaded `AgentState` stays exactly as it is, and `step` stays a free function of `(state, deps)`. The thread is what survives *between* runs; `send` drives `step` over it rather than replacing it.
- Complements ADR-AGENT-0009: the class is still the API and the mechanics are still functions. What the amendment adds is that the facade may hold state, which that ADR already allowed ("public API **with state** and several operations") but which nothing in the package had exercised until now.
- Complements ADR-AGENT-0016: the `ContextStrategy` port keeps its three members and its meaning. This ADR only tightens `build`'s parameter to `readonly` and fixes what `observe` is given.
- Fixes a gap left by ADR-AGENT-0011: the landing instruction it introduced is written into the history and had no documented lifetime beyond the run.
- Amends the framing in `docs/theory/memory/README.md` with the missing fourth concern; that document is a living reference and is updated alongside this ADR.
- Does **not** decide the V3 memory boundary (transparent `ContextStrategy` versus agentic memory tools). That question stays open, and this ADR is deliberately compatible with either answer.

## Open questions

1. **Is retention actually needed?** A few hundred messages is a few hundred kilobytes. The real trigger is a session running for hours, a paid persistent store, or a UI struggling to render thousands of bubbles. Unlimited by default until one of them is real.
2. ~~**Does a conversation own its context strategy, or share it?**~~ **Settled by the amendment: one agent, one active thread, therefore one strategy per thread.** The strategy is wired into the agent, and the agent is on exactly one thread at a time, so two simultaneous threads are two agents and each has its own. It settles a case that would have been a real defect later: a summarizing strategy holds state about the conversation it is summarizing, and a single instance shared by two threads would have mixed them. Nothing is shared implicitly, and a consumer that deliberately wants one strategy across two agents can still pass the same instance, having decided to.
3. ~~**How does a caller observe a run in progress?**~~ **Settled: `onIteration` in `AgentDeps`** (decision point 8), one call per iteration with the loop's state and the messages that iteration added. The demo's seven callbacks collapse to that one: everything else it asked for (which tools ran, how many tokens, whether the run is over) is already on the state, and what a request produced as a whole is what `send()` returns.

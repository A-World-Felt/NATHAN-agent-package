# Web chat demo

The same agent as `examples/navigation` (an agent switching a **simulated** desktop application
from one window to another, on the request *"focus the settings window"*), driven from a small
browser chat UI instead of a CLI trace.

The domain is deliberately generic: this package ships no product of its own, and its examples say
nothing about what any specific consumer builds with it (`ADR-AGENT-0018`). A desktop with a
handful of windows demonstrates tool calls with visible, harmless side effects without describing
anyone's real interface.

It consumes `@a-world-felt/nathan-agent-core` the way a real project does, through the package's
public entry point. The dependency is `file:../..`, so the import resolves through the real
`exports` map rather than reaching into `dist/`. The package ships no UI component
(`ADR-AGENT-0018`): this page wires `AgenticLLM` to the DOM by hand, the way any consumer would.

## Requirements

- **Node 22.19+** and a package manager that understands `file:` dependencies (npm is enough).
- **[Ollama](https://ollama.com)** running locally, with the model pulled:

```bash
ollama serve
ollama pull qwen2.5:0.5b
```

The page checks Ollama's reachability on load and shows the commands above instead of a silent
failure if nothing answers on `http://localhost:11434`.

## Run it

```bash
npm install    # links the package from ../.. and builds it (its own `prepare` script)
npm run dev    # starts Vite, prints the local URL (http://localhost:5173 by default)
```

Open the printed URL. The agent speaks first: as soon as Ollama answers, the page silently asks it
to introduce itself. That request never appears as a bubble, only the agent's own reply does, so
the thread opens on its introduction rather than on a message nobody typed. From there, type a
request, or keep the pre-filled *"focus the settings window"*, and press **Send**.

Three panels, three different questions about the same run:

- **State** (left): every window that exists, the focused one highlighted, and the focus history,
  so you can also ask for a window that does not exist and watch the agent handle it. Below it, the
  static list of tools the agent actually has, each one flashing briefly the moment it is called:
  the answer to "what can it do", read from the tools themselves rather than from whatever the
  model recalls of its own system prompt (which is exactly where a small model has been seen to
  hallucinate a wrong answer).
- **Chat** (center): the conversation thread. Each iteration appears as the model reads it: a tool
  call, the result it got back, and its final answer.
- **Traces** (right): the mechanism, split by what it traces, not just where it happened.
  - **Agent**: one entry per `step()`, the full `Message[]` delta, token counts, and the final
    `stopReason`, `toolCalls` included. It answers the question the chat bubbles alone cannot:
    whether a given turn called a tool at all (`toolCalls: []` when it did not), which is what
    tells "completed by finishing the task" apart from "completed by just replying". With the
    default `qwen2.5:0.5b`, this is where that would show: `toolCalls` stays empty and the State
    panel never changes while the model still claims a window is now focused, a 494M-parameter
    model answering from nothing rather than acting. Measured now at 13 successes out of 13 fresh
    runs of `examples/navigation`'s equivalent CLI request, so seeing this failure mode here is
    unlikely, not impossible; what changed and why is in
    [`docs/theory/2026-08-03-prompt-engineering-for-tool-calls.md`](../../docs/theory/2026-08-03-prompt-engineering-for-tool-calls.md).
    `VITE_OLLAMA_MODEL=qwen2.5:7b` remains a further lever if it resurfaces; the trade is a slower
    pull and a slower first response.
  - **Context**: a live view of the window by default, one row per message currently kept, a
    stable id badge, and a pinned system message marked apart. Each row is a disclosure: closed,
    it is only that id, role, and a short preview, so the list stays a glance rather than a wall
    of text; open it to read the message in full. Below it, the raw report from
    `SlidingWindowStrategy`'s `onBuild` hook, one per call, sits behind its own disclosure,
    collapsed until you choose to open it. A message that just got dropped lingers, struck
    through, for a moment on its way out. The placeholder says so plainly until the first request
    runs.
  - **Tools**: one row per call, filled in with its response as soon as it arrives, paired by
    arrival order rather than by id: Ollama does not always send one. The State panel's flash
    says "this ran, just now"; this tab is the durable record of what was asked and what came
    back.

The conversation persists across requests: each one appends to the same accumulated history
instead of starting over, so the sliding window actually has something to manage past the first
exchange, dropping the oldest messages once the conversation outgrows its token budget rather than
never getting the chance to. The simulated desktop persists the same way, so a later request still
builds on wherever an earlier one left the focus.

## Configuration

Vite only exposes browser-side env vars prefixed `VITE_`. Copy `.env.example` to `.env` to override
the server or the model, then restart `npm run dev`:

| Variable | Default | Effect |
|---|---|---|
| `VITE_OLLAMA_HOST` | `http://localhost:11434` | which server answers |
| `VITE_OLLAMA_MODEL` | `qwen2.5:0.5b` | which model the provider declares |

## What is in here

| File | Contents |
|---|---|
| `src/simulated-desktop.ts` | same simulator as `examples/navigation`, duplicated rather than shared: each example reads on its own |
| `src/main.ts` | the wiring, one iteration at a time, rendered to the DOM instead of `console.log` |
| `src/style.css` | a small token system (colors, one signature "thinking" animation), scoped to this page: not the reusable, restylable component `ADR-AGENT-0018` explicitly defers |

## Consuming the published package instead

One line in `package.json`, once the package is on the registry:

```diff
-    "@a-world-felt/nathan-agent-core": "file:../.."
+    "@a-world-felt/nathan-agent-core": "^0.4.0-alpha"
```

The registry needs authentication even for reads. See "Installation" in the
[root README](../../README.md).

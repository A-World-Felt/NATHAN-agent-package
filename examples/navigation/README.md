# Navigation demo

An agent moves a **simulated** application from one page to another, on the request the design
documents use throughout: *"amène-moi aux réglages"*.

It consumes `@a-world-felt/nathan-agent-core` the way a real project does, through the package's
public entry point. The dependency is `file:../..`, so the import resolves through the real
`exports` map rather than reaching into `dist/`: if the entry points break, this demo breaks.

The agent's prompt and the simulated application are in French, because NATHAN's users are.

## Requirements

- **Node 22.19+**, or any Node that runs `.ts` files directly by stripping their types. That is
  what removes the build step: there is nothing to compile here.
- **[Ollama](https://ollama.com)** running locally, with the model pulled:

```bash
ollama serve
ollama pull qwen2.5:0.5b
```

The demo checks both before it starts and prints the command to run rather than a stack trace.

## Run it

```bash
npm install    # links the package from ../.. and builds it (its own `prepare` script)
npm start      # or: node src/main.ts
```

## What you should see

```
modèle    : qwen2.5:0.5b (sur http://localhost:11434)
page      : accueil
demande   : « amène-moi aux réglages »

--- itération 1 ---
appel : navigate({"page":"réglages"})
    La personne est maintenant sur la page « réglages ».

--- itération 2 ---
réponse : La personne est maintenant sur la page « réglages ».

=== résultat ===
réponse        : La personne est maintenant sur la page « réglages ».
outils appelés : navigate
stopReason     : completed
itérations     : 2
--- état du simulateur ---
page courante  : réglages
pages visitées : accueil -> réglages
```

Read it as one iteration per model call: the agent picks a tool, reads the result, and the run ends
when it asks for no more tools (`stopReason: completed`).

**A model is not deterministic**, so the trace varies: an extra `getCurrentPage`, a different
wording, sometimes a wrong page name answered by a tool error the agent then corrects. What must
hold is the last block: the simulator ends on `réglages`. That is the state the three tools share,
and the only proof the agent did something rather than said something.

## What is in here

| File | Contents |
|---|---|
| `src/simulated-app.ts` | the pages, the current page, and the three tools that read and write them |
| `src/main.ts` | the wiring, the loop driven one iteration at a time, and the output |

The tools are a **simulator, not mocks**: they are views onto one mutable state, so `navigate` then
`getCurrentPage` agree with each other. The agent cannot tell the application is not real, because
its whole world arrives through tool results.

## Configuration

| Variable | Default | Effect |
|---|---|---|
| `OLLAMA_HOST` | `http://localhost:11434` | which server answers |
| `OLLAMA_MODEL` | `qwen2.5:0.5b` | which model the provider declares |

```bash
OLLAMA_MODEL=qwen2.5:7b npm start
```

A bigger model navigates more reliably; `qwen2.5:0.5b` is the default because it is small enough to
pull in seconds.

## Consuming the published package instead

One line in `package.json`, once the package is on the registry:

```diff
-    "@a-world-felt/nathan-agent-core": "file:../.."
+    "@a-world-felt/nathan-agent-core": "^0.4.0-alpha"
```

The registry needs authentication even for reads. See "Installation" in the
[root README](../../README.md).

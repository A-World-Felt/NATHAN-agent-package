import type { Tool } from "@a-world-felt/nathan-agent-core";

/**
 * A simulated application, and the tools that are the agent's only way into it.
 *
 * This is a **simulator, not a set of mocks** (ADR-AGENT-0006): the three tools are views onto one
 * mutable state, so `navigate("reglages")` followed by `getCurrentPage()` answers "reglages". The
 * agent cannot tell the application is not real, because its whole world arrives through tool
 * results.
 *
 * The pages and every message a tool returns are in French: NATHAN's users are French-speaking,
 * and what the agent reads is the product's language, not the repository's.
 */

/** The pages of the simulated application, each with what it is for, as the model reads it. */
const PAGES: Record<string, string> = {
  accueil: "le point de départ, avec les projets récents",
  éditeur: "l'écriture du code, avec la lecture vocale",
  réglages: "la voix, la vitesse de lecture et les raccourcis",
  profil: "le compte et les préférences de la personne",
};

/** The live state the tools share. Read it after a run to see what the agent actually did. */
export type AppState = {
  /** The page the user is on. `navigate` writes it, `getCurrentPage` reads it. */
  current: string;
  /** Every page visited, in order, starting from the landing page. */
  visited: string[];
};

export type SimulatedApp = {
  state: AppState;
  tools: Tool[];
};

/**
 * A factory, never a shared instance: every call starts from a fresh state (ADR-AGENT-0006).
 * Two runs sharing one state would each start where the previous one stopped.
 */
export function createSimulatedApp(): SimulatedApp {
  const state: AppState = { current: "accueil", visited: ["accueil"] };

  const listPages: Tool = {
    name: "listPages",
    description: "Lister les pages de l'application et ce que chacune permet de faire.",
    schema: { type: "object", properties: {} },
    async execute() {
      const lines = Object.entries(PAGES).map(([name, purpose]) => `- ${name} : ${purpose}`);
      return { content: lines.join("\n"), isError: false };
    },
  };

  const getCurrentPage: Tool = {
    name: "getCurrentPage",
    description: "Donner la page sur laquelle la personne se trouve en ce moment.",
    schema: { type: "object", properties: {} },
    async execute() {
      return { content: `La personne est sur la page « ${state.current} ».`, isError: false };
    },
  };

  const navigate: Tool = {
    name: "navigate",
    description: "Amener la personne sur une page de l'application.",
    // The set of pages is closed, so the schema says so with an `enum` rather than leaving the
    // model to invent a name. A tool's schema is the only description the model gets: what it
    // omits, the model guesses.
    schema: {
      type: "object",
      properties: {
        page: { type: "string", description: "le nom de la page visée", enum: Object.keys(PAGES) },
      },
      required: ["page"],
    },
    async execute(args) {
      const asked = readPage(args);
      if (asked === "") {
        return { content: "Le paramètre « page » est manquant.", isError: true };
      }
      const page = findPage(asked);
      if (page === undefined) {
        // A tool that fails does not throw: it hands the failure back to the model, which can
        // then correct itself (safety rule, CLAUDE.md).
        return { content: `La page « ${asked} » n'existe pas. ${availablePages()}`, isError: true };
      }
      state.current = page;
      state.visited.push(page);
      return { content: `La personne est maintenant sur la page « ${page} ».`, isError: false };
    },
  };

  return { state, tools: [listPages, getCurrentPage, navigate] };
}

/** The model's arguments arrive parsed but untyped, so a tool narrows what it reads. */
function readPage(args: Record<string, unknown>): string {
  const page = args.page;
  if (typeof page !== "string") return "";
  return page.trim();
}

/**
 * The declared page matching what was asked, ignoring case and accents. A model dictating a page
 * name drops accents often enough that refusing "reglages" would measure the tokenizer rather than
 * the agent, and a real interface would be just as forgiving.
 */
function findPage(asked: string): string | undefined {
  const target = normalize(asked);
  return Object.keys(PAGES).find((page) => normalize(page) === target);
}

function normalize(name: string): string {
  return name.toLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

function availablePages(): string {
  return `Pages disponibles : ${Object.keys(PAGES).join(", ")}.`;
}

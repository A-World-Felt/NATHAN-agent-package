import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LANDING_INSTRUCTION,
  dropLandingInstruction,
} from "../../../dist/agent/index.js";
import type { Message } from "../../../dist/llm/index.js";

const SYSTEM: Message = { role: "system", content: "tu aides une personne a naviguer" };
const USER: Message = { role: "user", content: "amene-moi aux reglages" };
const INSTRUCTION: Message = { role: "user", content: DEFAULT_LANDING_INSTRUCTION };
const ANSWER: Message = { role: "assistant", content: "voici ce que j'ai" };

/** The history `land()` leaves behind: the directive, then the answer it forced. */
const LANDED: Message[] = [SYSTEM, USER, INSTRUCTION, ANSWER];

test("a run that completed keeps its history as it is", () => {
  const history = [SYSTEM, USER, ANSWER];
  assert.deepEqual(dropLandingInstruction(history, "completed"), history);
});

test("a run still going keeps its history as it is", () => {
  const history = [SYSTEM, USER, ANSWER];
  assert.deepEqual(dropLandingInstruction(history, undefined), history);
});

test("a run that landed on its budget loses the directive, and keeps the answer", () => {
  assert.deepEqual(dropLandingInstruction(LANDED, "budget"), [SYSTEM, USER, ANSWER]);
});

test("a run that landed because it was stuck loses it the same way", () => {
  assert.deepEqual(dropLandingInstruction(LANDED, "stuck"), [SYSTEM, USER, ANSWER]);
});

test("the history it is given is left untouched", () => {
  const before = structuredClone(LANDED);

  dropLandingInstruction(LANDED, "budget");

  assert.deepEqual(LANDED, before);
});

test("a history too short to hold a directive comes back whole", () => {
  assert.deepEqual(dropLandingInstruction([], "budget"), []);
  assert.deepEqual(dropLandingInstruction([ANSWER], "budget"), [ANSWER]);
});

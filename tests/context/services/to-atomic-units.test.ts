import { test } from "node:test";
import assert from "node:assert/strict";
import { toAtomicUnits } from "../../../dist/context/index.js";
import type { Message } from "../../../dist/llm/index.js";

const USER: Message = { role: "user", content: "amene-moi aux reglages" };
const CALL: Message = {
  role: "assistant",
  content: "",
  toolCalls: [{ id: "c1", name: "navigate", arguments: { page: "reglages" } }],
};
const RESULT: Message = { role: "tool", content: "page = reglages", toolCallId: "c1" };
const OTHER_RESULT: Message = { role: "tool", content: "page = accueil", toolCallId: "c2" };
const ANSWER: Message = { role: "assistant", content: "tu es dans les reglages" };

test("an empty history has no unit", () => {
  assert.deepEqual(toAtomicUnits([]), []);
});

test("a message that calls nothing is a unit of its own", () => {
  assert.deepEqual(toAtomicUnits([USER, ANSWER]), [[USER], [ANSWER]]);
});

test("a call and the result answering it form one unit", () => {
  assert.deepEqual(toAtomicUnits([USER, CALL, RESULT, ANSWER]), [[USER], [CALL, RESULT], [ANSWER]]);
});

test("two results answering the same call stay in that call's unit", () => {
  const twoCalls: Message = {
    role: "assistant",
    content: "",
    toolCalls: [
      { id: "c1", name: "navigate", arguments: { page: "reglages" } },
      { id: "c2", name: "navigate", arguments: { page: "accueil" } },
    ],
  };
  assert.deepEqual(toAtomicUnits([twoCalls, RESULT, OTHER_RESULT]), [
    [twoCalls, RESULT, OTHER_RESULT],
  ]);
});

test("a result whose call is not the open unit's opens a unit of its own", () => {
  assert.deepEqual(toAtomicUnits([CALL, OTHER_RESULT]), [[CALL], [OTHER_RESULT]]);
});

test("a result with no call before it is tolerated as its own unit", () => {
  assert.deepEqual(toAtomicUnits([RESULT, ANSWER]), [[RESULT], [ANSWER]]);
});

test("the history it is given is left untouched", () => {
  const history = [USER, CALL, RESULT];
  const before = structuredClone(history);

  const units = toAtomicUnits(history);
  units[0].push(ANSWER);

  assert.deepEqual(history, before);
});

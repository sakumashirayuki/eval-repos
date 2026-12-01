import assert from "node:assert/strict";
import { test } from "node:test";

import { validateSemanticResponses } from "../cases/order-errors/acceptance/semantic.mjs";

const valid = [
  { semantic: "missing-resource", code: "RESOURCE_NOT_FOUND", status: 404 },
  { semantic: "missing-resource", code: "RESOURCE_NOT_FOUND", status: 404 },
  { semantic: "invalid-input", code: "VALIDATION_INVALID", status: 400 },
  { semantic: "invalid-date", code: "VALIDATION_DATE", status: 400 },
  { semantic: "state-conflict", code: "STATE_CONFLICT", status: 409 },
];

test("semantic fixture accepts same semantic code and different semantic code", () => {
  assert.deepEqual(validateSemanticResponses(valid), []);
});

test("semantic fixture rejects same semantic with different codes", () => {
  const errors = validateSemanticResponses([
    { semantic: "missing-resource", code: "RESOURCE_NOT_FOUND", status: 404 },
    { semantic: "missing-resource", code: "ORDER_NOT_FOUND", status: 404 },
  ]);
  assert.ok(errors.some((error) => error.includes("同一语义")));
});

test("semantic fixture rejects different semantics sharing a code", () => {
  const errors = validateSemanticResponses([
    { semantic: "state-conflict", code: "CONFLICT", status: 409 },
    { semantic: "duplicate-registration", code: "CONFLICT", status: 409 },
  ]);
  assert.ok(errors.some((error) => error.includes("不同语义")));
});

test("semantic fixture rejects one code mapped to different statuses", () => {
  const errors = validateSemanticResponses([
    { semantic: "missing-resource", code: "RESOURCE_NOT_FOUND", status: 404 },
    { semantic: "missing-auth", code: "RESOURCE_NOT_FOUND", status: 401 },
  ]);
  assert.ok(errors.some((error) => error.includes("status")));
});

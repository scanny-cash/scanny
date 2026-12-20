import assert from "node:assert/strict";
import test from "node:test";
import { formatUsd } from "../dist/formatters.js";

test("formatUsd handles missing and non-finite values", () => {
  assert.equal(formatUsd(null), "N/A");
  assert.equal(formatUsd(undefined), "N/A");
  assert.equal(formatUsd(Number.NaN), "N/A");
});

test("formatUsd formats values by magnitude", () => {
  assert.equal(formatUsd(12.5), "$12.50");
  assert.equal(formatUsd(1_250), "$1.25K");
  assert.equal(formatUsd(2_000_000), "$2.00M");
  assert.equal(formatUsd(3_000_000_000), "$3.00B");
});

test("formatUsd puts the sign before the currency symbol", () => {
  assert.equal(formatUsd(-1_250), "-$1.25K");
});

import assert from "node:assert/strict";
import test from "node:test";
import { buildChartPolyline } from "../dist/CoinChart.js";

test("buildChartPolyline maps a single sample to the chart center", () => {
  assert.equal(buildChartPolyline([42]), "50.00,52.00");
});

test("buildChartPolyline scales a changing series across the chart", () => {
  assert.equal(
    buildChartPolyline([10, 20, 30]),
    "0.00,94.00 50.00,52.00 100.00,10.00",
  );
});

test("buildChartPolyline keeps flat series visible and skips non-finite values", () => {
  assert.equal(buildChartPolyline([7, Number.NaN, 7]), "0.00,52.00 100.00,52.00");
  assert.equal(buildChartPolyline([Number.NaN, Number.POSITIVE_INFINITY]), "");
});

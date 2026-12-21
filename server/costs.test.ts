// @vitest-environment node
import { describe, expect, it } from "vitest";
import { buildCostReport, DEFAULT_MODEL_RATES } from "./costs";

const base = { fromDay: "20261101", toDay: "20261130", fxUsdToKes: 130, fxAsOf: "2026-11-26", rates: DEFAULT_MODEL_RATES };

describe("buildCostReport", () => {
  it("counts unattributed tokens in a mixed deploy-day bucket as unpriced", () => {
    const report = buildCostReport(
      [{ day: "20261201", totalTokens: 60_000, modelUsage: { "gemini-4-hydrogen": { promptTokens: 8_000, outputTokens: 2_000 } } }],
      { ...base, days: 30 }
    );
    expect(report.totals.totalTokens).toBe(60_000);
    expect(report.totals.unpricedTokens).toBe(50_000);
  });

  it("scales monthly cost by days that have data, not the requested window", () => {
    const rows = Array.from({ length: 35 }, (_, i) => ({
      uid: "u1",
      day: `202611${String((i % 30) + 1).padStart(2, "0")}`,
      totalTokens: 1_000_000,
      modelUsage: { "gemini-4-hydrogen": { promptTokens: 1_000_000, outputTokens: 0 } },
    }));
    const r90 = buildCostReport(rows, { ...base, days: 90 });
    const r30 = buildCostReport(rows, { ...base, days: 30 });
    expect(r90.daysWithData).toBe(30);
    expect(r90.totals.monthlyCostPerActiveUserKes).toBeCloseTo(r30.totals.monthlyCostPerActiveUserKes);
  });
});

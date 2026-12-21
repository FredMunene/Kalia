// @vitest-environment node
import { describe, expect, it } from "vitest";
import { effectiveLimits, parseLimitOverride } from "./quota";
import { isAiPausedUpstream } from "./upstream";

const defaults = { requestsPerDay: 50, tokensPerDay: 200_000 };

describe("effectiveLimits", () => {
  it("uses defaults when there is no override or a field is empty", () => {
    expect(effectiveLimits(defaults, null)).toEqual({ ...defaults, blocked: false });
    expect(effectiveLimits(defaults, { requestsPerDay: null, tokensPerDay: 1_000_000 })).toEqual({
      requestsPerDay: 50, tokensPerDay: 1_000_000, blocked: false,
    });
  });
  it("honours 0 (unlimited) and blocking", () => {
    expect(effectiveLimits(defaults, { tokensPerDay: 0, blocked: true })).toEqual({ requestsPerDay: 50, tokensPerDay: 0, blocked: true });
  });
  it("ignores junk values", () => {
    expect(effectiveLimits(defaults, { requestsPerDay: -5, tokensPerDay: Number.NaN })).toEqual({ ...defaults, blocked: false });
  });
});

describe("parseLimitOverride", () => {
  it("accepts numbers, empties and strings of digits", () => {
    expect(parseLimitOverride({ requestsPerDay: "20", tokensPerDay: "", blocked: true, note: "abuse" })).toEqual({
      requestsPerDay: 20, tokensPerDay: null, blocked: true, note: "abuse",
    });
  });
  it("rejects negative, fractional and huge values", () => {
    for (const bad of [-1, 1.5, 5e9, "abc"]) expect(() => parseLimitOverride({ requestsPerDay: bad })).toThrow();
  });
});

describe("isAiPausedUpstream", () => {
  it("recognises billing and spend-cap stops", () => {
    expect(isAiPausedUpstream("403 PERMISSION_DENIED: BILLING_DISABLED for project")).toBe(true);
    expect(isAiPausedUpstream("Service paused by spend cap enforcement")).toBe(true);
    expect(isAiPausedUpstream("CONSUMER_SUSPENDED")).toBe(true);
    expect(
      isAiPausedUpstream(
        '{"error":{"code":402,"message":"Your prepayment credits are depleted. Please go to AI Studio","status":"RESOURCE_EXHAUSTED"}}'
      )
    ).toBe(true);
  });
  it("does not misread ordinary model errors", () => {
    expect(isAiPausedUpstream("Invalid thinking budget: must be between 0 and 24576")).toBe(false);
    expect(isAiPausedUpstream("429 RESOURCE_EXHAUSTED")).toBe(false);
  });
});

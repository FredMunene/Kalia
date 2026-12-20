/** Upstream errors that mean "Gemini is stopped for this project" (spend cap, billing, suspended key). */
export function isAiPausedUpstream(raw: string): boolean {
  return /spend[ _-]?cap|BILLING_DISABLED|billing (?:is )?(?:not enabled|disabled)|billing account|CONSUMER_SUSPENDED|API_KEY_SERVICE_BLOCKED|has been suspended/i.test(raw);
}

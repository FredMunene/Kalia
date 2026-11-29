import { postJson } from "../utils/safeFetch";

/** Single-use, short-lived code the extension exchanges for its own session. */
export function startExtensionPairing(): Promise<{ code: string; expiresAt: string }> {
  return postJson("/api/extension/pair/start", {});
}

/** Signs out every session for this account (web app and extension). */
export function revokeAllSessions(): Promise<{ ok: boolean }> {
  return postJson("/api/account/revoke-sessions", {});
}

/** Permanently deletes the account and all CareerJogger data (not the user's Drive files). */
export function deleteAccount(): Promise<{ ok: boolean }> {
  return postJson("/api/account/delete", {});
}

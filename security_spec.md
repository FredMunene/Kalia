# CareerJogger Security Specification

Tests: `bun run test:rules` (Firestore emulator, `tests/rules/firestore.rules.spec.ts`) and `bun run test` (server and extension unit tests).

## 1. Data invariants (Firestore rules)
1. **Default deny.** Unmatched paths are denied. `usageDaily` and `extensionPairings` are server-only (Admin SDK).
2. **Owner isolation.** `/users/{uid}` and its subcollections (`facts`, `applications`, `savedQAs`, `generatedDocs`) require `request.auth.uid == uid` and a verified email. List queries must filter on `ownerId == uid`.
3. **Strict schemas.** Every create and update enforces allowlisted keys (`hasAll` + `hasOnly`) and size bounds. Saved Q&As are one document each, so every item is validated within the 1,000-expression rule budget.
4. **Immutable identity and time.** `uid`, `ownerId`, `id` and `createdAt` never change. `createdAt == request.time` on create, and `updatedAt == request.time` on every update.
5. **No self-assigned roles.** Admin is the `admin` custom claim (granted by `scripts/set-admin.ts`). No email address is trusted by the rules.
6. **Trusted usage telemetry.** Token counters in `userStats` are written only by the server. Clients may create their record with zero usage and update activity flags. Admins can read but not modify.
7. **Server-side account deletion.** Clients cannot delete `/users/{uid}`; `/api/account/delete` removes all data after a recent re-authentication.

## 2. API invariants (server.ts)
- Every AI route verifies the Firebase ID token **with revocation check** and a verified email. It applies a per-user per-minute limit and a daily request and token quota (Firestore), and records usage on the server.
- CORS allows only the app origin and the configured extension IDs.
- `parse-job-url` fetches only public addresses: private, loopback, link-local and metadata IPs are blocked, every redirect is re-validated, and size and time are capped.
- Untrusted page, form and document text is wrapped in `<untrusted_*>` delimiters with a "data, not instructions" rule.
- Raw upstream errors are never returned to clients.

## 3. Extension invariants
- Distributed only via the Chrome Web Store. API origin and Firebase project are fixed at build time.
- No content script is registered. Page code is injected only into the active tab after the user opens the side panel, and per-site access is requested at runtime.
- The web app talks to the extension only through `externally_connectable` (app origin only). It sends a single-use, 5-minute pairing code, never credentials. The extension exchanges the code for its own revocable Firebase session (`ext` claim).
- No user data is bundled. Fetched data lives in `chrome.storage.session`, which is cleared when the browser closes.
- Drafted answers are shown for review and inserted only on click. Writes use client-generated IDs with create-only preconditions, so retries never duplicate.

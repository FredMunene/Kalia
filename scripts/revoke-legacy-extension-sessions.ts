/**
 * One-off migration: v2.x extensions received the user's web refresh token via
 * window.postMessage, which any page could read. Revoke refresh tokens for every
 * user who connected that extension before the cut-over date.
 *   bunx tsx scripts/revoke-legacy-extension-sessions.ts 2026-12-01T00:00:00Z [--dry-run]
 */
import fs from "fs";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";

const [cutoverRaw, flag] = process.argv.slice(2);
const cutover = new Date(cutoverRaw || "");
if (Number.isNaN(cutover.getTime())) {
  console.error("Usage: tsx scripts/revoke-legacy-extension-sessions.ts <ISO cut-over date> [--dry-run]");
  process.exit(1);
}
const cfg = JSON.parse(fs.readFileSync("firebase-applet-config.json", "utf8"));
const app = initializeApp({ projectId: cfg.projectId });
const db = cfg.firestoreDatabaseId ? getFirestore(app, cfg.firestoreDatabaseId) : getFirestore(app);
const auth = getAuth(app);

const snap = await db.collection("users").where("extensionConnectedAt", ">", "").get();
let count = 0;
for (const doc of snap.docs) {
  const connectedAt = new Date(String(doc.get("extensionConnectedAt")));
  if (Number.isNaN(connectedAt.getTime()) || connectedAt >= cutover) continue;
  count++;
  if (flag === "--dry-run") {
    console.log(`would revoke ${doc.id}`);
  } else {
    await auth.revokeRefreshTokens(doc.id).catch((e) => console.error(`failed ${doc.id}:`, e.message));
  }
}
console.log(`${flag === "--dry-run" ? "Would revoke" : "Revoked"} sessions for ${count} user(s).`);

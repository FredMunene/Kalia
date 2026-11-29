/**
 * Grants or revokes the `admin` custom claim (replaces the hard-coded admin email).
 *   bunx tsx scripts/set-admin.ts user@example.com          # grant
 *   bunx tsx scripts/set-admin.ts user@example.com --revoke # revoke
 * Needs Application Default Credentials for the Firebase project
 * (gcloud auth application-default login, or GOOGLE_APPLICATION_CREDENTIALS).
 * The user must sign out and in again (or wait up to 1 hour) for the claim to apply.
 */
import fs from "fs";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

const [email, flag] = process.argv.slice(2);
if (!email) {
  console.error("Usage: tsx scripts/set-admin.ts <email> [--revoke]");
  process.exit(1);
}
const { projectId } = JSON.parse(fs.readFileSync("firebase-applet-config.json", "utf8"));
initializeApp({ projectId });
const auth = getAuth();
const user = await auth.getUserByEmail(email);
if (!user.emailVerified) {
  console.error(`${email} has not verified their email; refusing to grant admin.`);
  process.exit(1);
}
const claims = { ...(user.customClaims || {}) } as Record<string, unknown>;
if (flag === "--revoke") delete claims.admin;
else claims.admin = true;
await auth.setCustomUserClaims(user.uid, claims);
console.log(`${flag === "--revoke" ? "Revoked" : "Granted"} admin for ${email} (${user.uid}).`);

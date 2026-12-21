import crypto from "crypto";
import type { Auth } from "firebase-admin/auth";
import type { Firestore } from "firebase-admin/firestore";
import { FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpError } from "./auth";

export function hashPairingCode(code: string): string {
  return crypto.createHash("sha256").update(code, "utf8").digest("hex");
}

export function newPairingCode(): string {
  // 160 bits, URL-safe; shown to the user only as a fallback for manual entry.
  return crypto.randomBytes(20).toString("base64url");
}

export class AccountService {
  constructor(
    private readonly db: Firestore,
    private readonly auth: Auth,
    private readonly pairingTtlMs: number
  ) {}

  /** Web app (signed in) asks for a single-use code to hand to the extension. */
  async startPairing(uid: string, email?: string): Promise<{ code: string; expiresAt: string }> {
    const code = newPairingCode();
    const expiresAt = new Date(Date.now() + this.pairingTtlMs);
    await this.db.collection("extensionPairings").doc(hashPairingCode(code)).create({
      uid,
      email: email || "",
      createdAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromDate(expiresAt),
    });
    return { code, expiresAt: expiresAt.toISOString() };
  }

  /**
   * Extension exchanges the code for a Firebase custom token (claim ext=true).
   * The code is consumed atomically; reuse, expiry, and unknown codes all fail
   * with the same message so codes cannot be probed.
   */
  async completePairing(code: string): Promise<{ customToken: string; email: string }> {
    if (typeof code !== "string" || code.length < 20 || code.length > 64) {
      throw new HttpError(400, "That connection code is invalid or expired.", "PAIRING_INVALID");
    }
    const ref = this.db.collection("extensionPairings").doc(hashPairingCode(code));
    const claimed = await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const data = snap.data() as { uid: string; email: string; expiresAt: Timestamp };
      tx.delete(ref);
      if (data.expiresAt.toMillis() < Date.now()) return null;
      return data;
    });
    if (!claimed) {
      throw new HttpError(400, "That connection code is invalid or expired.", "PAIRING_INVALID");
    }
    const user = await this.auth.getUser(claimed.uid);
    if (user.disabled) {
      throw new HttpError(403, "This account is disabled.", "ACCOUNT_DISABLED");
    }
    const customToken = await this.auth.createCustomToken(claimed.uid, { ext: true });
    await this.db
      .collection("users")
      .doc(claimed.uid)
      // update (not set/merge): never create a partial workspace document.
      .update({ extensionConnectedAt: new Date().toISOString(), updatedAt: FieldValue.serverTimestamp() })
      .catch(() => undefined);
    return { customToken, email: user.email || claimed.email };
  }

  /**
   * Revokes every refresh token for the user (web app and extension).
   * ID tokens already issued stay valid for Firestore for up to 1 hour; the
   * API rejects them immediately because it verifies with checkRevoked.
   */
  async revokeSessions(uid: string): Promise<void> {
    await this.auth.revokeRefreshTokens(uid);
    await this.deletePairings(uid);
  }

  private async deletePairings(uid: string) {
    const pending = await this.db.collection("extensionPairings").where("uid", "==", uid).get();
    if (pending.empty) return;
    const batch = this.db.batch();
    pending.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }

  /** Deletes all CareerJogger data for the user and the Firebase account itself. */
  async deleteAccount(uid: string): Promise<void> {
    await this.auth.revokeRefreshTokens(uid).catch(() => undefined);
    await this.db.recursiveDelete(this.db.collection("users").doc(uid));
    await this.db.collection("userStats").doc(uid).delete();
    const usage = await this.db.collection("usageDaily").where("uid", "==", uid).get();
    if (!usage.empty) {
      const writer = this.db.bulkWriter();
      usage.docs.forEach((d) => writer.delete(d.ref));
      await writer.close();
    }
    await this.deletePairings(uid);
    await this.db.collection("admins").doc(uid).delete().catch(() => undefined);
    await this.db.collection("userLimits").doc(uid).delete().catch(() => undefined);
    await this.auth.deleteUser(uid);
  }
}

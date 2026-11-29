import type express from "express";
import type { Auth, DecodedIdToken } from "firebase-admin/auth";
import type { AppCheck } from "firebase-admin/app-check";

export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code = "ERROR") {
    super(message);
    this.name = "HttpError";
  }
}

export interface CallerIdentity {
  uid: string;
  email?: string;
  displayName?: string;
  isExtension: boolean;
  authTime: number;
  token: DecodedIdToken;
}

export interface AuthDeps {
  auth: Auth;
  appCheck?: AppCheck;
  enforceAppCheck: boolean;
}

export async function verifyCaller(req: express.Request, deps: AuthDeps): Promise<CallerIdentity> {
  const header = req.headers.authorization || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    throw new HttpError(401, "Sign in with your Google account to use AI features.", "AUTH_REQUIRED");
  }

  let decoded: DecodedIdToken;
  try {
    // checkRevoked: tokens issued before "Disconnect" / account deletion are rejected.
    decoded = await deps.auth.verifyIdToken(match[1], true);
  } catch {
    throw new HttpError(401, "Session expired. Sign in again and retry.", "AUTH_INVALID");
  }

  if (decoded.email_verified !== true) {
    throw new HttpError(403, "Your Google account email must be verified.", "EMAIL_UNVERIFIED");
  }

  const isExtension = decoded.ext === true;

  // App Check protects the web app's calls. Extension sessions are created only
  // through the authenticated pairing flow and are bounded by per-user quotas.
  if (deps.appCheck && !isExtension) {
    const appCheckToken = req.header("X-Firebase-AppCheck");
    if (appCheckToken) {
      try {
        await deps.appCheck.verifyToken(appCheckToken);
      } catch {
        throw new HttpError(401, "App verification failed. Reload the page and retry.", "APP_CHECK_INVALID");
      }
    } else if (deps.enforceAppCheck) {
      throw new HttpError(401, "App verification required. Reload the page and retry.", "APP_CHECK_REQUIRED");
    }
  }

  return {
    uid: decoded.uid,
    email: decoded.email,
    displayName: typeof decoded.name === "string" ? decoded.name : undefined,
    isExtension,
    authTime: Number(decoded.auth_time || 0),
    token: decoded,
  };
}

/** Compare dotted versions ("2.1.0" >= "2.0.10"). */
export function versionAtLeast(version: string, minimum: string): boolean {
  const a = version.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const b = minimum.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
}

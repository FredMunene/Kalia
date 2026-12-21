import { initializeApp, getApps, getApp } from "firebase/app";
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  reauthenticateWithPopup,
  signInWithPopup,
  User,
} from "firebase/auth";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  getFirestore,
  type Firestore,
} from "firebase/firestore";
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  getToken as getAppCheckToken,
  type AppCheck,
} from "firebase/app-check";
import firebaseConfig from "../../firebase-applet-config.json";

export const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
export const auth = getAuth(app);

function createDb(): Firestore {
  try {
    // Offline persistence: writes made while offline survive a tab close and
    // sync when the connection returns.
    return initializeFirestore(
      app,
      { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) },
      firebaseConfig.firestoreDatabaseId
    );
  } catch {
    return getFirestore(app, firebaseConfig.firestoreDatabaseId);
  }
}
export const db = createDb();

// ---------------------------------------------------------------------------
// App Check (enabled when a reCAPTCHA Enterprise site key is configured)
// ---------------------------------------------------------------------------
const recaptchaSiteKey =
  (import.meta.env.VITE_RECAPTCHA_SITE_KEY as string | undefined) || firebaseConfig.recaptchaSiteKey || "";
let appCheck: AppCheck | null = null;
if (recaptchaSiteKey && typeof window !== "undefined") {
  try {
    appCheck = initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(recaptchaSiteKey),
      isTokenAutoRefreshEnabled: true,
    });
  } catch (err) {
    console.warn("App Check initialization failed:", err);
  }
}

export async function getAppCheckHeader(): Promise<Record<string, string>> {
  if (!appCheck) return {};
  try {
    const { token } = await getAppCheckToken(appCheck, false);
    return { "X-Firebase-AppCheck": token };
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------
// Google Workspace scopes
// ---------------------------------------------------------------------------
// drive.file only: per-file access to files the user creates with CareerJogger
// or picks in the Google Picker. It also covers the Docs and Sheets APIs for
// those files, so no sensitive scope (and no OAuth verification) is needed.
export const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/drive.file"];

const provider = new GoogleAuthProvider();
GOOGLE_SCOPES.forEach((s) => provider.addScope(s));

interface CachedToken {
  token: string;
  expiresAt: number;
}

// Kept in memory only (never localStorage) to limit exposure to XSS.
let cachedAccessToken: CachedToken | null = null;
const tokenListeners = new Set<(token: string | null) => void>();

function setAccessToken(token: string | null, expiresInSeconds = 3600) {
  cachedAccessToken = token ? { token, expiresAt: Date.now() + (expiresInSeconds - 120) * 1000 } : null;
  tokenListeners.forEach((fn) => fn(token));
}

export function onAccessTokenChange(fn: (token: string | null) => void): () => void {
  tokenListeners.add(fn);
  return () => tokenListeners.delete(fn);
}

/** Returns a Google access token that is still valid, or null. */
export const getAccessToken = (): string | null => {
  if (!cachedAccessToken) return null;
  if (Date.now() >= cachedAccessToken.expiresAt) {
    setAccessToken(null);
    return null;
  }
  return cachedAccessToken.token;
};

export const isAdminUser = async (user: User | null): Promise<boolean> => {
  if (!user || !user.emailVerified) return false;
  try {
    const result = await user.getIdTokenResult();
    return result.claims.admin === true;
  } catch {
    return false;
  }
};

export const initAuth = (onUserReady: (user: User) => void, onSignedOut: () => void) => {
  return onAuthStateChanged(auth, (user: User | null) => {
    if (user) {
      onUserReady(user);
    } else {
      setAccessToken(null);
      onSignedOut();
    }
  });
};

export const googleSignIn = async (): Promise<{ user: User; accessToken: string } | null> => {
  const result = await signInWithPopup(auth, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (!credential?.accessToken) {
    throw new Error("Failed to obtain Google Workspace access token.");
  }
  setAccessToken(credential.accessToken);
  return { user: result.user, accessToken: credential.accessToken };
};

// ---------------------------------------------------------------------------
// Silent-ish token refresh via Google Identity Services token client
// ---------------------------------------------------------------------------
interface GisTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrides?: { prompt?: string; login_hint?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (cfg: {
            client_id: string;
            scope: string;
            callback: (resp: GisTokenResponse) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => GisTokenClient;
        };
      };
    };
  }
}

let gisLoader: Promise<void> | null = null;
function loadGis(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gisLoader) return gisLoader;
  gisLoader = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoader = null;
      reject(new Error("Could not load Google sign-in. Check your connection and retry."));
    };
    document.head.appendChild(script);
  });
  return gisLoader;
}

/**
 * Get a Google access token, prompting only when Google needs consent.
 * Must be called from a user gesture (it may open a Google popup).
 * Falls back to Firebase re-authentication if no OAuth client id is configured.
 */
export async function requestGoogleAccess(): Promise<string> {
  const existing = getAccessToken();
  if (existing) return existing;

  const user = auth.currentUser;
  const clientId = (firebaseConfig as { oAuthClientId?: string }).oAuthClientId;
  if (!clientId) {
    if (!user) throw new Error("Sign in first.");
    const result = await reauthenticateWithPopup(user, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) throw new Error("Google did not return an access token.");
    setAccessToken(credential.accessToken);
    return credential.accessToken;
  }

  await loadGis();
  return new Promise<string>((resolve, reject) => {
    const client = window.google!.accounts!.oauth2!.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_SCOPES.join(" "),
      callback: (resp) => {
        if (resp.error || !resp.access_token) {
          reject(new Error(resp.error_description || "Google access was not granted."));
          return;
        }
        setAccessToken(resp.access_token, Number(resp.expires_in || 3600));
        resolve(resp.access_token);
      },
      error_callback: (err) => reject(new Error(err.message || "Google access popup was closed.")),
    });
    client.requestAccessToken({ prompt: "", login_hint: user?.email || undefined });
  });
}

export const getFirebaseIdToken = async (): Promise<string | null> => {
  if (!auth.currentUser) return null;
  try {
    return await auth.currentUser.getIdToken();
  } catch {
    return null;
  }
};

/** Re-authenticate (needed before sensitive operations such as account deletion). */
export async function reauthenticate(): Promise<void> {
  if (!auth.currentUser) throw new Error("Sign in first.");
  const result = await reauthenticateWithPopup(auth.currentUser, provider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  if (credential?.accessToken) setAccessToken(credential.accessToken);
  await result.user.getIdToken(true);
}

export const clearAccessToken = () => setAccessToken(null);

export const logout = async () => {
  await auth.signOut();
  setAccessToken(null);
};

/** Plain-language message for Firebase sign-in errors shown on the page. */
export function signInErrorMessage(err: unknown, fallback = "Google sign-in was cancelled or failed. Please try again."): string {
  const code = (err as { code?: string } | null)?.code || "";
  if (code === "auth/popup-blocked") {
    return "Your browser blocked the Google sign-in window. Allow pop-ups for this site (icon at the right of the address bar), then click Sign in again.";
  }
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
    return "The Google sign-in window was closed before finishing. Click Sign in to try again.";
  }
  if (code === "auth/network-request-failed") {
    return "Couldn't reach Google. Check your connection and try again.";
  }
  return err instanceof Error && !/^Firebase: Error \(auth\//.test(err.message) ? err.message : fallback;
}

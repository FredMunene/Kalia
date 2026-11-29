import { startExtensionPairing } from "./accountApi";

/**
 * Web app → extension messaging over Chrome's `externally_connectable`.
 * Only pages on the origin(s) listed in the extension manifest can reach it,
 * and no other page or extension can read these messages (unlike
 * window.postMessage). No credentials are ever sent: the extension receives a
 * single-use pairing code and exchanges it with the API for its own session.
 */

export const EXTENSION_ID = (import.meta.env.VITE_EXTENSION_ID as string | undefined) || "";
export const EXTENSION_STORE_URL =
  (import.meta.env.VITE_EXTENSION_STORE_URL as string | undefined) ||
  (EXTENSION_ID ? `https://chromewebstore.google.com/detail/${EXTENSION_ID}` : "");

export interface ExtensionStatus {
  installed: boolean;
  version?: string;
  connectedEmail?: string;
}

type ChromeRuntime = {
  sendMessage: (extensionId: string, message: unknown, callback: (response: unknown) => void) => void;
  lastError?: { message?: string };
};

function runtime(): ChromeRuntime | null {
  const chromeObj = (window as unknown as { chrome?: { runtime?: ChromeRuntime } }).chrome;
  return chromeObj?.runtime?.sendMessage ? chromeObj.runtime : null;
}

function send<T>(message: Record<string, unknown>, timeoutMs = 4000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const rt = runtime();
    if (!EXTENSION_ID || !rt) {
      reject(new Error("The CareerJogger extension is not installed in this browser."));
      return;
    }
    const timer = setTimeout(() => reject(new Error("The extension did not respond.")), timeoutMs);
    try {
      rt.sendMessage(EXTENSION_ID, message, (response) => {
        clearTimeout(timer);
        if (rt.lastError) {
          reject(new Error("The CareerJogger extension is not installed in this browser."));
          return;
        }
        resolve(response as T);
      });
    } catch {
      clearTimeout(timer);
      reject(new Error("The CareerJogger extension is not installed in this browser."));
    }
  });
}

export async function getExtensionStatus(): Promise<ExtensionStatus> {
  try {
    const res = await send<{ ok?: boolean; version?: string; email?: string }>({ type: "CJ_STATUS" }, 1500);
    return { installed: Boolean(res?.ok), version: res?.version, connectedEmail: res?.email || undefined };
  } catch {
    return { installed: false };
  }
}

/** Pairs the installed extension with the signed-in account. */
export async function connectExtension(): Promise<{ email: string }> {
  const { code } = await startExtensionPairing();
  const res = await send<{ ok: boolean; email?: string; error?: string }>({ type: "CJ_PAIR", code }, 15000);
  if (!res?.ok) throw new Error(res?.error || "The extension could not complete pairing.");
  return { email: res.email || "" };
}

/** Wipes the extension's session and cached data (it keeps no copy of your data afterwards). */
export async function disconnectExtension(): Promise<void> {
  await send({ type: "CJ_DISCONNECT" }, 3000);
}

/** Fallback when messaging is unavailable: a code the user pastes into the extension. */
export async function createManualPairingCode(): Promise<{ code: string; expiresAt: string }> {
  return startExtensionPairing();
}

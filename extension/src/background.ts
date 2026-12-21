/**
 * Service worker: owns the extension's own Firebase session and performs all
 * network calls, so work continues even if the side panel closes.
 *
 * Trust boundaries
 *  - The web app reaches this worker only via `externally_connectable`
 *    (manifest-restricted to CONFIG.appOrigin, re-checked below). It can only
 *    ask for status, hand over a single-use pairing code, or disconnect.
 *  - The side panel (an extension page) uses chrome.runtime.sendMessage;
 *    messages from anything else are ignored.
 *  - API base URL and Firebase project come from build-time CONFIG only.
 */
import { CONFIG, DOC_PATH_PREFIX, FIRESTORE_ROOT, GOOGLE_SCOPES } from "./config";
import { decodeFields, encodeFields, ownerQuery, type FsDocument } from "./lib/firestore";

interface StoredAuth {
  uid: string;
  email: string;
  refreshToken: string;
}

interface IdTokenCache {
  idToken: string;
  expiresAt: number;
}

class NeedsReconnectError extends Error {
  readonly needsReconnect = true;
}

// --------------------------------------------------------------- side panel
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
});

// --------------------------------------------------------------- session
async function getAuth(): Promise<StoredAuth | null> {
  const { cj_auth } = await chrome.storage.local.get("cj_auth");
  return (cj_auth as StoredAuth | undefined) || null;
}

async function wipeSession() {
  await chrome.storage.local.remove(["cj_auth", "cj_hidden_jobs"]);
  await chrome.storage.session.clear();
}

/** Reads the user id (sub) from a Firebase ID token issued by Google; no signature check needed here. */
function uidFromIdToken(idToken: string | undefined): string {
  try {
    const payload = idToken?.split(".")[1];
    if (!payload) return "";
    const json = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "=")));
    const sub = typeof json.sub === "string" ? json.sub : typeof json.user_id === "string" ? json.user_id : "";
    return /^[A-Za-z0-9_-]{1,128}$/.test(sub) ? sub : "";
  } catch {
    return "";
  }
}

async function signInWithCustomToken(customToken: string, email: string): Promise<StoredAuth> {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(CONFIG.firebaseApiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    }
  );
  const data = (await res.json().catch(() => ({}))) as {
    idToken?: string;
    refreshToken?: string;
    expiresIn?: string;
    localId?: string;
    error?: { message?: string };
  };
  // signInWithCustomToken does not return localId; the uid is the ID token's subject.
  const uid = data.localId || uidFromIdToken(data.idToken);
  if (!res.ok || !data.idToken || !data.refreshToken || !uid) {
    const reason = data.error?.message ? ` (${String(data.error.message).slice(0, 120)})` : ` (HTTP ${res.status})`;
    console.warn("[CareerJogger] signInWithCustomToken failed:", res.status, data.error);
    throw new Error(`Sign-in failed${reason}. Create a new connection code and try again.`);
  }
  const auth: StoredAuth = { uid, email, refreshToken: data.refreshToken };
  await chrome.storage.session.clear();
  await chrome.storage.local.set({ cj_auth: auth });
  await chrome.storage.session.set({
    cj_id: { idToken: data.idToken, expiresAt: Date.now() + (Number(data.expiresIn || 3600) - 300) * 1000 } as IdTokenCache,
  });
  return auth;
}

async function pair(code: string): Promise<{ email: string }> {
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{20,64}$/.test(code.trim())) {
    throw new Error("That connection code is invalid.");
  }
  const res = await fetch(`${CONFIG.apiBaseUrl}/api/extension/pair/complete`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CJ-Extension-Version": CONFIG.version },
    body: JSON.stringify({ code: code.trim() }),
  });
  const data = (await res.json().catch(() => ({}))) as { customToken?: string; email?: string; error?: string };
  if (!res.ok || !data.customToken) throw new Error(data.error || "Pairing failed.");
  const auth = await signInWithCustomToken(data.customToken, data.email || "");
  return { email: auth.email };
}

let refreshInFlight: Promise<string> | null = null;

/** Returns a valid ID token, refreshing only when close to expiry. */
async function getIdToken(force = false): Promise<string> {
  const auth = await getAuth();
  if (!auth) throw new NeedsReconnectError("Connect CareerJogger to your account first.");
  if (!force) {
    const { cj_id } = await chrome.storage.session.get("cj_id");
    const cached = cj_id as IdTokenCache | undefined;
    if (cached && cached.expiresAt > Date.now()) return cached.idToken;
  }
  if (refreshInFlight) return refreshInFlight;
  refreshInFlight = (async () => {
    const res = await fetch(`https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(CONFIG.firebaseApiKey)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(auth.refreshToken)}`,
    });
    const data = (await res.json().catch(() => ({}))) as {
      id_token?: string;
      refresh_token?: string;
      expires_in?: string;
    };
    if (!res.ok || !data.id_token) {
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        // Revoked ("Sign out everywhere"), deleted or disabled account.
        await wipeSession();
        throw new NeedsReconnectError("Your CareerJogger session ended. Connect the extension again.");
      }
      throw new Error("Couldn't reach CareerJogger. Check your connection and retry.");
    }
    if (data.refresh_token && data.refresh_token !== auth.refreshToken) {
      await chrome.storage.local.set({ cj_auth: { ...auth, refreshToken: data.refresh_token } });
    }
    await chrome.storage.session.set({
      cj_id: { idToken: data.id_token, expiresAt: Date.now() + (Number(data.expires_in || 3600) - 300) * 1000 },
    });
    return data.id_token;
  })().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function authedFetch(url: string, init: RequestInit = {}, retried = false): Promise<Response> {
  const token = await getIdToken(retried);
  // The version header is only for our own API: Google APIs (Firestore, Sheets)
  // reject unknown headers in the CORS preflight, which surfaces as "Failed to fetch".
  const ownApi = url.startsWith(CONFIG.apiBaseUrl);
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init.headers || {}),
      Authorization: `Bearer ${token}`,
      ...(ownApi ? { "X-CJ-Extension-Version": CONFIG.version } : {}),
    },
  });
  if (res.status === 401 && !retried) return authedFetch(url, init, true);
  if (res.status === 426) throw new Error("Please update the CareerJogger extension (chrome://extensions → Update).");
  return res;
}

async function apiPost<T>(path: string, body: unknown): Promise<T> {
  const res = await authedFetch(`${CONFIG.apiBaseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
  return data;
}

// --------------------------------------------------------------- Firestore
async function listOwned(collection: string, uid: string, max = 1000): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let cursor: string | undefined;
  const pageSize = 300;
  while (out.length < max) {
    const res = await authedFetch(`${FIRESTORE_ROOT}/users/${uid}:runQuery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ownerQuery(collection, uid, pageSize, cursor)),
    });
    if (!res.ok) throw new Error(`Couldn't load your ${collection} (${res.status}).`);
    const rows = (await res.json()) as Array<{ document?: FsDocument }>;
    const docs = rows.map((r) => r.document).filter((d): d is FsDocument => Boolean(d));
    docs.forEach((d) => out.push(decodeFields(d.fields || {})));
    if (docs.length < pageSize) break;
    cursor = docs[docs.length - 1].name;
  }
  return out;
}

async function loadWorkspace() {
  const auth = await getAuth();
  if (!auth) throw new NeedsReconnectError("Connect CareerJogger to your account first.");
  const userRes = await authedFetch(`${FIRESTORE_ROOT}/users/${auth.uid}`);
  if (!userRes.ok) throw new Error(`Couldn't load your profile (${userRes.status}).`);
  const user = decodeFields(((await userRes.json()) as FsDocument).fields || {});
  const [facts, apps, docs] = await Promise.all([
    listOwned("facts", auth.uid),
    listOwned("applications", auth.uid),
    listOwned("generatedDocs", auth.uid),
  ]);
  const workspace = {
    email: auth.email,
    profile: user.profile || {},
    masterCv: user.masterCv || null,
    sheetConfig: user.sheetConfig || null,
    facts,
    apps,
    docs,
    loadedAt: new Date().toISOString(),
  };
  // Session storage lives in memory and is cleared when the browser closes.
  await chrome.storage.session.set({ cj_workspace: workspace });
  return workspace;
}

interface LogInput {
  id: string;
  company: string;
  role: string;
  notes: string;
  url: string;
  cvVersion: string;
  /** Saved job advert text ("Save this job"); stored with the application. */
  jobDescription?: string;
  /** Advert URL when it differs from the apply page. */
  jobUrl?: string;
  /**
   * "draft": record the job before applying (Tailor CV), status Not Applied.
   * "submit" (default): log a submitted application; if `existing` is set the
   * record made by Tailor CV is marked Submitted instead of creating another.
   */
  mode?: "draft" | "submit";
  existing?: boolean;
  /** CV / cover letter attached to the form, recorded on the application. */
  attached?: { cv?: AttachedFile; cover?: AttachedFile };
}

interface AttachedFile {
  name: string;
  fileId: string;
  url: string;
}

const DRIVE_ID = /^[A-Za-z0-9_-]{10,200}$/;
const DRIVE_URL = /^https:\/\/(docs|drive)\.google\.com\//;

/** cvDocId/cvDocUrl/coverDoc* fields for the files that were attached. */
function attachmentFields(attached: LogInput["attached"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [kind, prefix] of [["cv", "cvDoc"], ["cover", "coverDoc"]] as const) {
    const f = attached?.[kind];
    if (f && typeof f.fileId === "string" && DRIVE_ID.test(f.fileId) && typeof f.url === "string" && DRIVE_URL.test(f.url)) {
      out[`${prefix}Id`] = f.fileId;
      out[`${prefix}Url`] = f.url.slice(0, 1000);
    }
  }
  return out;
}

/** Stores a job description on an application that already exists. */
async function saveJobDescription(input: { id: string; jobDescription: string }) {
  const auth = await getAuth();
  if (!auth) throw new NeedsReconnectError("Connect CareerJogger to your account first.");
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(input.id) || typeof input.jobDescription !== "string") throw new Error("Invalid request.");
  const res = await authedFetch(`${FIRESTORE_ROOT}:commit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      writes: [
        {
          update: {
            name: `${DOC_PATH_PREFIX}/users/${auth.uid}/applications/${input.id}`,
            fields: encodeFields({ jobDescription: input.jobDescription.slice(0, 20000) }),
          },
          updateMask: { fieldPaths: ["jobDescription"] },
          currentDocument: { exists: true },
          updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
        },
      ],
    }),
  });
  if (!res.ok) throw new Error(`Couldn't save the job description (${res.status}).`);
  return { ok: true };
}

/** Marks an application created by Tailor CV as submitted. */
async function markSubmitted(uid: string, input: LogInput, today: string) {
  const fields: Record<string, unknown> = {
    status: "Submitted",
    submissionDate: today,
    cvVersion: input.cvVersion.slice(0, 200),
  };
  if (input.notes) fields.notes = input.notes.slice(0, 4000);
  if (input.company) fields.company = input.company.slice(0, 200);
  if (input.role) fields.role = input.role.slice(0, 200);
  if (typeof input.jobDescription === "string" && input.jobDescription) fields.jobDescription = input.jobDescription.slice(0, 20000);
  // The record's main link is the advert; keep the page the form was submitted on too.
  if (/^https?:\/\//.test(input.url) && input.url !== input.jobUrl) fields.otherLinks = input.url.slice(0, 1000);
  Object.assign(fields, attachmentFields(input.attached));
  const res = await authedFetch(`${FIRESTORE_ROOT}:commit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      writes: [
        {
          update: { name: `${DOC_PATH_PREFIX}/users/${uid}/applications/${input.id}`, fields: encodeFields(fields) },
          updateMask: { fieldPaths: Object.keys(fields) },
          currentDocument: { exists: true },
          updateTransforms: [{ fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" }],
        },
      ],
    }),
  });
  if (res.ok) return true;
  if (res.status === 404 || /NOT_FOUND/.test(await res.text())) return false;
  throw new Error(`Couldn't update the application (${res.status}).`);
}

async function logApplication(input: LogInput) {
  const auth = await getAuth();
  if (!auth) throw new NeedsReconnectError("Connect CareerJogger to your account first.");
  // New records use extension ids; a saved job may point at any existing application.
  if (!(input.existing ? /^[A-Za-z0-9_-]{1,128}$/ : /^ext_[a-f0-9]{24}$/).test(input.id)) throw new Error("Invalid record id.");
  const today = new Date().toISOString().slice(0, 10);
  const isDraft = input.mode === "draft";
  // If the user deleted that application in the web app, log a new one below.
  if (input.existing && !isDraft && (await markSubmitted(auth.uid, input, today))) {
    return mirrorToSheet(today, {
      id: input.id,
      role: input.role.slice(0, 200),
      company: input.company.slice(0, 200),
      siteLink: input.url.slice(0, 1000),
      notes: input.notes.slice(0, 4000),
      source: "Chrome Extension",
    }, false);
  }
  const record = {
    id: input.id,
    ownerId: auth.uid,
    company: input.company.slice(0, 200) || "Company",
    role: input.role.slice(0, 200) || "Application",
    location: "",
    siteLink: input.url.slice(0, 1000),
    status: isDraft ? "Not Applied" : "Submitted",
    cvVersion: input.cvVersion.slice(0, 200),
    notes: input.notes.slice(0, 4000),
    deadline: "",
    submissionDate: isDraft ? "" : today,
    companyProfile: "",
    source: "Chrome Extension",
    otherLinks: "",
    interviewPrep: "",
    matchScore: 0,
    tokensUsed: 0,
    cvDocId: "",
    cvDocUrl: "",
    coverDocId: "",
    coverDocUrl: "",
    // Only when saved, so logging without one never writes the field.
    ...(typeof input.jobDescription === "string" && input.jobDescription
      ? { jobDescription: input.jobDescription.slice(0, 20000) }
      : {}),
    ...attachmentFields(input.attached),
  };
  if (typeof input.jobUrl === "string" && /^https?:\/\//.test(input.jobUrl) && input.jobUrl !== input.url) {
    record.otherLinks = input.jobUrl.slice(0, 1000);
  }
  const res = await authedFetch(`${FIRESTORE_ROOT}:commit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      writes: [
        {
          update: { name: `${DOC_PATH_PREFIX}/users/${auth.uid}/applications/${input.id}`, fields: encodeFields(record) },
          // Create-only: a retry or double click with the same id is a no-op, not a duplicate.
          currentDocument: { exists: false },
          updateTransforms: [
            { fieldPath: "createdAt", setToServerValue: "REQUEST_TIME" },
            { fieldPath: "updatedAt", setToServerValue: "REQUEST_TIME" },
          ],
        },
      ],
    }),
  });
  let alreadyLogged = false;
  if (!res.ok) {
    const body = await res.text();
    if (res.status === 409 || /ALREADY_EXISTS/.test(body)) {
      alreadyLogged = true;
    } else {
      throw new Error(`Couldn't save the application (${res.status}).`);
    }
  }

  if (isDraft) return { alreadyLogged, sheet: "skipped" as const };
  return mirrorToSheet(today, record, alreadyLogged);
}

async function mirrorToSheet(
  today: string,
  record: { id: string; role: string; company: string; siteLink: string; notes: string; source: string },
  alreadyLogged: boolean
) {
  // Mirror to the user's Google Sheet when Google access is already granted.
  let sheet: "updated" | "skipped" | "failed" = "skipped";
  const { cj_workspace } = await chrome.storage.session.get("cj_workspace");
  const sheetConfig = (cj_workspace as { sheetConfig?: { spreadsheetId?: string; logTab?: string } } | undefined)?.sheetConfig;
  if (!alreadyLogged && sheetConfig?.spreadsheetId) {
    try {
      const gToken = await getGoogleToken(false);
      const tab = `'${(sheetConfig.logTab || "Applications Log").replace(/'/g, "''")}'`;
      const row = [record.role, record.company, "", record.siteLink, "", today, "Submitted", record.notes, "", record.source, "", "", record.id];
      const sres = await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetConfig.spreadsheetId)}/values/${encodeURIComponent(
          `${tab}!A1`
        )}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${gToken}`, "Content-Type": "application/json" },
          body: JSON.stringify({ values: [row] }),
        }
      );
      sheet = sres.ok ? "updated" : "failed";
    } catch {
      sheet = "failed";
    }
  }
  return { alreadyLogged, sheet };
}

// --------------------------------------------------------------- Google
interface GoogleTokenCache {
  token: string;
  expiresAt: number;
}

/**
 * Google access token for drive.file + spreadsheets via the web OAuth client.
 * Requires https://<extension-id>.chromiumapp.org/ as an authorized redirect URI.
 */
async function getGoogleToken(interactive: boolean): Promise<string> {
  const { cj_google } = await chrome.storage.session.get("cj_google");
  const cached = cj_google as GoogleTokenCache | undefined;
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  const auth = await getAuth();
  const redirectUri = chrome.identity.getRedirectURL();
  const state = crypto.randomUUID();
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", CONFIG.oauthClientId);
  url.searchParams.set("response_type", "token");
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", GOOGLE_SCOPES.join(" "));
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  if (auth?.email) url.searchParams.set("login_hint", auth.email);
  if (!interactive) url.searchParams.set("prompt", "none");

  const responseUrl = await chrome.identity.launchWebAuthFlow({ url: url.toString(), interactive });
  if (!responseUrl) throw new Error("Google access was not granted.");
  const params = new URLSearchParams(new URL(responseUrl).hash.slice(1));
  if (params.get("state") !== state) throw new Error("Google sign-in response was invalid.");
  const token = params.get("access_token");
  if (!token) throw new Error(params.get("error") || "Google access was not granted.");
  await chrome.storage.session.set({
    cj_google: { token, expiresAt: Date.now() + (Number(params.get("expires_in") || 3600) - 120) * 1000 },
  });
  return token;
}

async function exportPdf(fileId: string, isRawPdf: boolean): Promise<string> {
  if (!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) throw new Error("Invalid Drive file.");
  const token = await getGoogleToken(true);
  const url = isRawPdf
    ? `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`
    : `https://www.googleapis.com/drive/v3/files/${fileId}/export?mimeType=application/pdf`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) {
    await chrome.storage.session.remove("cj_google");
    throw new Error("Google access expired. Try again.");
  }
  if (res.status === 404 || res.status === 403) {
    throw new Error("CareerJogger can't open that Drive file. Re-create it from the web app or re-pick it.");
  }
  if (!res.ok) throw new Error(`Drive PDF export failed (${res.status}).`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > 15 * 1024 * 1024) throw new Error("That PDF is larger than 15 MB.");
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// --------------------------------------------------------------- messaging
type PanelMessage =
  | { type: "status" }
  | { type: "pair"; code: string }
  | { type: "disconnect" }
  | { type: "loadWorkspace" }
  | { type: "cachedWorkspace" }
  | { type: "draft"; payload: unknown }
  | { type: "log"; payload: LogInput }
  | { type: "saveJobDescription"; payload: { id: string; jobDescription: string } }
  | { type: "exportPdf"; fileId: string; isRawPdf: boolean };

async function status() {
  const auth = await getAuth();
  return { ok: true, version: CONFIG.version, email: auth?.email || "", connected: Boolean(auth) };
}

async function handlePanel(msg: PanelMessage): Promise<unknown> {
  switch (msg.type) {
    case "status":
      return status();
    case "pair":
      return pair(msg.code);
    case "disconnect":
      await wipeSession();
      return { ok: true };
    case "loadWorkspace":
      return loadWorkspace();
    case "cachedWorkspace":
      return (await chrome.storage.session.get("cj_workspace")).cj_workspace || null;
    case "draft":
      return apiPost("/api/ai/draft-answers", msg.payload);
    case "log":
      return logApplication(msg.payload);
    case "saveJobDescription":
      return saveJobDescription(msg.payload);
    case "exportPdf":
      return exportPdf(msg.fileId, msg.isRawPdf);
    default:
      throw new Error("Unknown request.");
  }
}

function respond(promise: Promise<unknown>, sendResponse: (r: unknown) => void) {
  promise
    .then((data) => sendResponse({ ok: true, data }))
    .catch((err: unknown) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Something went wrong.",
        needsReconnect: err instanceof NeedsReconnectError,
      })
    );
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only our own extension pages (the side panel) may use this channel.
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(""))) return false;
  respond(handlePanel(msg as PanelMessage), sendResponse);
  return true;
});

chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  // Manifest restricts this to the app origin; verify again defensively.
  if (!sender.origin || sender.origin !== CONFIG.appOrigin) return false;
  const m = msg as { type?: string; code?: string };
  if (m.type === "CJ_STATUS") {
    status().then(sendResponse);
    return true;
  }
  if (m.type === "CJ_PAIR" && typeof m.code === "string") {
    pair(m.code)
      .then((r) => sendResponse({ ok: true, email: r.email }))
      .catch((e: unknown) => sendResponse({ ok: false, error: e instanceof Error ? e.message : "Pairing failed." }));
    return true;
  }
  if (m.type === "CJ_DISCONNECT") {
    wipeSession().then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

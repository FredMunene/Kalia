import fs from "fs";
import path from "path";

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function listEnv(name: string): string[] {
  return (process.env[name] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface FirebaseAppletConfig {
  projectId?: string;
  firestoreDatabaseId?: string;
}

export function readFirebaseConfig(rootDir: string): FirebaseAppletConfig {
  try {
    const configPath = path.resolve(rootDir, "firebase-applet-config.json");
    if (fs.existsSync(configPath)) {
      return JSON.parse(fs.readFileSync(configPath, "utf8")) as FirebaseAppletConfig;
    }
  } catch {
    // fall through to env
  }
  return {};
}

export const serverConfig = {
  port: intEnv("PORT", 3000),
  isProduction: process.env.NODE_ENV === "production",

  /** Public origin of the web app, e.g. https://app.careerjogger.com */
  appOrigin: (process.env.APP_URL || "").replace(/\/+$/, ""),

  /** Chrome extension IDs allowed to call the API (comma separated). */
  extensionIds: listEnv("EXTENSION_IDS"),

  /** Extra browser origins allowed by CORS (comma separated), e.g. local dev. */
  extraAllowedOrigins: listEnv("ALLOWED_ORIGINS"),

  /** Per-user AI requests per minute (per server instance). */
  aiRequestsPerMinute: intEnv("AI_REQUESTS_PER_MINUTE", 10),

  /** Per-user AI requests per UTC day (global, stored in Firestore). */
  aiRequestsPerDay: intEnv("AI_REQUESTS_PER_DAY", 50),

  /** Per-user Gemini tokens per UTC day (global, stored in Firestore). */
  aiTokensPerDay: intEnv("AI_TOKENS_PER_DAY", 200_000),

  /** Max JSON body size for AI endpoints. */
  maxBodyBytes: intEnv("MAX_BODY_BYTES", 8 * 1024 * 1024),

  /** Overall deadline for a single Gemini-backed request. */
  aiDeadlineMs: intEnv("AI_DEADLINE_MS", 90_000),

  /** When "true", requests without a valid Firebase App Check token are rejected. */
  enforceAppCheck: process.env.APP_CHECK_ENFORCE === "true",
  /** Manual kill switch: every AI route answers "paused" without calling Gemini. */
  aiPaused: process.env.AI_PAUSED === "true",

  /** Extension pairing code lifetime. */
  pairingTtlMs: intEnv("PAIRING_TTL_SECONDS", 300) * 1000,

  /** Minimum extension version the API accepts (kill switch for broken builds). */
  minExtensionVersion: process.env.MIN_EXTENSION_VERSION || "0.0.0",
};

export function allowedCorsOrigins(): Set<string> {
  const origins = new Set<string>(serverConfig.extraAllowedOrigins);
  if (serverConfig.appOrigin) origins.add(serverConfig.appOrigin);
  for (const id of serverConfig.extensionIds) {
    origins.add(`chrome-extension://${id}`);
  }
  return origins;
}

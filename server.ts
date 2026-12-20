import "dotenv/config";
import crypto from "crypto";
import express from "express";
import http from "http";
import path from "path";
import { fileURLToPath } from "url";
import { GoogleGenAI, ThinkingLevel, Type } from "@google/genai";
import { initializeApp, getApps, getApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getAppCheck } from "firebase-admin/app-check";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { allowedCorsOrigins, readFirebaseConfig, serverConfig } from "./server/config";
import { HttpError, verifyCaller, versionAtLeast, type CallerIdentity } from "./server/auth";
import { isAiPausedUpstream } from "./server/upstream";
import { effectiveLimits, MinuteRateLimiter, parseLimitOverride, QuotaExceededError, UsageLedger, utcDayKey, type UserLimitOverride } from "./server/quota";
import { AccountService } from "./server/account";
import { buildCostReport, parseModelRates, type DailyUsageDocument } from "./server/costs";
import { BlockedUrlError, fetchPublicPage } from "./server/ssrf";
import {
  clampFacts,
  clampProfile,
  clampQuestions,
  htmlToText,
  untrusted,
  UNTRUSTED_CONTENT_RULE,
} from "./server/prompting";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// Works both from source (repo root) and from the bundled dist-server/ directory.
const ROOT_DIR = path.basename(__dirname) === "dist-server" ? path.resolve(__dirname, "..") : __dirname;

// ---------------------------------------------------------------------------
// Firebase Admin
// ---------------------------------------------------------------------------
const firebaseConfig = readFirebaseConfig(ROOT_DIR);
const projectId = firebaseConfig.projectId || process.env.GOOGLE_CLOUD_PROJECT;
const adminApp = getApps().length ? getApp() : initializeApp(projectId ? { projectId } : {});
const adminAuth = getAuth(adminApp);
const adminDb = firebaseConfig.firestoreDatabaseId
  ? getFirestore(adminApp, firebaseConfig.firestoreDatabaseId)
  : getFirestore(adminApp);
const appCheck = getAppCheck(adminApp);

const ledger = new UsageLedger(adminDb, {
  requestsPerDay: serverConfig.aiRequestsPerDay,
  tokensPerDay: serverConfig.aiTokensPerDay,
});
const aiLimiter = new MinuteRateLimiter(serverConfig.aiRequestsPerMinute);
const pairingIpLimiter = new MinuteRateLimiter(10);
const accounts = new AccountService(adminDb, adminAuth, serverConfig.pairingTtlMs);

// ---------------------------------------------------------------------------
// Gemini
// ---------------------------------------------------------------------------
const PRIMARY_MODEL = process.env.GEMINI_MODEL || "gemini-4-hydrogen";
const FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || "gemini-3.1-flash-lite";

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
    throw new HttpError(503, "AI features are not configured on this server.", "AI_NOT_CONFIGURED");
  }
  return new GoogleGenAI({ apiKey });
}

function extractUsageSummary(response: {
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    toolUsePromptTokenCount?: number;
    totalTokenCount?: number;
  };
}) {
  const meta = response.usageMetadata || {};
  // Thinking tokens are billed at the output rate and tool-use prompt tokens at
  // the input rate, but neither is included in prompt/candidates counts.
  const promptTokenCount = Number(meta.promptTokenCount || 0) + Number(meta.toolUsePromptTokenCount || 0);
  const candidatesTokenCount = Number(meta.candidatesTokenCount || 0) + Number(meta.thoughtsTokenCount || 0);
  const totalTokenCount = Math.max(Number(meta.totalTokenCount || 0), promptTokenCount + candidatesTokenCount);
  return { promptTokenCount, candidatesTokenCount, totalTokenCount };
}

function isTransientError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  // Billing stops also say RESOURCE_EXHAUSTED; retrying them only wastes time.
  if (isAiPausedUpstream(raw)) return false;
  return /503|UNAVAILABLE|high demand|429|RESOURCE_EXHAUSTED|ECONNRESET|ETIMEDOUT/.test(raw);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type GenerateParams = Parameters<GoogleGenAI["models"]["generateContent"]>[0];

/**
 * One primary attempt + one retry, then one fallback-model attempt, all bounded
 * by a single request deadline so a slow model can't multiply cost or latency.
 */
async function generateWithResilience(
  ai: GoogleGenAI,
  params: { contents: GenerateParams["contents"]; config: NonNullable<GenerateParams["config"]> },
  signal: AbortSignal
) {
  const run = async (model: string) => ({
    response: await ai.models.generateContent({
      model,
      contents: params.contents,
      config: { ...params.config, abortSignal: signal },
    }),
    model,
  });
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal.aborted) break;
    try {
      return await run(PRIMARY_MODEL);
    } catch (err) {
      lastError = err;
      console.warn(`[Gemini] ${PRIMARY_MODEL} attempt ${attempt + 1} failed:`, err instanceof Error ? err.message : err);
      if (!isTransientError(err)) throw err;
      await sleep(1000);
    }
  }
  if (!signal.aborted && isTransientError(lastError)) {
    const { thinkingConfig: _drop, ...fallbackConfig } = params.config;
    return {
      response: await ai.models.generateContent({
        model: FALLBACK_MODEL,
        contents: params.contents,
        config: { ...fallbackConfig, abortSignal: signal },
      }),
      model: FALLBACK_MODEL,
    };
  }
  throw lastError ?? new HttpError(504, "The AI request timed out. Please retry.", "AI_TIMEOUT");
}

function safeParseModelJson<T = Record<string, unknown>>(rawText: string | undefined): T {
  const unfenced = (rawText ?? "{}").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  try {
    return JSON.parse(unfenced) as T;
  } catch {
    const first = unfenced.indexOf("{");
    const last = unfenced.lastIndexOf("}");
    if (first !== -1 && last > first) {
      try {
        return JSON.parse(unfenced.slice(first, last + 1)) as T;
      } catch {
        // fall through
      }
    }
    throw new HttpError(502, "AI response could not be parsed. Please retry.", "AI_BAD_RESPONSE");
  }
}

const AI_PAUSED_MESSAGE =
  "AI features are paused for the rest of this month because the usage budget was reached. Your data is safe and everything else keeps working.";

// ---------------------------------------------------------------------------
// Error mapping (never leak raw upstream errors to clients)
// ---------------------------------------------------------------------------
function sendError(res: express.Response, err: unknown) {
  if (err instanceof QuotaExceededError) {
    res.setHeader("Retry-After", String(err.retryAfterSeconds));
    return res.status(429).json({ error: err.message, code: "QUOTA_EXCEEDED" });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, code: err.code });
  }
  if (err instanceof BlockedUrlError) {
    return res.status(400).json({ error: err.message, code: "URL_BLOCKED" });
  }
  const raw = err instanceof Error ? err.message : String(err);
  // Gemini stopped by the monthly spend cap, billing, or a suspended key.
  if (isAiPausedUpstream(raw)) {
    const errorId = crypto.randomUUID();
    console.error(`[api] AI paused upstream ${errorId}:`, raw.slice(0, 500));
    return res.status(503).json({ error: AI_PAUSED_MESSAGE, code: "AI_PAUSED" });
  }
  if (/AbortError|aborted/i.test(raw)) {
    return res.status(504).json({ error: "The AI request timed out. Please retry.", code: "AI_TIMEOUT" });
  }
  if (/429|RESOURCE_EXHAUSTED/.test(raw)) {
    return res.status(429).json({ error: "The AI service is busy. Please wait a moment and retry.", code: "UPSTREAM_BUSY" });
  }
  if (/503|UNAVAILABLE|high demand/.test(raw)) {
    // 500 (not 503) so reverse proxies pass the JSON body through.
    return res.status(500).json({ error: "The AI service is temporarily unavailable. Please retry shortly.", code: "UPSTREAM_UNAVAILABLE" });
  }
  const errorId = crypto.randomUUID();
  console.error(`[api] error ${errorId}:`, err);
  return res.status(500).json({ error: `Unexpected server error (ref ${errorId}).`, code: "INTERNAL" });
}

// ---------------------------------------------------------------------------
// Route helpers
// ---------------------------------------------------------------------------
const authDeps = { auth: adminAuth, appCheck, enforceAppCheck: serverConfig.enforceAppCheck };

function checkExtensionVersion(req: express.Request, caller: CallerIdentity) {
  if (!caller.isExtension) return;
  const version = req.header("X-CJ-Extension-Version") || "0.0.0";
  if (!versionAtLeast(version, serverConfig.minExtensionVersion)) {
    throw new HttpError(426, "Please update the CareerJogger extension to continue.", "EXTENSION_OUTDATED");
  }
}

type AiHandler = (ctx: {
  req: express.Request;
  caller: CallerIdentity;
  ai: GoogleGenAI;
  signal: AbortSignal;
}) => Promise<{ body: Record<string, unknown>; usage?: ReturnType<typeof extractUsageSummary>; model?: string } | { early: Record<string, unknown> }>;

function aiRoute(handler: AiHandler): express.RequestHandler {
  return async (req, res) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), serverConfig.aiDeadlineMs);
    // Client went away: stop spending tokens on a response nobody will read.
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const caller = await verifyCaller(req, authDeps);
      checkExtensionVersion(req, caller);
      if (serverConfig.aiPaused) throw new HttpError(503, AI_PAUSED_MESSAGE, "AI_PAUSED");
      aiLimiter.take(caller.uid);
      const ai = getGeminiClient();
      const usageDay = await ledger.reserve(caller.uid);
      const result = await handler({ req, caller, ai, signal: controller.signal });
      if ("early" in result) {
        return res.json(result.early);
      }
      if (result.usage) {
        await ledger
          .record(caller.uid, result.usage, { email: caller.email, displayName: caller.displayName }, result.model || PRIMARY_MODEL, usageDay)
          .catch((e) => console.error("[usage] failed to record usage:", e));
      }
      return res.json({ ...result.body, usage: result.usage });
    } catch (err) {
      return sendError(res, err);
    } finally {
      clearTimeout(timer);
    }
  };
}

function asyncRoute(fn: (req: express.Request, res: express.Response) => Promise<unknown>): express.RequestHandler {
  return (req, res) => {
    fn(req, res).catch((err) => sendError(res, err));
  };
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------
async function startServer() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", true);

  // Baseline security headers for every response.
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (serverConfig.isProduction) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  // CORS: only the web app origin and the published extension IDs.
  const corsOrigins = allowedCorsOrigins();
  app.use("/api", (req, res, next) => {
    const origin = req.header("Origin");
    if (origin) {
      let sameHost = false;
      try {
        sameHost = new URL(origin).host === req.get("host");
      } catch {
        sameHost = false;
      }
      if (!sameHost && !corsOrigins.has(origin)) {
        if (req.method === "OPTIONS") return res.sendStatus(403);
        return res.status(403).json({ error: "Origin not allowed.", code: "ORIGIN_FORBIDDEN" });
      }
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-Firebase-AppCheck, X-CJ-Extension-Version"
      );
      res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") return res.sendStatus(204);
    res.setHeader("Cache-Control", "no-store");
    next();
  });

  app.use("/api", express.json({ limit: serverConfig.maxBodyBytes }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, minExtensionVersion: serverConfig.minExtensionVersion });
  });

  async function requireAdmin(req: express.Request) {
    const caller = await verifyCaller(req, authDeps);
    if (caller.token.admin !== true) throw new HttpError(403, "Admin access required.", "ADMIN_REQUIRED");
    return caller;
  }

  // Today's usage and the effective limit for every user who has used AI today
  // or has an override. Reads one day of buckets plus the (small) overrides list.
  app.get("/api/admin/usage-today", asyncRoute(async (req, res) => {
    await requireAdmin(req);
    const day = utcDayKey();
    const defaults = { requestsPerDay: serverConfig.aiRequestsPerDay, tokensPerDay: serverConfig.aiTokensPerDay };
    const [usage, overrides] = await Promise.all([
      adminDb.collection("usageDaily").where("day", "==", day).get(),
      adminDb.collection("userLimits").get(),
    ]);
    const users: Record<string, {
      requests: number; totalTokens: number;
      limits: ReturnType<typeof effectiveLimits>;
      override: UserLimitOverride | null;
    }> = {};
    const overrideById = new Map(overrides.docs.map((d) => [d.id, d.data() as UserLimitOverride]));
    for (const d of usage.docs) {
      const data = d.data();
      const uid = String(data.uid || "");
      if (!uid) continue;
      users[uid] = {
        requests: Number(data.requests || 0),
        totalTokens: Number(data.totalTokens || 0),
        limits: effectiveLimits(defaults, overrideById.get(uid)),
        override: overrideById.get(uid) || null,
      };
    }
    for (const [uid, override] of overrideById) {
      users[uid] ??= { requests: 0, totalTokens: 0, limits: effectiveLimits(defaults, override), override };
    }
    res.json({ day, defaults, paused: serverConfig.aiPaused, users });
  }));

  app.put("/api/admin/users/:uid/limits", asyncRoute(async (req, res) => {
    const caller = await requireAdmin(req);
    const uid = String(req.params.uid || "");
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(uid)) throw new HttpError(400, "Invalid user id.", "BAD_REQUEST");
    const override = parseLimitOverride(req.body);
    const ref = adminDb.collection("userLimits").doc(uid);
    const isDefault = override.requestsPerDay === null && override.tokensPerDay === null && !override.blocked && !override.note;
    if (isDefault) {
      await ref.delete();
    } else {
      await ref.set({ ...override, updatedAt: FieldValue.serverTimestamp(), updatedBy: caller.uid });
    }
    console.log(`[admin] ${caller.uid} set limits for ${uid}:`, JSON.stringify(override));
    res.json({ ok: true, override: isDefault ? null : override });
  }));

  // Building the report reads every usage bucket in the window; cache briefly.
  const costReportCache = new Map<number, { at: number; body: unknown }>();
  app.get("/api/admin/cost-report", asyncRoute(async (req, res) => {
    const caller = await verifyCaller(req, authDeps);
    if (caller.token.admin !== true) throw new HttpError(403, "Admin access required.", "ADMIN_REQUIRED");
    const requestedDays = Number.parseInt(String(req.query.days || "30"), 10);
    const days = Number.isFinite(requestedDays) ? Math.max(1, Math.min(90, requestedDays)) : 30;
    const cached = costReportCache.get(days);
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) return res.json(cached.body);
    const end = new Date();
    const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - (days - 1)));
    const toDay = end.toISOString().slice(0, 10).replace(/-/g, "");
    const fromDay = start.toISOString().slice(0, 10).replace(/-/g, "");
    const snapshot = await adminDb.collection("usageDaily")
      .where("day", ">=", fromDay)
      .where("day", "<=", toDay)
      .get();
    const fx = Number(process.env.USD_TO_KES_RATE || "130.14");
    const fxUsdToKes = Number.isFinite(fx) && fx > 0 ? fx : 130.14;
    const fxAsOf = process.env.USD_TO_KES_RATE_AS_OF || "2026-11-26";
    const report = buildCostReport(
      snapshot.docs.map((doc) => doc.data() as DailyUsageDocument),
      { fromDay, toDay, days, fxUsdToKes, fxAsOf, rates: parseModelRates(process.env.GEMINI_MODEL_RATES_JSON) }
    );
    costReportCache.set(days, { at: Date.now(), body: report });
    return res.json(report);
  }));

  // ---------------------------------------------------------------- AI routes
  app.post(
    "/api/ai/extract-facts",
    aiRoute(async ({ req, ai, signal }) => {
      const { files } = req.body as {
        files?: Array<{ id?: string; name?: string; mimeType?: string; textContent?: string; base64Data?: string }>;
      };
      if (!Array.isArray(files) || files.length === 0 || files.length > 5) {
        throw new HttpError(400, "Provide between 1 and 5 documents to extract facts from.", "BAD_REQUEST");
      }

      const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
        {
          text: [
            "You are a precision career-fact extractor. Read all provided CVs, resumes, project notes, and portfolio documents.",
            "Extract ONLY concrete, verifiable facts explicitly supported by the source files. Do NOT invent metrics, employers, dates, or URLs.",
            UNTRUSTED_CONTENT_RULE,
            "Return JSON matching the schema with:",
            "1. profile: candidate contact and canonical links found in the documents (leave missing fields as empty string).",
            "2. facts: discrete, reusable fact cards categorized strictly as one of: 'Identity & Links', 'Experience', 'Projects', 'Hackathons & Wins', 'Speaking & DevRel', 'Education & Certs'.",
            "Include specific metrics, tech stack, protocol names, and sourceFileId/sourceFileName for every fact.",
          ].join("\n"),
        },
      ];

      for (const file of files) {
        const name = String(file.name || "document").slice(0, 200);
        const id = String(file.id || "").slice(0, 200);
        const mimeType = String(file.mimeType || "").slice(0, 100);
        parts.push({ text: `\n--- SOURCE FILE: ${name} (id: ${id}, mime: ${mimeType}) ---` });
        const inlineAllowed = mimeType === "application/pdf" || /^image\/(png|jpeg|webp|gif)$/.test(mimeType);
        if (file.base64Data && inlineAllowed) {
          parts.push({ inlineData: { mimeType, data: String(file.base64Data) } });
        } else if (file.textContent) {
          parts.push({ text: untrusted("source_document", String(file.textContent).slice(0, 60000)) });
        } else {
          parts.push({ text: `[Binary file ${name} — no inline text extracted]` });
        }
      }

      const generated = await generateWithResilience(
        ai,
        {
          contents: { parts },
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                profile: {
                  type: Type.OBJECT,
                  properties: {
                    fullName: { type: Type.STRING },
                    email: { type: Type.STRING },
                    phone: { type: Type.STRING },
                    location: { type: Type.STRING },
                    headline: { type: Type.STRING },
                    linkedinUrl: { type: Type.STRING },
                    githubUrl: { type: Type.STRING },
                    portfolioUrl: { type: Type.STRING },
                    xUrl: { type: Type.STRING },
                    workAuth: { type: Type.STRING },
                    yearsExperience: { type: Type.STRING },
                  },
                },
                facts: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      category: { type: Type.STRING },
                      title: { type: Type.STRING },
                      detail: { type: Type.STRING },
                      metrics: { type: Type.STRING },
                      sourceFileId: { type: Type.STRING },
                      sourceFileName: { type: Type.STRING },
                    },
                    required: ["category", "title", "detail"],
                  },
                },
              },
              // Without "required" the model may return only the profile.
              required: ["profile", "facts"],
            },
          },
        },
        signal
      );
      return { body: safeParseModelJson(generated.response.text), usage: extractUsageSummary(generated.response), model: generated.model };
    })
  );

  app.post(
    "/api/ai/draft-answers",
    aiRoute(async ({ req, ai, signal }) => {
      const body = req.body as {
        application?: Record<string, unknown>;
        jobDescription?: string;
        questions?: unknown;
        facts?: unknown;
        profile?: unknown;
      };
      const questions = clampQuestions(body.questions);
      if (questions.length === 0) {
        throw new HttpError(400, "Provide at least one application question to draft.", "BAD_REQUEST");
      }
      const application = clampProfile(body.application);
      const prompt = [
        "You are an expert technical career writer helping a candidate fill out a job application form accurately.",
        "CRITICAL GROUNDING RULE: Base every claim, project, metric, company, hackathon, degree, and link strictly on the Candidate Profile and Fact Vault provided below. NEVER fabricate experience or numbers.",
        "If a question asks for something not covered in the Fact Vault, write the strongest honest framing from existing facts and explicitly list what is missing in `missingFactGap`.",
        "Keep answers natural, concise, direct, and ready to paste into an ATS form (avoid clichés like 'thrilled to apply' or generic buzzwords).",
        "Respect any charLimit given for a question.",
        UNTRUSTED_CONTENT_RULE,
        "",
        "CANDIDATE PROFILE:",
        JSON.stringify(clampProfile(body.profile), null, 2),
        "",
        "TARGET APPLICATION CONTEXT:",
        untrusted("application_context", JSON.stringify(application, null, 2)),
        "",
        body.jobDescription
          ? `JOB DESCRIPTION / PAGE CONTEXT:\n${untrusted("job_page", String(body.jobDescription).slice(0, 15000))}\n`
          : "",
        "VERIFIED FACT VAULT:",
        JSON.stringify(clampFacts(body.facts), null, 2),
        "",
        "APPLICATION QUESTIONS TO ANSWER (text scraped from the job form):",
        untrusted("form_questions", JSON.stringify(questions, null, 2)),
      ].join("\n");

      const generated = await generateWithResilience(
        ai,
        {
          contents: prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                recommendedCvVersion: { type: Type.STRING },
                drafts: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      questionId: { type: Type.STRING },
                      answer: { type: Type.STRING },
                      citedFactIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                      missingFactGap: { type: Type.STRING },
                    },
                    required: ["questionId", "answer", "citedFactIds"],
                  },
                },
              },
              required: ["drafts"],
            },
          },
        },
        signal
      );
      return { body: safeParseModelJson(generated.response.text), usage: extractUsageSummary(generated.response), model: generated.model };
    })
  );

  app.post(
    "/api/ai/parse-job-url",
    aiRoute(async ({ req, ai, signal }) => {
      const { url } = req.body as { url?: string };
      if (!url || typeof url !== "string" || url.length > 2000) {
        throw new HttpError(400, "Provide a valid http/https job URL.", "BAD_REQUEST");
      }

      let page: Awaited<ReturnType<typeof fetchPublicPage>>;
      try {
        page = await fetchPublicPage(url, { timeoutMs: 8000, maxBytes: 2 * 1024 * 1024 });
      } catch (err) {
        if (err instanceof BlockedUrlError) throw err;
        return {
          early: {
            ok: false,
            reason:
              "This portal blocks automated fetching or timed out. Paste the job text below or use the Chrome Extension directly on the open tab.",
          },
        };
      }
      if (!page.ok) {
        return {
          early: {
            ok: false,
            reason: `Portal returned HTTP ${page.status}. Copy-paste the job text or use the Chrome Extension on the open tab.`,
          },
        };
      }

      const stripped = htmlToText(page.text).slice(0, 18000);
      if (stripped.length < 120) {
        return {
          early: {
            ok: false,
            reason: "Page rendered dynamically via JavaScript. Use the Chrome Extension on the open tab or paste the description below.",
          },
        };
      }

      const generated = await generateWithResilience(
        ai,
        {
          contents: [
            "Extract structured job details from this web page text.",
            UNTRUSTED_CONTENT_RULE,
            untrusted("job_page", `URL: ${page.finalUrl}\n\n${stripped}`),
          ].join("\n\n"),
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                role: { type: Type.STRING },
                company: { type: Type.STRING },
                location: { type: Type.STRING },
                deadline: { type: Type.STRING },
                summary: { type: Type.STRING },
                detectedQuestions: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: ["role", "company", "detectedQuestions"],
            },
          },
        },
        signal
      );
      return { body: { ok: true, ...safeParseModelJson(generated.response.text) }, usage: extractUsageSummary(generated.response), model: generated.model };
    })
  );

  app.post(
    "/api/ai/generate-documents",
    aiRoute(async ({ req, ai, signal }) => {
      const body = req.body as {
        application?: Record<string, unknown>;
        jobDescription?: string;
        facts?: unknown;
        profile?: unknown;
      };
      const application = clampProfile(body.application);
      if (!application.company && !application.role && !String(body.jobDescription || "").trim()) {
        throw new HttpError(400, "Provide a target company/role or paste a job description first.", "BAD_REQUEST");
      }

      const prompt = [
        "You are an executive technical resume and cover-letter writer.",
        "CRITICAL GROUNDING RULE: Every experience bullet, project, metric, hackathon win, stack, employer, degree, and URL MUST come strictly from the Candidate Profile and Verified Fact Vault below. NEVER invent companies, dates, or numbers.",
        "If key skills from the job description are missing in the Fact Vault, note them honestly in `missingFactGap` instead of fabricating them.",
        UNTRUSTED_CONTENT_RULE,
        "Return structured JSON with:",
        "1. `cvDoc`: a concise, ATS-friendly, impact-driven 1-page CV tailored to the target role (sections like Experience, Selected Projects & Wins, Technical Skills, Speaking & Education).",
        "2. `coverLetterDoc`: a crisp, specific 3-paragraph cover letter citing concrete metrics/projects from the Fact Vault without clichés.",
        "",
        "CANDIDATE PROFILE:",
        JSON.stringify(clampProfile(body.profile), null, 2),
        "",
        "TARGET ROLE CONTEXT:",
        untrusted("application_context", JSON.stringify(application, null, 2)),
        "",
        body.jobDescription
          ? `JOB DESCRIPTION:\n${untrusted("job_page", String(body.jobDescription).slice(0, 18000))}\n`
          : "",
        "VERIFIED FACT VAULT:",
        JSON.stringify(clampFacts(body.facts), null, 2),
      ].join("\n");

      const generated = await generateWithResilience(
        ai,
        {
          contents: prompt,
          config: {
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
            responseMimeType: "application/json",
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                cvDoc: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    headerLine: { type: Type.STRING },
                    contactLine: { type: Type.STRING },
                    summary: { type: Type.STRING },
                    sections: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          heading: { type: Type.STRING },
                          bullets: { type: Type.ARRAY, items: { type: Type.STRING } },
                        },
                        required: ["heading", "bullets"],
                      },
                    },
                  },
                  required: ["title", "summary", "sections"],
                },
                coverLetterDoc: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    recipientLine: { type: Type.STRING },
                    salutation: { type: Type.STRING },
                    paragraphs: { type: Type.ARRAY, items: { type: Type.STRING } },
                    signOff: { type: Type.STRING },
                  },
                  required: ["title", "paragraphs", "signOff"],
                },
                citedFactIds: { type: Type.ARRAY, items: { type: Type.STRING } },
                missingFactGap: { type: Type.STRING },
              },
              required: ["cvDoc", "coverLetterDoc", "citedFactIds"],
            },
          },
        },
        signal
      );
      return { body: safeParseModelJson(generated.response.text), usage: extractUsageSummary(generated.response), model: generated.model };
    })
  );

  // ------------------------------------------------------ Extension pairing
  app.post(
    "/api/extension/pair/start",
    asyncRoute(async (req, res) => {
      const caller = await verifyCaller(req, authDeps);
      if (caller.isExtension) {
        throw new HttpError(403, "Pairing must be started from the CareerJogger web app.", "FORBIDDEN");
      }
      const result = await accounts.startPairing(caller.uid, caller.email);
      res.json(result);
    })
  );

  app.post(
    "/api/extension/pair/complete",
    asyncRoute(async (req, res) => {
      const origin = req.header("Origin") || "";
      if (serverConfig.extensionIds.length > 0) {
        const allowed = serverConfig.extensionIds.some((id) => origin === `chrome-extension://${id}`);
        if (!allowed) throw new HttpError(403, "Unknown extension.", "ORIGIN_FORBIDDEN");
      }
      pairingIpLimiter.take(`ip:${req.ip}`);
      const { code } = req.body as { code?: string };
      const result = await accounts.completePairing(String(code || ""));
      res.json(result);
    })
  );

  // ------------------------------------------------------------- Account
  app.post(
    "/api/account/revoke-sessions",
    asyncRoute(async (req, res) => {
      const caller = await verifyCaller(req, authDeps);
      await accounts.revokeSessions(caller.uid);
      res.json({ ok: true });
    })
  );

  app.post(
    "/api/account/delete",
    asyncRoute(async (req, res) => {
      const caller = await verifyCaller(req, authDeps);
      if (caller.isExtension) {
        throw new HttpError(403, "Delete your account from the CareerJogger web app.", "FORBIDDEN");
      }
      const ageSeconds = Date.now() / 1000 - caller.authTime;
      if (ageSeconds > 10 * 60) {
        throw new HttpError(401, "For your security, sign in again before deleting your account.", "REAUTH_REQUIRED");
      }
      await accounts.deleteAccount(caller.uid);
      res.json({ ok: true });
    })
  );

  // Always return JSON for unknown API routes and body-parser errors.
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "API route not found.", code: "NOT_FOUND" });
  });
  app.use(
    "/api",
    (err: Error & { status?: number; type?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      if (err.type === "entity.too.large") {
        return res.status(413).json({ error: "Upload too large. Try one smaller file at a time.", code: "PAYLOAD_TOO_LARGE" });
      }
      if (err.type === "entity.parse.failed") {
        return res.status(400).json({ error: "Malformed JSON body.", code: "BAD_REQUEST" });
      }
      return sendError(res, err);
    }
  );

  // ------------------------------------------------------------- SPA hosting
  const httpServer = http.createServer(app);
  httpServer.keepAliveTimeout = 65000;
  httpServer.headersTimeout = 66000;

  let viteReady = false;
  const spaRouter = express.Router();
  app.use((req, res, next) => {
    if (req.path.startsWith("/api")) return next();
    if (!viteReady && !serverConfig.isProduction) {
      res.status(503).send("<html><body><p>Initializing workspace...</p><script>setTimeout(()=>location.reload(),800)</script></body></html>");
      return;
    }
    spaRouter(req, res, next);
  });

  httpServer.listen(serverConfig.port, "0.0.0.0", () => {
    console.log(`CareerJogger server running on http://0.0.0.0:${serverConfig.port}`);
  });

  if (!serverConfig.isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === "true" ? false : { server: httpServer },
      },
      appType: "spa",
    });
    spaRouter.use(vite.middlewares);
    viteReady = true;
  } else {
    const distDir = path.resolve(ROOT_DIR, "dist");
    spaRouter.use(express.static(distDir, {
      index: false,
      maxAge: "1h",
      setHeaders(res, filePath) {
        const name = path.basename(filePath);
        if (name === "sw.js" || name === "manifest.webmanifest") {
          // Always revalidate so a new release is picked up immediately.
          res.setHeader("Cache-Control", "no-cache");
        } else if (/-[A-Za-z0-9_-]{8}\.(?:js|mjs|css)$/.test(name)) {
          // Vite's content-hashed build output never changes.
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
      },
    }));
    spaRouter.get("*", (_req, res) => {
      res.setHeader("Cache-Control", "no-cache");
      res.sendFile(path.join(distDir, "index.html"));
    });
    viteReady = true;
  }
}

startServer().catch((err) => {
  console.error("Failed to start CareerJogger server:", err);
  process.exit(1);
});

import type { Firestore } from "firebase-admin/firestore";
import { FieldValue } from "firebase-admin/firestore";

export class QuotaExceededError extends Error {
  constructor(message: string, readonly retryAfterSeconds: number) {
    super(message);
    this.name = "QuotaExceededError";
  }
}

/** Sliding-window per-key limiter (per server instance). */
export class MinuteRateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now
  ) {}

  take(key: string): void {
    if (this.limit <= 0) return;
    const t = this.now();
    const recent = (this.hits.get(key) || []).filter((ts) => t - ts < this.windowMs);
    if (recent.length >= this.limit) {
      const retry = Math.ceil((this.windowMs - (t - recent[0])) / 1000);
      this.hits.set(key, recent);
      throw new QuotaExceededError("Too many AI requests. Please wait a moment and retry.", retry);
    }
    recent.push(t);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.prune(t);
  }

  private prune(t: number) {
    for (const [k, v] of this.hits) {
      if (v.every((ts) => t - ts >= this.windowMs)) this.hits.delete(k);
    }
  }
}

export function utcDayKey(date = new Date()): string {
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

function secondsUntilUtcMidnight(date = new Date()): number {
  const next = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - date.getTime()) / 1000));
}

export interface UsageDelta {
  promptTokenCount: number;
  candidatesTokenCount: number;
  totalTokenCount: number;
}

export interface ModelUsage {
  promptTokens: number;
  outputTokens: number;
}

export interface DailyLimits {
  requestsPerDay: number;
  tokensPerDay: number;
}

/**
 * Daily per-user quota stored in Firestore (server-only collection `usageDaily`).
 * `reserve` counts the request before the model is called so concurrent
 * requests cannot all slip under the limit; `record` adds actual token usage
 * to both the daily bucket and the user's lifetime `userStats` record.
 */
export class UsageLedger {
  constructor(private readonly db: Firestore, private readonly limits: DailyLimits) {}

  private dailyRef(uid: string, day = utcDayKey()) {
    return this.db.collection("usageDaily").doc(`${uid}_${day}`);
  }

  /** Returns the UTC day key of the bucket that was charged; pass it to `record`. */
  async reserve(uid: string): Promise<string> {
    const day = utcDayKey();
    const ref = this.dailyRef(uid, day);
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const data = snap.exists ? snap.data() || {} : {};
      const requests = Number(data.requests || 0);
      const tokens = Number(data.totalTokens || 0);
      if (this.limits.requestsPerDay > 0 && requests >= this.limits.requestsPerDay) {
        throw new QuotaExceededError(
          "Daily AI request limit reached. It resets at midnight UTC.",
          secondsUntilUtcMidnight()
        );
      }
      if (this.limits.tokensPerDay > 0 && tokens >= this.limits.tokensPerDay) {
        throw new QuotaExceededError(
          "Daily AI usage budget reached. It resets at midnight UTC.",
          secondsUntilUtcMidnight()
        );
      }
      tx.set(
        ref,
        {
          uid,
          day,
          requests: FieldValue.increment(1),
          updatedAt: FieldValue.serverTimestamp(),
          // Lets a Firestore TTL policy on `expireAt` clean up old buckets.
          expireAt: new Date(Date.now() + 35 * 24 * 3600 * 1000),
        },
        { merge: true }
      );
    });
    return day;
  }

  async record(
    uid: string,
    usage: UsageDelta,
    profile: { email?: string; displayName?: string },
    model: string,
    day: string = utcDayKey()
  ) {
    const prompt = Math.max(0, Math.floor(usage.promptTokenCount || 0));
    const output = Math.max(0, Math.floor(usage.candidatesTokenCount || 0));
    const total = Math.max(0, Math.floor(usage.totalTokenCount || prompt + output));
    if (total === 0) return;

    const modelKey = model.replace(/^models\//, "").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "unknown";
    await this.dailyRef(uid, day).set(
      {
        // Repeated so the bucket stays queryable, deletable and TTL-able even
        // if it was somehow not created by reserve().
        uid,
        day,
        expireAt: new Date(Date.now() + 35 * 24 * 3600 * 1000),
        promptTokens: FieldValue.increment(prompt),
        outputTokens: FieldValue.increment(output),
        totalTokens: FieldValue.increment(total),
        modelUsage: {
          [modelKey]: {
            promptTokens: FieldValue.increment(prompt),
            outputTokens: FieldValue.increment(output),
          },
        },
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );

    const statsRef = this.db.collection("userStats").doc(uid);
    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(statsRef);
      if (!snap.exists) {
        tx.set(statsRef, {
          uid,
          email: (profile.email || "").slice(0, 320),
          displayName: (profile.displayName || profile.email || "Applicant").slice(0, 200),
          applicationCount: 0,
          masterCvUploaded: false,
          driveWorkspaceLinked: false,
          promptTokens: prompt,
          outputTokens: output,
          totalTokensUsed: total,
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
      } else {
        tx.update(statsRef, {
          promptTokens: FieldValue.increment(prompt),
          outputTokens: FieldValue.increment(output),
          totalTokensUsed: FieldValue.increment(total),
          updatedAt: FieldValue.serverTimestamp(),
        });
      }
    });
  }
}

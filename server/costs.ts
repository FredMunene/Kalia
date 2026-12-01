export interface ModelRate {
  model: string;
  effectiveFrom: string;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
}

export interface ModelCostSummary {
  model: string;
  promptTokens: number;
  outputTokens: number;
  costUsd: number;
  costKes: number;
  rateEffectiveFrom: string | null;
  inputUsdPerMillion: number | null;
  outputUsdPerMillion: number | null;
}

export interface DailyUsageDocument {
  day?: string;
  promptTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  modelUsage?: Record<string, { promptTokens?: number; outputTokens?: number }>;
}

export interface CostReport {
  fromDay: string;
  toDay: string;
  days: number;
  fxUsdToKes: number;
  fxAsOf: string;
  totals: {
    promptTokens: number;
    outputTokens: number;
    totalTokens: number;
    costUsd: number;
    costKes: number;
    unpricedTokens: number;
    activeUsers: number;
    costPerActiveUserKes: number;
    monthlyCostPerActiveUserKes: number;
  };
  models: ModelCostSummary[];
}

export const DEFAULT_MODEL_RATES: ModelRate[] = [
  { model: "gemini-4-hydrogen", effectiveFrom: "2026-11-30", inputUsdPerMillion: 1.5, outputUsdPerMillion: 7.5 },
  { model: "gemini-3.1-flash-lite", effectiveFrom: "2026-11-30", inputUsdPerMillion: 0.25, outputUsdPerMillion: 1.5 },
];

export function parseModelRates(raw?: string): ModelRate[] {
  if (!raw?.trim()) return DEFAULT_MODEL_RATES;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_MODEL_RATES;
    const rates = parsed.filter((item): item is ModelRate => {
      if (!item || typeof item !== "object") return false;
      const row = item as Partial<ModelRate>;
      return typeof row.model === "string" && row.model.length > 0
        && typeof row.effectiveFrom === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.effectiveFrom)
        && Number.isFinite(row.inputUsdPerMillion) && Number(row.inputUsdPerMillion) >= 0
        && Number.isFinite(row.outputUsdPerMillion) && Number(row.outputUsdPerMillion) >= 0;
    });
    return rates.length ? rates : DEFAULT_MODEL_RATES;
  } catch {
    return DEFAULT_MODEL_RATES;
  }
}

function keyDay(day: string | undefined): string {
  return day && /^\d{8}$/.test(day)
    ? `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`
    : "";
}

function rateForDay(model: string, day: string, rates: ModelRate[]): ModelRate | undefined {
  return rates
    .filter((rate) => rate.model === model && rate.effectiveFrom <= day)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
}

export function buildCostReport(
  rows: DailyUsageDocument[],
  options: { fromDay: string; toDay: string; days: number; fxUsdToKes: number; fxAsOf: string; rates: ModelRate[] }
): CostReport {
  const byModel = new Map<string, { promptTokens: number; outputTokens: number; costUsd: number; rateEffectiveFrom: string | null; inputUsdPerMillion: number | null; outputUsdPerMillion: number | null }>();
  let promptTokens = 0;
  let outputTokens = 0;
  let totalTokens = 0;
  let unpricedTokens = 0;
  const activeUsers = new Set<string>();

  for (const row of rows) {
    const date = keyDay(row.day);
    const models = row.modelUsage || {};
    if (!Object.keys(models).length) {
      const legacyPrompt = Math.max(0, Number(row.promptTokens || 0));
      const legacyOutput = Math.max(0, Number(row.outputTokens || 0));
      promptTokens += legacyPrompt;
      outputTokens += legacyOutput;
      totalTokens += Math.max(legacyPrompt + legacyOutput, Number(row.totalTokens || 0));
      unpricedTokens += Math.max(legacyPrompt + legacyOutput, Number(row.totalTokens || 0));
      continue;
    }

    activeUsers.add(String((row as DailyUsageDocument & { uid?: string }).uid || ""));
    for (const [model, usage] of Object.entries(models)) {
      const input = Math.max(0, Number(usage.promptTokens || 0));
      const output = Math.max(0, Number(usage.outputTokens || 0));
      promptTokens += input;
      outputTokens += output;
      totalTokens += input + output;
      const rate = rateForDay(model, date, options.rates);
      const current = byModel.get(model) || {
        promptTokens: 0,
        outputTokens: 0,
        costUsd: 0,
        rateEffectiveFrom: null,
        inputUsdPerMillion: null,
        outputUsdPerMillion: null,
      };
      current.promptTokens += input;
      current.outputTokens += output;
      if (rate) {
        current.costUsd += input * rate.inputUsdPerMillion / 1_000_000
          + output * rate.outputUsdPerMillion / 1_000_000;
        current.rateEffectiveFrom = current.rateEffectiveFrom === rate.effectiveFrom
          ? current.rateEffectiveFrom
          : current.rateEffectiveFrom ? "multiple" : rate.effectiveFrom;
        current.inputUsdPerMillion = current.inputUsdPerMillion === rate.inputUsdPerMillion
          ? current.inputUsdPerMillion
          : current.inputUsdPerMillion === null ? rate.inputUsdPerMillion : null;
        current.outputUsdPerMillion = current.outputUsdPerMillion === rate.outputUsdPerMillion
          ? current.outputUsdPerMillion
          : current.outputUsdPerMillion === null ? rate.outputUsdPerMillion : null;
      } else {
        unpricedTokens += input + output;
      }
      byModel.set(model, current);
    }
  }

  activeUsers.delete("");
  const models: ModelCostSummary[] = [...byModel.entries()].map(([model, usage]) => ({
    model,
    ...usage,
    costKes: usage.costUsd * options.fxUsdToKes,
  })).sort((a, b) => b.costUsd - a.costUsd);
  const costUsd = models.reduce((sum, row) => sum + row.costUsd, 0);
  const costKes = costUsd * options.fxUsdToKes;
  return {
    fromDay: options.fromDay,
    toDay: options.toDay,
    days: options.days,
    fxUsdToKes: options.fxUsdToKes,
    fxAsOf: options.fxAsOf,
    totals: {
      promptTokens,
      outputTokens,
      totalTokens,
      costUsd,
      costKes,
      unpricedTokens,
      activeUsers: activeUsers.size,
      costPerActiveUserKes: activeUsers.size ? costKes / activeUsers.size : 0,
      monthlyCostPerActiveUserKes: activeUsers.size ? costKes / activeUsers.size * 30 / options.days : 0,
    },
    models,
  };
}

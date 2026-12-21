import React, { useEffect, useMemo, useState } from "react";
import { getAppCheckHeader, getFirebaseIdToken } from "../services/googleAuth";

interface CostModelRow {
  model: string;
  promptTokens: number;
  outputTokens: number;
  costUsd: number;
  costKes: number;
  rateEffectiveFrom: string | null;
  inputUsdPerMillion: number | null;
  outputUsdPerMillion: number | null;
}

interface CostReport {
  fromDay: string;
  toDay: string;
  days: number;
  daysWithData?: number;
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
  models: CostModelRow[];
}

const money = (value: number, currency: string) => new Intl.NumberFormat("en-KE", {
  style: "currency", currency, maximumFractionDigits: currency === "KES" ? 2 : 4,
}).format(value);

export const AdminCostReport: React.FC = () => {
  const [days, setDays] = useState(30);
  const [report, setReport] = useState<CostReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [monthlyPriceKes, setMonthlyPriceKes] = useState("");
  const [paymentFeePercent, setPaymentFeePercent] = useState("");
  const [targetMarginPercent, setTargetMarginPercent] = useState(70);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    void (async () => {
      try {
        const token = await getFirebaseIdToken();
        if (!token) throw new Error("Sign in again to view the cost report.");
        const response = await fetch(`/api/admin/cost-report?days=${days}`, {
          headers: { Authorization: `Bearer ${token}`, ...(await getAppCheckHeader()) },
          cache: "no-store",
        });
        const isJson = (response.headers.get("content-type") || "").includes("application/json");
        const body = isJson ? await response.json().catch(() => null) : null;
        if (!response.ok || !body) {
          throw new Error(typeof body?.error === "string" ? body.error : `Report failed (HTTP ${response.status}).`);
        }
        if (!cancelled) setReport(body as CostReport);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load the cost report.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [days]);

  const priceMath = useMemo(() => {
    const cost = report?.totals.monthlyCostPerActiveUserKes || 0;
    const fee = Math.min(99, Math.max(0, Number(paymentFeePercent) || 0)) / 100;
    const margin = Math.min(99, Math.max(0, targetMarginPercent)) / 100;
    const denominator = 1 - fee - margin;
    // An empty fee field means 0%.
    const suggestedPrice = denominator > 0 ? cost / denominator : null;
    const currentPrice = Math.max(0, Number(monthlyPriceKes) || 0);
    const grossMargin = currentPrice > 0 ? ((currentPrice * (1 - fee) - cost) / currentPrice) * 100 : null;
    return { suggestedPrice, grossMargin };
  }, [report, monthlyPriceKes, paymentFeePercent, targetMarginPercent]);

  return (
    <section className="space-y-4 rounded-lg border border-slate-200 bg-slate-50/60 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">AI cost & pricing report</h3>
          <p className="mt-1 text-xs text-slate-500">Estimated Gemini token spend from the server usage ledger. Rates and FX are date-stamped.</p>
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-600">
          Period
          <select value={days} onChange={(event) => setDays(Number(event.target.value))} className="rounded-md border border-slate-300 bg-white px-2 py-1.5">
            <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
          </select>
        </label>
      </div>

      {loading ? <div className="py-5 text-center text-xs text-slate-500">Loading cost report…</div> : null}
      {error ? <div role="alert" className="rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">{error}</div> : null}
      {!loading && !error && report ? <>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-md border border-slate-200 bg-white p-3"><div className="text-xs text-slate-500">Estimated AI spend</div><div className="mt-1 font-mono text-xl font-semibold text-slate-900">{money(report.totals.costKes, "KES")}</div><div className="text-[11px] text-slate-500">{money(report.totals.costUsd, "USD")}</div></div>
          <div className="rounded-md border border-slate-200 bg-white p-3"><div className="text-xs text-slate-500">Active AI users</div><div className="mt-1 font-mono text-xl font-semibold text-slate-900">{report.totals.activeUsers.toLocaleString()}</div><div className="text-[11px] text-slate-500">{money(report.totals.costPerActiveUserKes, "KES")} per user in period</div></div>
          <div className="rounded-md border border-slate-200 bg-white p-3"><div className="text-xs text-slate-500">Tracked tokens</div><div className="mt-1 font-mono text-xl font-semibold text-slate-900">{report.totals.totalTokens.toLocaleString()}</div><div className="text-[11px] text-slate-500">{report.totals.promptTokens.toLocaleString()} in · {report.totals.outputTokens.toLocaleString()} out</div></div>
          <div className="rounded-md border border-slate-200 bg-white p-3"><div className="text-xs text-slate-500">Exchange rate</div><div className="mt-1 font-mono text-xl font-semibold text-slate-900">{report.fxUsdToKes.toFixed(2)} KSh/USD</div><div className="text-[11px] text-slate-500">Rate as of {report.fxAsOf}</div></div>
        </div>

        <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
          <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
            <table className="w-full text-left text-xs">
              <thead className="border-b bg-slate-50 text-slate-500"><tr><th className="px-3 py-2">Model</th><th className="px-3 py-2 text-right">Tokens in / out</th><th className="px-3 py-2 text-right">Est. cost (KSh)</th><th className="px-3 py-2 text-right">Rate date</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {report.models.length ? report.models.map((row) => <tr key={row.model}>
                  <td className="px-3 py-2 font-mono text-slate-800">{row.model}<div className="text-[10px] text-slate-400">${row.inputUsdPerMillion ?? "—"} in / ${row.outputUsdPerMillion ?? "—"} out per 1M</div></td>
                  <td className="px-3 py-2 text-right font-mono text-slate-600">{row.promptTokens.toLocaleString()} / {row.outputTokens.toLocaleString()}</td>
                  <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900">{money(row.costKes, "KES")}</td>
                  <td className="px-3 py-2 text-right text-slate-500">{row.rateEffectiveFrom || "Unpriced"}</td>
                </tr>) : <tr><td colSpan={4} className="px-3 py-5 text-center text-slate-500">No priced model usage in this period.</td></tr>}
              </tbody>
            </table>
          </div>

          <div className="space-y-3 rounded-md border border-slate-200 bg-white p-3">
            <div><h4 className="text-xs font-semibold text-slate-900">Subscription margin estimator</h4><p className="mt-1 text-[11px] text-slate-500">Assumes every active AI user is a paying subscriber; scales this period’s usage to a 30-day month.</p></div>
            <div className="grid grid-cols-3 gap-2">
              <label className="text-[11px] text-slate-500">Monthly price (KSh)<input type="number" min="0" placeholder="Enter price" value={monthlyPriceKes} onChange={(e) => setMonthlyPriceKes(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-xs text-slate-900" /></label>
              <label className="text-[11px] text-slate-500">Payment fee (%)<input type="number" min="0" max="99" step="0.1" placeholder="Enter fee" value={paymentFeePercent} onChange={(e) => setPaymentFeePercent(e.target.value)} className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-xs text-slate-900" /></label>
              <label className="text-[11px] text-slate-500">Target margin (%)<input type="number" min="0" max="99" step="1" value={targetMarginPercent} onChange={(e) => setTargetMarginPercent(Number(e.target.value))} className="mt-1 w-full rounded border border-slate-300 px-2 py-1.5 text-xs text-slate-900" /></label>
            </div>
            <div className="flex flex-wrap justify-between gap-2 border-t border-slate-100 pt-3 text-xs"><span className="text-slate-500">Estimated gross margin at entered price</span><strong className={(priceMath.grossMargin ?? -1) >= targetMarginPercent ? "text-emerald-700" : "text-amber-700"}>{priceMath.grossMargin === null ? "Enter a price" : `${priceMath.grossMargin.toFixed(1)}%`}</strong></div>
            <div className="flex flex-wrap justify-between gap-2 text-xs"><span className="text-slate-500">Price for target margin</span><strong className="text-slate-900">{priceMath.suggestedPrice === null ? "Check fee + margin" : `${money(priceMath.suggestedPrice, "KES")} / month`}</strong></div>
          </div>
        </div>
        <div className="flex flex-wrap justify-between gap-2 text-[10px] text-slate-500"><span>Period: {report.fromDay}–{report.toDay}. Token estimates exclude non-token charges and historical tokens without model attribution.</span><span>{report.totals.unpricedTokens.toLocaleString()} unpriced tokens</span></div>
      </> : null}
    </section>
  );
};

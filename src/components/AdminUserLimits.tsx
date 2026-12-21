import React, { useCallback, useEffect, useState } from "react";
import { getAppCheckHeader, getFirebaseIdToken } from "../services/googleAuth";
import type { UserStatsEntry } from "../types/career";

interface Limits { requestsPerDay: number; tokensPerDay: number; blocked: boolean }
interface Override { requestsPerDay?: number | null; tokensPerDay?: number | null; blocked?: boolean; note?: string }
interface UsageToday {
  day: string;
  defaults: { requestsPerDay: number; tokensPerDay: number };
  paused: boolean;
  users: Record<string, { requests: number; totalTokens: number; limits: Limits; override: Override | null }>;
}

async function adminFetch(path: string, init?: RequestInit) {
  const token = await getFirebaseIdToken();
  if (!token) throw new Error("Sign in again to manage limits.");
  const response = await fetch(path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(await getAppCheckHeader()) },
    cache: "no-store",
  });
  const isJson = (response.headers.get("content-type") || "").includes("application/json");
  const body = isJson ? await response.json().catch(() => null) : null;
  if (!response.ok || !body) throw new Error(typeof body?.error === "string" ? body.error : `Request failed (HTTP ${response.status}).`);
  return body;
}

const unlimited = (n: number) => (n === 0 ? "∞" : n.toLocaleString());
const pct = (used: number, limit: number) => (limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0);

/** Per-user AI regulation: today's usage against each user's limit, with overrides and blocking. */
export const AdminUserLimits: React.FC<{ stats: UserStatsEntry[] }> = ({ stats }) => {
  const [data, setData] = useState<UsageToday | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState({ requestsPerDay: "", tokensPerDay: "", blocked: false, note: "" });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      setData((await adminFetch("/api/admin/usage-today")) as UsageToday);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load today's usage.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const startEdit = (uid: string) => {
    const o = data?.users[uid]?.override;
    setForm({
      requestsPerDay: o?.requestsPerDay != null ? String(o.requestsPerDay) : "",
      tokensPerDay: o?.tokensPerDay != null ? String(o.tokensPerDay) : "",
      blocked: o?.blocked === true,
      note: o?.note || "",
    });
    setEditing(uid);
  };

  const save = async (uid: string) => {
    setSaving(true);
    setError("");
    try {
      await adminFetch(`/api/admin/users/${encodeURIComponent(uid)}/limits`, { method: "PUT", body: JSON.stringify(form) });
      setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the limits.");
    } finally {
      setSaving(false);
    }
  };

  // Everyone known from userStats, plus anyone with usage or an override today.
  const uids = Array.from(new Set([...stats.map((s) => s.uid), ...Object.keys(data?.users || {})]));
  const byUid = new Map(stats.map((s) => [s.uid, s]));
  const rows = uids
    .map((uid) => ({ uid, stat: byUid.get(uid), today: data?.users[uid] }))
    .sort((a, b) => (b.today?.totalTokens || 0) - (a.today?.totalTokens || 0));

  return (
    <section className="space-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">Per-user AI limits</h3>
          <p className="mt-1 text-xs text-slate-500">
            Today ({data?.day ? `${data.day.slice(0, 4)}-${data.day.slice(4, 6)}-${data.day.slice(6)}` : "UTC"}) against each user's daily limit.
            Defaults: {data ? `${unlimited(data.defaults.requestsPerDay)} requests · ${unlimited(data.defaults.tokensPerDay)} tokens` : "…"} per user. Empty = default, 0 = unlimited.
          </p>
        </div>
        <button type="button" onClick={() => void load()} className="rounded-md border border-slate-300 px-2.5 py-1 text-xs text-slate-700 hover:bg-slate-50">Refresh</button>
      </div>
      {data?.paused ? <div className="rounded-md border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800">AI is paused for everyone (AI_PAUSED is on).</div> : null}
      {error ? <div role="alert" className="rounded-md border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">{error}</div> : null}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b bg-slate-50 text-slate-500">
            <tr><th className="px-3 py-2">User</th><th className="px-3 py-2 text-right">Requests today</th><th className="px-3 py-2 text-right">Tokens today</th><th className="px-3 py-2">Status</th><th className="px-3 py-2" /></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.length === 0 ? <tr><td colSpan={5} className="px-3 py-5 text-center text-slate-500">No users yet.</td></tr> : rows.map(({ uid, stat, today }) => {
              const limits = today?.limits || (data ? { ...data.defaults, blocked: false } : null);
              const tokenPct = limits ? pct(today?.totalTokens || 0, limits.tokensPerDay) : 0;
              return (
                <React.Fragment key={uid}>
                  <tr>
                    <td className="px-3 py-2"><div className="font-medium text-slate-900">{stat?.displayName || "User"}</div><div className="font-mono text-[11px] text-slate-500">{stat?.email || uid}</div></td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{(today?.requests || 0).toLocaleString()} / {limits ? unlimited(limits.requestsPerDay) : "…"}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {(today?.totalTokens || 0).toLocaleString()} / {limits ? unlimited(limits.tokensPerDay) : "…"}
                      {limits && limits.tokensPerDay > 0 ? <div className="mt-1 ml-auto h-1 w-24 rounded bg-slate-100"><div className={`h-1 rounded ${tokenPct >= 90 ? "bg-rose-500" : tokenPct >= 60 ? "bg-amber-500" : "bg-emerald-600"}`} style={{ width: `${tokenPct}%` }} /></div> : null}
                    </td>
                    <td className="px-3 py-2">
                      {limits?.blocked ? <span className="font-semibold text-rose-700">Blocked</span> : today?.override ? <span className="text-amber-700">Custom limit</span> : <span className="text-slate-500">Default</span>}
                      {today?.override?.note ? <div className="text-[11px] text-slate-400">{today.override.note}</div> : null}
                    </td>
                    <td className="px-3 py-2 text-right"><button type="button" onClick={() => (editing === uid ? setEditing(null) : startEdit(uid))} className="rounded-md border border-slate-300 px-2 py-1 text-slate-700 hover:bg-slate-50">{editing === uid ? "Cancel" : "Edit"}</button></td>
                  </tr>
                  {editing === uid ? (
                    <tr className="bg-slate-50/60">
                      <td colSpan={5} className="px-3 py-3">
                        <div className="flex flex-wrap items-end gap-3">
                          <label className="text-[11px] text-slate-600">Requests / day<input inputMode="numeric" value={form.requestsPerDay} onChange={(e) => setForm({ ...form, requestsPerDay: e.target.value })} placeholder={`default ${data?.defaults.requestsPerDay ?? ""}`} className="mt-1 block w-32 rounded-md border border-slate-300 px-2 py-1" /></label>
                          <label className="text-[11px] text-slate-600">Tokens / day<input inputMode="numeric" value={form.tokensPerDay} onChange={(e) => setForm({ ...form, tokensPerDay: e.target.value })} placeholder={`default ${data?.defaults.tokensPerDay ?? ""}`} className="mt-1 block w-36 rounded-md border border-slate-300 px-2 py-1" /></label>
                          <label className="text-[11px] text-slate-600">Note<input value={form.note} maxLength={500} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Why (optional)" className="mt-1 block w-56 rounded-md border border-slate-300 px-2 py-1" /></label>
                          <label className="flex items-center gap-1.5 pb-1.5 text-[11px] font-medium text-rose-700"><input type="checkbox" checked={form.blocked} onChange={(e) => setForm({ ...form, blocked: e.target.checked })} />Block AI for this user</label>
                          <button type="button" disabled={saving} onClick={() => void save(uid)} className="rounded-md bg-slate-900 px-3 py-1.5 text-white disabled:opacity-50">{saving ? "Saving…" : "Save"}</button>
                          <button type="button" disabled={saving} onClick={() => { setForm({ requestsPerDay: "", tokensPerDay: "", blocked: false, note: "" }); }} className="rounded-md border border-slate-300 px-3 py-1.5 text-slate-700">Reset to default</button>
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </React.Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
};

import React, { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Copy, Check, Link2, Puzzle, RefreshCw, Store, Unplug } from "lucide-react";
import { FactItem, GeneratedDocumentEntry, ProfileDefaults } from "../types/career";
import {
  connectExtension,
  createManualPairingCode,
  disconnectExtension,
  EXTENSION_ID,
  EXTENSION_STORE_URL,
  ExtensionStatus,
  getExtensionStatus,
} from "../services/extensionBridge";

interface ExtensionConnectViewProps {
  profile: ProfileDefaults;
  facts: FactItem[];
  documents: GeneratedDocumentEntry[];
  extensionConnectedAt?: string;
}

export const ExtensionConnectView: React.FC<ExtensionConnectViewProps> = ({
  profile,
  facts,
  documents,
  extensionConnectedAt,
}) => {
  const [status, setStatus] = useState<ExtensionStatus>({ installed: false });
  const [busy, setBusy] = useState<"connect" | "disconnect" | "code" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manualCode, setManualCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const refreshStatus = useCallback(async () => {
    setStatus(await getExtensionStatus());
  }, []);

  useEffect(() => {
    refreshStatus();
    const onFocus = () => refreshStatus();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refreshStatus]);

  const handleConnect = async () => {
    setError(null);
    setMessage(null);
    setBusy("connect");
    try {
      const { email } = await connectExtension();
      setMessage(`Extension connected to ${email || "your account"}. It loads your latest facts each time you open it.`);
      await refreshStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not connect the extension.");
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    setError(null);
    setMessage(null);
    setBusy("disconnect");
    try {
      await disconnectExtension();
      setMessage("Extension disconnected and its cached data wiped from this browser.");
      await refreshStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reach the extension.");
    } finally {
      setBusy(null);
    }
  };

  const handleManualCode = async () => {
    setError(null);
    setBusy("code");
    try {
      setManualCode(await createManualPairingCode());
      setCopied(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create a connection code.");
    } finally {
      setBusy(null);
    }
  };

  const profilePopulatedCount = Object.values(profile).filter((v) => v.trim() !== "").length;
  const connectedHere = Boolean(status.connectedEmail);

  return (
    <div className="space-y-8 max-w-5xl">
      <section className="rounded-lg border border-slate-200 bg-white p-6 space-y-6">
        <div className="flex flex-col justify-between gap-6 md:flex-row md:items-center">
          <div className="space-y-2 max-w-2xl">
            <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
              <Puzzle className="h-3.5 w-3.5" />
              <span>Chrome Web Store · Auto-updating</span>
            </div>
            <h2 className="font-display text-xl font-semibold text-slate-900">Install & Connect the Chrome Extension</h2>
            <p className="text-sm leading-relaxed text-slate-600">
              Install CareerJogger from the Chrome Web Store, then connect it to this account once. The extension never stores a
              copy of your facts on disk: it reads them from your account when you open it on a job form.
            </p>
          </div>

          <div className="flex flex-col gap-2 shrink-0">
            {!status.installed && (
              <a
                href={EXTENSION_STORE_URL || undefined}
                target="_blank"
                rel="noreferrer"
                aria-disabled={!EXTENSION_STORE_URL}
                className={`inline-flex items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-4 py-2.5 text-xs font-semibold text-slate-900 hover:bg-slate-50 whitespace-nowrap ${
                  EXTENSION_STORE_URL ? "" : "pointer-events-none opacity-50"
                }`}
              >
                <Store className="h-4 w-4" /> 1. Add to Chrome
              </a>
            )}

            <button
              type="button"
              onClick={handleConnect}
              disabled={busy !== null || !status.installed}
              className="inline-flex items-center justify-center gap-2 rounded-md bg-slate-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:bg-slate-400 whitespace-nowrap"
            >
              {busy === "connect" ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Link2 className="h-4 w-4" />}
              {busy === "connect" ? "Connecting..." : connectedHere ? "Reconnect Extension" : "2. Connect Extension"}
            </button>

            {connectedHere && (
              <button
                type="button"
                onClick={handleDisconnect}
                disabled={busy !== null}
                className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                <Unplug className="h-3.5 w-3.5" /> Disconnect this browser
              </button>
            )}

            {!status.installed && EXTENSION_ID && (
              <button
                type="button"
                onClick={refreshStatus}
                className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                <RefreshCw className="h-3.5 w-3.5" /> I installed it — check again
              </button>
            )}
          </div>
        </div>

        {!EXTENSION_ID && (
          <div className="rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
            The extension ID is not configured for this deployment (VITE_EXTENSION_ID).
          </div>
        )}

        {message && (
          <div role="status" className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {message}
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-md border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
            {error}
          </div>
        )}

        <div className="grid grid-cols-2 gap-4 border-t border-slate-200 pt-5 sm:grid-cols-4">
          <div>
            <div className="text-xs text-slate-500">This browser</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
              {!status.installed ? "Not installed" : connectedHere ? `Connected (v${status.version})` : `Installed (v${status.version})`}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Last connected</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-900">
              {extensionConnectedAt ? new Date(extensionConnectedAt).toLocaleDateString() : "Never"}
            </div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Autofill profile fields</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">{profilePopulatedCount} / 11 ready</div>
          </div>
          <div>
            <div className="text-xs text-slate-500">Facts · Drive docs</div>
            <div className="mt-1 font-mono text-sm font-semibold text-slate-900 tabular-nums">
              {facts.length} · {documents.length}
            </div>
          </div>
        </div>

        <details className="border-t border-slate-200 pt-4 text-xs text-slate-600">
          <summary className="cursor-pointer font-medium text-slate-700">Connect button not working? Use a one-time code</summary>
          <div className="mt-3 space-y-2">
            <p>
              Create a single-use code, then paste it into the extension's side panel within 5 minutes. The code is useless after
              it is used once or expires.
            </p>
            <button
              type="button"
              onClick={handleManualCode}
              disabled={busy !== null}
              className="rounded border border-slate-300 bg-white px-3 py-1.5 font-medium text-slate-800 hover:bg-slate-50"
            >
              {busy === "code" ? "Creating..." : "Create one-time code"}
            </button>
            {manualCode && (
              <div className="flex items-center gap-2">
                <code className="rounded bg-slate-100 px-2 py-1 font-mono text-[11px] text-slate-900">{manualCode.code}</code>
                <button
                  type="button"
                  onClick={async () => {
                    await navigator.clipboard.writeText(manualCode.code);
                    setCopied(true);
                  }}
                  className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? "Copied" : "Copy"}
                </button>
                <span className="text-slate-500">expires {new Date(manualCode.expiresAt).toLocaleTimeString()}</span>
              </div>
            )}
          </div>
        </details>
      </section>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
          <h3 className="font-display text-base font-semibold text-slate-900">Permissions, explained</h3>
          <ul className="space-y-2 text-xs leading-relaxed text-slate-700">
            <li>
              <strong className="text-slate-900">Only when you click.</strong> The extension reads a job page only after you open
              its side panel on that tab. It does not run on other sites.
            </li>
            <li>
              <strong className="text-slate-900">Per-site permission.</strong> To keep working after you navigate, it asks once per
              job site (for example greenhouse.io). You can revoke this any time in Chrome's extension settings.
            </li>
            <li>
              <strong className="text-slate-900">Google Drive.</strong> Attaching CV PDFs asks for Google access to files created
              by CareerJogger only.
            </li>
          </ul>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-5 space-y-3">
          <h3 className="font-display text-base font-semibold text-slate-900">On a job application form</h3>
          <ul className="space-y-2.5 text-xs leading-relaxed text-slate-700">
            <li className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              <span>
                <strong className="text-slate-900">Autofill profile fields</strong> such as name, email, phone, links and work
                authorization.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              <span>
                <strong className="text-slate-900">Draft answers for review</strong> grounded in your facts. You check each draft
                before it is placed in the form.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
              <span>
                <strong className="text-slate-900">Attach Drive PDFs and log the application</strong> to your tracker.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <span>
                <strong className="text-slate-900">You submit.</strong> The extension never clicks submit or solves captchas.
              </span>
            </li>
          </ul>
        </section>
      </div>
    </div>
  );
};

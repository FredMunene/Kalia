import React, { useState } from "react";
import { Download, LogOut, ShieldAlert, Trash2 } from "lucide-react";
import type { User } from "firebase/auth";
import type {
  ApplicationLogEntry,
  FactItem,
  GeneratedDocumentEntry,
  ProfileDefaults,
} from "../types/career";
import { deleteAccount, revokeAllSessions } from "../services/accountApi";
import { logout, reauthenticate } from "../services/googleAuth";
import { disconnectExtension } from "../services/extensionBridge";

interface AccountViewProps {
  user: User;
  profile: ProfileDefaults;
  facts: FactItem[];
  applications: ApplicationLogEntry[];
  documents: GeneratedDocumentEntry[];
  onToast: (msg: string) => void;
}

export const AccountView: React.FC<AccountViewProps> = ({
  user,
  profile,
  facts,
  applications,
  documents,
  onToast,
}) => {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmText, setConfirmText] = useState("");

  const handleExport = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      account: { uid: user.uid, email: user.email, displayName: user.displayName },
      profile,
      facts,
      applications,
      generatedDocuments: documents,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `careerjogger-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleSignOutEverywhere = async () => {
    setError(null);
    setBusy("revoke");
    try {
      await disconnectExtension().catch(() => undefined);
      await revokeAllSessions();
      await logout();
      onToast("Signed out of every device and the Chrome extension.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign out everywhere.");
    } finally {
      setBusy(null);
    }
  };

  const handleDelete = async () => {
    setError(null);
    setBusy("delete");
    try {
      // The server requires a sign-in from the last 10 minutes.
      await reauthenticate();
      await disconnectExtension().catch(() => undefined);
      await deleteAccount();
      await logout().catch(() => undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not delete your account.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      {error && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">
          {error}
        </div>
      )}

      <section className="rounded-lg border border-slate-200 p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">What CareerJogger stores</h2>
        <ul className="list-disc space-y-1 pl-5 text-xs leading-relaxed text-slate-600">
          <li>Your profile, career facts, applications (including any saved job description) and saved answers, in Google Cloud Firestore, readable only by you.</li>
          <li>Generated CVs, cover letters and your tracker sheet, in <em>your</em> Google Drive. CareerJogger can only open files it created or that you picked.</li>
          <li>Daily AI usage counts, to enforce fair-use limits.</li>
          <li>Text you send for drafting is processed by Google Gemini and is not used to train models under the paid API terms.</li>
        </ul>
      </section>

      <section className="rounded-lg border border-slate-200 p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">Export your data</h2>
        <p className="text-xs text-slate-600">
          Download everything stored in your CareerJogger account as JSON ({facts.length} facts, {applications.length} applications,{" "}
          {documents.length} generated documents).
        </p>
        <button
          type="button"
          onClick={handleExport}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50"
        >
          <Download className="h-3.5 w-3.5" /> Download my data
        </button>
      </section>

      <section className="rounded-lg border border-slate-200 p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">Sign out everywhere</h2>
        <p className="text-xs text-slate-600">
          Ends every CareerJogger session, including the Chrome extension. Use this if you lost a device or connected the
          extension on a shared computer.
        </p>
        <button
          type="button"
          onClick={handleSignOutEverywhere}
          disabled={busy !== null}
          className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
        >
          <LogOut className="h-3.5 w-3.5" /> {busy === "revoke" ? "Signing out..." : "Sign out everywhere"}
        </button>
      </section>

      <section className="rounded-lg border border-red-200 bg-red-50/40 p-5 space-y-3">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-red-800">
          <ShieldAlert className="h-4 w-4" /> Delete account
        </h2>
        <p className="text-xs text-slate-700">
          Permanently deletes your CareerJogger account, profile, facts, applications, saved answers and usage records. Files in
          your Google Drive (generated CVs, cover letters, tracker sheet) stay in your Drive for you to keep or delete. This cannot be
          undone. You will be asked to sign in again to confirm.
        </p>
        <label className="block text-xs text-slate-700" htmlFor="delete-confirm">
          Type <span className="font-mono font-semibold">DELETE</span> to confirm
        </label>
        <input
          id="delete-confirm"
          value={confirmText}
          onChange={(e) => setConfirmText(e.target.value)}
          className="w-48 rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs"
          autoComplete="off"
        />
        <div>
          <button
            type="button"
            onClick={handleDelete}
            disabled={confirmText !== "DELETE" || busy !== null}
            className="inline-flex items-center gap-1.5 rounded-md bg-red-700 px-3 py-2 text-xs font-semibold text-white hover:bg-red-800 disabled:bg-red-300"
          >
            <Trash2 className="h-3.5 w-3.5" /> {busy === "delete" ? "Deleting..." : "Delete my account"}
          </button>
        </div>
      </section>
    </div>
  );
};

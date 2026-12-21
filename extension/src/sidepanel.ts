/**
 * Side panel UI. Stays open while the user works in the page. All network
 * calls go through the background worker; page access goes through
 * chrome.scripting into the active tab only.
 */
import { CONFIG } from "./config";
import { newRecordId, type Profile } from "./lib/fields";

interface Fact {
  id: string;
  category?: string;
  title?: string;
  detail?: string;
  metrics?: string;
  sourceFileName?: string;
}
interface AppRecord {
  id: string;
  company?: string;
  role?: string;
  siteLink?: string;
  location?: string;
  notes?: string;
  status?: string;
  jobDescription?: string;
  updatedAt?: string;
}
interface GenDoc {
  id: string;
  roleId?: string;
  docType?: string;
  company?: string;
  title?: string;
  googleDocId?: string;
  pdfFileName?: string;
}
interface Workspace {
  email: string;
  profile: Profile;
  masterCv: { googleDocId?: string; driveFileId?: string; mimeType?: string; fileName?: string } | null;
  sheetConfig: unknown;
  facts: Fact[];
  apps: AppRecord[];
  docs: GenDoc[];
}
interface ScannedField {
  id: string;
  label: string;
  fingerprint: string;
  value: string;
  isLongForm: boolean;
  maxLength?: number;
  section?: string;
  aboutOther?: boolean;
}
interface FrameScan {
  frameId: number;
  url: string;
  fields: ScannedField[];
  fileInputs: Array<{ id: string; label: string }>;
}
interface Draft {
  answer: string;
  gap?: string;
}
interface JobInfo {
  title: string;
  company: string;
  location: string;
  text: string;
  structured: boolean;
  formFields: number;
  url: string;
}
/** The job advert the user saved; kept for the browser session across tabs and sites. */
interface SavedJob {
  title: string;
  company: string;
  location: string;
  text: string;
  url: string;
  savedAt: number;
  /** The application this job was saved as. */
  appId: string;
  submitted?: boolean;
  /** Files attached to the application form for this job. */
  attached?: { cv?: AttachedFile; cover?: AttachedFile };
}
interface AttachedFile {
  name: string;
  fileId: string;
  url: string;
}
const SAVED_JOBS_KEY = "cj_saved_jobs";
const ACTIVE_JOB_KEY = "cj_active_job";

type BgResponse<T> = { ok: true; data: T } | { ok: false; error: string; needsReconnect?: boolean };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let workspace: Workspace | null = null;
let tabId: number | null = null;
let tabUrl = "";
let tabTitle = "";
/** Chrome hides a tab's address until the extension may read that site. */
let tabHidden = false;
const ALL_SITES = ["https://*/*", "http://*/*"];
let frames: FrameScan[] = [];
const drafts = new Map<string, Draft>();
let logId = newRecordId("ext");
let savedJob: SavedJob | null = null;
/** Files attached on this tab when no job is saved; recorded by Log application. */
let looseAttached: { cv?: AttachedFile; cover?: AttachedFile } = {};

// ---------------------------------------------------------------- helpers
async function bg<T>(msg: Record<string, unknown>): Promise<T> {
  const res = (await chrome.runtime.sendMessage(msg)) as BgResponse<T> | undefined;
  if (!res) throw new Error("The extension restarted. Try again.");
  if (!res.ok) {
    if (res.needsReconnect) showConnect(res.error);
    throw new Error(res.error);
  }
  return res.data;
}

function banner(text: string, ok = false) {
  const el = $("banner");
  el.textContent = text;
  el.classList.toggle("ok", ok);
  el.classList.toggle("hidden", !text);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

const key = (frameId: number, fieldId: string) => `${frameId}:${fieldId}`;

// ---------------------------------------------------------------- views
function showConnect(message?: string) {
  workspace = null;
  $("connectView").classList.remove("hidden");
  $("mainView").classList.add("hidden");
  $("account").textContent = "Not connected";
  if (message) banner(message);
}

function showMain() {
  $("connectView").classList.add("hidden");
  $("mainView").classList.remove("hidden");
}

async function loadWorkspace(fresh: boolean) {
  if (!fresh) {
    const cached = await bg<Workspace | null>({ type: "cachedWorkspace" }).catch(() => null);
    if (cached) {
      workspace = cached;
      renderAccount();
      renderFacts();
    }
  }
  try {
    $("account").textContent = `Syncing ${workspace?.email || ""}…`;
    workspace = await bg<Workspace>({ type: "loadWorkspace" });
    renderAccount();
    renderFacts();
    await restoreSavedJobs();
  } catch (err) {
    $("account").textContent = workspace ? `Offline copy · ${workspace.email}` : "Couldn't load your account";
    banner((err as Error).message);
  }
}

function renderAccount() {
  if (!workspace) return;
  $("account").textContent = `${workspace.email} · ${workspace.facts.length} facts`;
}

function renderFacts() {
  const list = $("factsList");
  list.replaceChildren();
  const q = $<HTMLInputElement>("factSearch").value.trim().toLowerCase();
  const facts = (workspace?.facts || []).filter((f) =>
    !q || [f.title, f.detail, f.category, f.metrics].some((v) => (v || "").toLowerCase().includes(q))
  );
  if (facts.length === 0) {
    list.append(el("div", "meta", "No facts yet. Add your Master CV in CareerJogger."));
    return;
  }
  for (const f of facts.slice(0, 100)) {
    const item = el("div", "item");
    item.append(
      el("div", "item-meta", `${f.category || "Fact"}${f.sourceFileName ? ` · ${f.sourceFileName}` : ""}`),
      el("div", "item-title", f.title || ""),
      el("div", "item-body", `${f.detail || ""}${f.metrics ? ` (${f.metrics})` : ""}`)
    );
    const copy = el("button", "btn-sm", "Copy");
    copy.type = "button";
    copy.addEventListener("click", async () => {
      await navigator.clipboard.writeText([f.title, f.detail, f.metrics].filter(Boolean).join(" — "));
      copy.textContent = "Copied";
      setTimeout(() => (copy.textContent = "Copy"), 1200);
    });
    item.append(copy);
    list.append(item);
  }
}

// ---------------------------------------------------------------- page access
async function refreshActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id ?? null;
  tabUrl = tab?.url || "";
  tabTitle = tab?.title || "";
  tabHidden = Boolean(tab) && !tab?.url;
  prefillLog();
}

async function inject(): Promise<boolean> {
  $("accessBox").classList.add("hidden");
  if (tabId !== null && tabHidden) {
    $("accessText").textContent =
      "CareerJogger can't see this page yet. Allow it to read the page you have open when you use it (one-time, works on every job site).";
    $("grantBtn").dataset.origin = "*";
    $("grantBtn").textContent = "Allow on job sites";
    $("accessBox").classList.remove("hidden");
    $("fillStatus").textContent = "";
    frames = [];
    renderQuestions();
    return false;
  }
  if (tabId === null || !/^https?:/.test(tabUrl)) {
    $("fillStatus").textContent = "Open a job application page to use autofill.";
    frames = [];
    renderQuestions();
    return false;
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ["content.js"] });
    return true;
  } catch {
    const origin = new URL(tabUrl).origin;
    $("accessText").textContent = `CareerJogger needs your permission to read this page on ${hostOf(tabUrl)} (to save the job or fill the form).`;
    $("grantBtn").dataset.origin = origin;
    $("grantBtn").textContent = "Allow on this site";
    $("accessBox").classList.remove("hidden");
    $("fillStatus").textContent = "";
    frames = [];
    renderQuestions();
    return false;
  }
}

async function scan() {
  if (!(await inject()) || tabId === null) return;
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    func: () => (globalThis as unknown as { __cj?: { scan: () => unknown } }).__cj?.scan() ?? null,
  });
  frames = results
    .filter((r) => r.result)
    .map((r) => ({ frameId: r.frameId, ...(r.result as Omit<FrameScan, "frameId">) }))
    .filter((f) => f.fields.length > 0 || f.fileInputs.length > 0);
  const total = frames.reduce((n, f) => n + f.fields.length, 0);
  const questions = frames.reduce((n, f) => n + f.fields.filter((x) => x.isLongForm).length, 0);
  $("fillStatus").textContent = `Found ${total} field(s), ${questions} written question(s).`;
  renderUploads();
  renderQuestions();
  await suggestSaveJob();
}

async function runInFrame<T>(frameId: number, func: (...args: never[]) => T, args: unknown[]): Promise<T | null> {
  if (tabId === null) return null;
  const injection = {
    target: { tabId, frameIds: [frameId] },
    func,
    args,
  } as unknown as chrome.scripting.ScriptInjection<unknown[], T>;
  const [res] = await chrome.scripting.executeScript(injection);
  return (res?.result as T) ?? null;
}

async function fillField(frameId: number, f: ScannedField, value: string): Promise<{ ok: boolean; reason?: string }> {
  const res = await runInFrame(
    frameId,
    ((id: string, fp: string, v: string) =>
      (globalThis as unknown as { __cj: { fill: (a: string, b: string, c: string, d: boolean) => unknown } }).__cj.fill(
        id,
        fp,
        v,
        true
      )) as never,
    [f.id, f.fingerprint, value]
  );
  return (res as { ok: boolean; reason?: string }) || { ok: false, reason: "Couldn't reach the page. Rescan." };
}

// ---------------------------------------------------------------- uploads
function renderUploads() {
  const box = $("uploads");
  box.replaceChildren();
  const slots = frames.flatMap((f) => f.fileInputs.map((s) => ({ ...s, frameId: f.frameId })));
  if (slots.length === 0 || !workspace) return;
  const item = el("div", "item");
  item.append(el("div", "item-title", `Upload fields (${slots.length})`));
  const row = el("div", "row");
  const cv = workspace.masterCv;
  const choices: Array<{ label: string; fileId: string; raw: boolean; fileName: string; docName: string; kind: "cv" | "cover" }> = [];
  if (cv && (cv.googleDocId || cv.driveFileId)) {
    choices.push({
      label: "Master CV",
      fileId: (cv.googleDocId || cv.driveFileId)!,
      raw: !cv.googleDocId && /pdf/i.test(cv.mimeType || cv.fileName || ""),
      fileName: `${(workspace.profile.fullName || "Master_CV").replace(/\s+/g, "_")}.pdf`,
      docName: cv.fileName || "Master CV",
      kind: "cv",
    });
  }
  const forJob = (d: GenDoc) => (savedJob?.appId && d.roleId === savedJob.appId ? 0 : 1);
  const docs = workspace.docs.filter((d) => d.googleDocId).sort((a, b) => forJob(a) - forJob(b));
  for (const d of docs.slice(0, 6)) {
    choices.push({
      label: `${forJob(d) === 0 ? "tailored " : ""}${d.docType === "coverLetter" ? "Cover" : "CV"}: ${d.company || d.title || ""}`,
      fileId: d.googleDocId!,
      raw: false,
      fileName: d.pdfFileName || "Document.pdf",
      docName: d.title || d.pdfFileName || "Tailored document",
      kind: d.docType === "coverLetter" ? "cover" : "cv",
    });
  }
  if (choices.length === 0) {
    item.append(el("div", "item-meta", "Add your Master CV in CareerJogger to attach PDFs here."));
    box.append(item);
    return;
  }
  for (const c of choices) {
    const btn = el("button", "btn-sm", `Attach ${c.label}`);
    btn.type = "button";
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.textContent = "Exporting…";
      try {
        const base64 = await bg<string>({ type: "exportPdf", fileId: c.fileId, isRawPdf: c.raw });
        const slot =
          slots.find((s) => (c.kind === "cover" ? /cover/i : /cv|resume|résumé/i).test(s.label)) || slots[0];
        const res = (await runInFrame(
          slot.frameId,
          ((id: string, name: string, mime: string, b64: string) =>
            (globalThis as unknown as { __cj: { attach: (a: string, b: string, c: string, d: string) => unknown } }).__cj.attach(
              id,
              name,
              mime,
              b64
            )) as never,
          [slot.id, c.fileName, "application/pdf", base64]
        )) as { ok: boolean; reason?: string } | null;
        await recordAttachment(c.kind, {
          name: c.docName.slice(0, 200),
          fileId: c.fileId,
          url: c.raw ? `https://drive.google.com/file/d/${c.fileId}/view` : `https://docs.google.com/document/d/${c.fileId}/edit`,
        });
        if (res?.ok) {
          btn.textContent = "Attached";
          banner(`Attached ${c.fileName} to "${slot.label}". Check it before submitting.`, true);
        } else {
          downloadPdf(base64, c.fileName);
          btn.textContent = "Downloaded";
          banner(res?.reason || "This site blocked attaching files; the PDF was downloaded instead.");
        }
      } catch (err) {
        btn.textContent = `Attach ${c.label}`;
        banner((err as Error).message);
      } finally {
        btn.disabled = false;
      }
    });
    row.append(btn);
  }
  item.append(row);
  box.append(item);
}

/** Remembers what was sent so Log application can record it on the application. */
async function recordAttachment(kind: "cv" | "cover", file: AttachedFile) {
  if (savedJob) await updateActiveJob({ attached: { ...(savedJob.attached || {}), [kind]: file } });
  else looseAttached = { ...looseAttached, [kind]: file };
}

function downloadPdf(base64: string, fileName: string) {
  const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------- saved job
// Every saved job is an application in CareerJogger (status Not Applied) from
// the moment it is saved, so nothing is lost when you move to another job.
// The panel keeps the recent ones for this browser session to switch between.
const MAX_SAVED_JOBS = 10;
/** Jobs the user removed from the panel (ids only), so restoring doesn't bring them back. */
const HIDDEN_JOBS_KEY = "cj_hidden_jobs";
let savedJobs: SavedJob[] = [];
/** A page that looked like a form: a second click on Save saves it anyway. */
let confirmFormSaveUrl = "";

/**
 * Session storage is wiped when the browser closes or the extension reloads,
 * so rebuild the list from applications saved with a job description that
 * haven't been submitted yet. The database is the source of truth.
 */
async function restoreSavedJobs() {
  if (!workspace) return;
  const hidden = new Set(((await chrome.storage.local.get(HIDDEN_JOBS_KEY))[HIDDEN_JOBS_KEY] as string[] | undefined) || []);
  const known = new Set(savedJobs.map((j) => j.appId));
  const restored = workspace.apps
    .filter((a) => a.jobDescription && a.status === "Not Applied" && !known.has(a.id) && !hidden.has(a.id))
    .sort((a, b) => (b.updatedAt || "").localeCompare(a.updatedAt || ""))
    .map<SavedJob>((a) => ({
      appId: a.id,
      title: a.role || "Job",
      company: a.company || "",
      location: a.location || "",
      text: a.jobDescription || "",
      url: a.siteLink || "",
      savedAt: Date.parse(a.updatedAt || "") || 0,
    }));
  if (restored.length === 0) return;
  savedJobs = [...savedJobs, ...restored].sort((a, b) => b.savedAt - a.savedAt).slice(0, MAX_SAVED_JOBS);
  if (!savedJob) savedJob = savedJobs[0] || null;
  await persistSavedJobs();
}

async function loadSavedJob() {
  const got = await chrome.storage.session.get([SAVED_JOBS_KEY, ACTIVE_JOB_KEY]);
  savedJobs = ((got[SAVED_JOBS_KEY] as SavedJob[] | undefined) || []).filter((j) => j && j.appId);
  savedJob = savedJobs.find((j) => j.appId === got[ACTIVE_JOB_KEY]) || savedJobs[0] || null;
  renderSavedJob();
}

async function persistSavedJobs() {
  await chrome.storage.session.set({ [SAVED_JOBS_KEY]: savedJobs, [ACTIVE_JOB_KEY]: savedJob?.appId || "" });
  renderSavedJob();
  prefillLog();
  renderUploads();
}

/** Updates the active job (and its copy in the list). */
async function updateActiveJob(patch: Partial<SavedJob>) {
  if (!savedJob) return;
  savedJob = { ...savedJob, ...patch };
  savedJobs = savedJobs.map((j) => (j.appId === savedJob!.appId ? savedJob! : j));
  await persistSavedJobs();
}

function renderSavedJob() {
  $("jobEmpty").classList.toggle("hidden", Boolean(savedJob));
  $("jobSaved").classList.toggle("hidden", !savedJob);
  const picker = $<HTMLSelectElement>("jobPicker");
  picker.classList.toggle("hidden", savedJobs.length < 2);
  picker.replaceChildren(
    ...savedJobs.map((j) => {
      const o = el("option", undefined, [j.title, j.company].filter(Boolean).join(" · ").slice(0, 80) || hostOf(j.url));
      o.value = j.appId;
      o.selected = j.appId === savedJob?.appId;
      return o;
    })
  );
  if (savedJobs.some((j) => sameUrl(j.url, tabUrl))) $("jobBox").classList.remove("suggest");
  if (!savedJob) return;
  $("jobTitle").textContent = [savedJob.title, savedJob.company].filter(Boolean).join(" · ") || "Job advert";
  const words = savedJob.text.split(/\s+/).filter(Boolean).length;
  const sent = [savedJob.attached?.cv?.name, savedJob.attached?.cover?.name].filter(Boolean).join(", ");
  $("jobMeta").textContent = `From ${hostOf(savedJob.url) || "this page"} · ${words.toLocaleString()} words · ${
    savedJob.submitted ? "logged as submitted" : "saved to your applications"
  }${sent ? ` · attached: ${sent}` : ""}`;
}

/**
 * Reads the top frame's job advert details. Stays in the side panel; the text
 * is only kept or sent after the user clicks Save this job.
 */
async function readJobInfo(): Promise<JobInfo | null> {
  if (tabId === null) return null;
  try {
    return (await runInFrame(
      0,
      (() => (globalThis as unknown as { __cj?: { jobInfo?: () => unknown } }).__cj?.jobInfo?.() ?? null) as never,
      []
    )) as JobInfo | null;
  } catch {
    return null;
  }
}

/** Highlights Save this job when the page looks like an advert not saved yet. */
async function suggestSaveJob() {
  const box = $("jobBox");
  box.classList.remove("suggest");
  if (tabId === null || savedJobs.some((j) => sameUrl(j.url, tabUrl))) return;
  let looksLikeAdvert = false;
  try {
    looksLikeAdvert = Boolean(
      await runInFrame(
        0,
        (() => (globalThis as unknown as { __cj?: { looksLikeAdvert?: () => boolean } }).__cj?.looksLikeAdvert?.() ?? false) as never,
        []
      )
    );
  } catch {
    return;
  }
  if (looksLikeAdvert) box.classList.add("suggest");
  $("jobHint").textContent = looksLikeAdvert
    ? "This page looks like a job advert. Save it to your applications so your answers and CV are tailored to it."
    : "On the job advert, click Save this job. It is added to your applications and used to tailor your answers and CV, even after you move to the application form.";
}

function sameUrl(a: string, b: string): boolean {
  const clean = (u: string) => u.split("#")[0].replace(/\/$/, "").toLowerCase();
  return Boolean(a && b) && clean(a) === clean(b);
}

/**
 * Asks for access to the current site. Must be called synchronously from the
 * click handler: Chrome only shows the prompt during a user gesture. Resolves
 * immediately (no prompt) when access was already granted.
 */
function requestSiteAccess(): Promise<boolean> {
  // Address hidden: Chrome won't say which site this is until access is granted,
  // so ask once for web pages in general. Still only read when you use the panel.
  if (tabHidden) return chrome.permissions.request({ origins: ALL_SITES }).catch(() => false);
  if (!/^https?:/.test(tabUrl)) return Promise.resolve(false);
  return chrome.permissions.request({ origins: [`${new URL(tabUrl).origin}/*`] }).catch(() => false);
}

async function saveJobFromPage(button: HTMLButtonElement, access: Promise<boolean>) {
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Saving…";
  try {
    const granted = await access;
    if (tabHidden && granted) await refreshActiveTab();
    if (!granted) {
      banner(
        tabHidden || !tabUrl
          ? "CareerJogger needs your permission to read this page. Click Save this job again and choose Allow."
          : `CareerJogger needs your permission to read ${hostOf(tabUrl)}. Click Save this job again and choose Allow.`
      );
      return;
    }
    if (!/^https?:/.test(tabUrl)) {
      banner("Open the job advert in this tab first, then click Save this job.");
      return;
    }
    if (!(await inject())) {
      banner(`Couldn't read ${hostOf(tabUrl)}. Reload the page and try again.`);
      return;
    }
    const info = await readJobInfo();
    if (!info || info.text.length < 200) {
      banner("Couldn't find a job description on this page. Open the job advert itself and try again.");
      return;
    }
    if (!info.structured && info.formFields >= 3 && confirmFormSaveUrl !== info.url) {
      confirmFormSaveUrl = info.url;
      banner(
        `This page looks like an application form (${info.formFields} fields), not the job advert. Save the advert page instead, or click ${original} again to save this page anyway.`
      );
      return;
    }
    confirmFormSaveUrl = "";
    const already = savedJobs.find((j) => sameUrl(j.url, info.url));
    if (already) {
      savedJob = already;
      await persistSavedJobs();
      banner("This job is already saved.", true);
      return;
    }
    const host = hostOf(info.url);
    const job: Omit<SavedJob, "appId"> = {
      title: info.title.replace(/\s*[|\-–—]\s*[^|\-–—]*$/, "").trim() || info.title || "Job",
      company: info.company || (host ? host.split(".")[0] : ""),
      location: info.location,
      text: info.text.slice(0, 20000),
      url: info.url,
      savedAt: Date.now(),
    };
    // Reuse an application already tracked for this advert instead of duplicating it.
    const existing = workspace?.apps.find((a) => a.siteLink && sameUrl(a.siteLink, info.url));
    const appId = existing?.id || newRecordId("ext");
    if (existing) {
      await bg({ type: "saveJobDescription", payload: { id: appId, jobDescription: job.text } });
    } else {
      await bg({
        type: "log",
        payload: {
          id: appId,
          mode: "draft",
          company: job.company,
          role: job.title,
          notes: "",
          url: job.url,
          cvVersion: "",
          jobDescription: job.text,
        },
      });
      workspace?.apps.push({ id: appId, company: job.company, role: job.title, siteLink: job.url });
    }
    savedJob = { ...job, appId };
    savedJobs = [savedJob, ...savedJobs.filter((j) => j.appId !== appId)].slice(0, MAX_SAVED_JOBS);
    await persistSavedJobs();
    banner(
      `Saved to your applications${info.text.length >= 20000 ? " (first 20,000 characters)" : ""}. It stays here while you go to the application form.`,
      true
    );
  } catch (err) {
    banner((err as Error).message);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function tailorForSavedJob() {
  if (!savedJob) return;
  const url = new URL(CONFIG.appOrigin);
  url.searchParams.set("studio", savedJob.appId);
  await chrome.tabs.create({ url: url.toString() });
  banner("Opened in CareerJogger with this job description. Draft your tailored CV there, then come back and click Refresh to attach it.", true);
}

function prefillLog() {
  const host = hostOf(tabUrl);
  const app = matchedApp();
  $<HTMLInputElement>("logCompany").value = savedJob?.company || app?.company || (host ? host.split(".")[0] : "");
  $<HTMLInputElement>("logRole").value = savedJob?.title || app?.role || tabTitle.slice(0, 120);
}

// ---------------------------------------------------------------- questions
function matchedApp(): AppRecord | undefined {
  if (!workspace || !tabUrl) return undefined;
  const clean = tabUrl.split(/[?#]/)[0].toLowerCase();
  const exact = workspace.apps.find((a) => a.siteLink && clean.startsWith(a.siteLink.split(/[?#]/)[0].toLowerCase()));
  if (exact) return exact;
  const host = hostOf(tabUrl).toLowerCase();
  return workspace.apps.find((a) => a.company && host.includes(a.company.toLowerCase().replace(/\s+/g, "")));
}

function renderQuestions() {
  const box = $("questions");
  box.replaceChildren();
  for (const frame of frames) {
    for (const q of frame.fields.filter((f) => f.isLongForm)) {
      const k = key(frame.frameId, q.id);
      const item = el("div", "item");
      if (q.section) item.append(el("div", "item-meta", q.section));
      item.append(el("div", "item-title", q.label));
      if (q.aboutOther) {
        item.append(
          el("div", "gap", "This question is about another person (for example your referee). Answer it yourself; CareerJogger won't draft or fill it.")
        );
        box.append(item);
        continue;
      }
      const area = el("textarea", "input");
      area.rows = 4;
      area.placeholder = "Draft appears here for you to review and edit…";
      area.value = drafts.get(k)?.answer ?? q.value ?? "";
      area.addEventListener("input", () => drafts.set(k, { ...(drafts.get(k) || {}), answer: area.value }));
      const gap = drafts.get(k)?.gap;
      const row = el("div", "row");
      const draftBtn = el("button", "btn-sm", "Draft");
      draftBtn.type = "button";
      draftBtn.addEventListener("click", () => draftQuestions([{ frame, field: q }], draftBtn));
      const insertBtn = el("button", "btn-sm", "Insert into form");
      insertBtn.type = "button";
      insertBtn.addEventListener("click", async () => {
        const res = await fillField(frame.frameId, q, area.value);
        banner(res.ok ? "Inserted. Review it on the page before submitting." : res.reason || "Couldn't insert.", res.ok);
      });
      row.append(draftBtn, insertBtn);
      item.append(area);
      if (gap) item.append(el("div", "gap", `Missing from your facts: ${gap}`));
      if (q.maxLength) item.append(el("div", "item-meta", `Limit: ${q.maxLength} characters`));
      item.append(row);
      box.append(item);
    }
  }
}

async function draftQuestions(targets: Array<{ frame: FrameScan; field: ScannedField }>, button: HTMLButtonElement) {
  if (!workspace || targets.length === 0) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = "Drafting…";
  try {
    let pageText = "";
    const top = frames.find((f) => f.frameId === 0);
    if (top) {
      pageText =
        ((await runInFrame(
          0,
          (() => (globalThis as unknown as { __cj: { pageText: () => string } }).__cj.pageText()) as never,
          []
        )) as string) || "";
    }
    const matched = matchedApp();
    // The saved advert is the real job description; the form page adds context
    // (company name, questions). Server caps the combined text at 15,000.
    const jobDescription = savedJob
      ? `${savedJob.text.slice(0, 12000)}\n\n--- Application page ---\n${pageText.slice(0, 3000)}`
      : pageText;
    const application = savedJob
      ? { company: savedJob.company, role: savedJob.title, location: savedJob.location, siteLink: savedJob.url }
      : matched
        ? { company: matched.company, role: matched.role, location: matched.location, siteLink: matched.siteLink, notes: matched.notes }
        : { siteLink: tabUrl, role: tabTitle };
    const data = await bg<{ drafts?: Array<{ questionId: string; answer: string; missingFactGap?: string }> }>({
      type: "draft",
      payload: {
        application,
        jobDescription,
        questions: targets.map((t) => ({
          id: key(t.frame.frameId, t.field.id),
          question: t.field.label,
          ...(t.field.maxLength ? { charLimit: t.field.maxLength } : {}),
        })),
        facts: workspace.facts,
        profile: workspace.profile,
      },
    });
    for (const d of data.drafts || []) {
      drafts.set(d.questionId, { answer: d.answer, gap: d.missingFactGap || undefined });
    }
    renderQuestions();
    banner(
      savedJob
        ? "Drafts ready, tailored to your saved job. Review and edit each one, then click Insert into form."
        : "Drafts ready. Tip: save the job advert first for better-matched answers. Review each one, then click Insert into form.",
      true
    );
  } catch (err) {
    banner((err as Error).message);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

// ---------------------------------------------------------------- wiring
async function init() {
  $("versionText").textContent = `Version ${CONFIG.version}`;
  const openApp = $<HTMLAnchorElement>("openAppLink");
  openApp.href = CONFIG.appOrigin;

  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((btn) =>
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      $(`tab-${btn.dataset.tab}`).classList.add("active");
    })
  );

  $("codeBtn").addEventListener("click", async () => {
    const code = $<HTMLInputElement>("codeInput").value.trim();
    if (!code) return;
    try {
      const { email } = await bg<{ email: string }>({ type: "pair", code });
      $<HTMLInputElement>("codeInput").value = "";
      banner(`Connected to ${email}.`, true);
      await start();
    } catch (err) {
      banner((err as Error).message);
    }
  });

  $("grantBtn").addEventListener("click", async () => {
    const origin = $("grantBtn").dataset.origin;
    if (!origin) return;
    const granted = await chrome.permissions
      .request({ origins: origin === "*" ? ALL_SITES : [`${origin}/*`] })
      .catch(() => false);
    if (granted) {
      await refreshActiveTab();
      await scan();
    }
  });

  $("refreshBtn").addEventListener("click", async () => {
    banner("");
    await loadWorkspace(true);
    await refreshActiveTab();
    await scan();
  });

  $("autofillBtn").addEventListener("click", async () => {
    if (!workspace) return;
    let filled = 0;
    let skippedOther = 0;
    for (const f of frames) {
      const res = (await runInFrame(
        f.frameId,
        ((p: Profile) => (globalThis as unknown as { __cj: { autofill: (x: Profile) => unknown } }).__cj.autofill(p)) as never,
        [workspace.profile]
      )) as { filled: number; skippedOther?: number } | null;
      filled += res?.filled || 0;
      skippedOther += res?.skippedOther || 0;
    }
    $("fillStatus").textContent =
      `Filled ${filled} profile field(s). Empty fields only; nothing was overwritten.` +
      (skippedOther ? ` Skipped ${skippedOther} field(s) about your referee or another person; fill those yourself.` : "");
  });

  $("draftAllBtn").addEventListener("click", () => {
    const targets = frames.flatMap((frame) =>
      frame.fields
        .filter((f) => f.isLongForm && !f.aboutOther && !drafts.get(key(frame.frameId, f.id))?.answer)
        .map((field) => ({ frame, field }))
    );
    if (targets.length === 0) {
      banner("No unanswered written questions found on this page.");
      return;
    }
    draftQuestions(targets.slice(0, 25), $<HTMLButtonElement>("draftAllBtn"));
  });

  $("factSearch").addEventListener("input", renderFacts);

  // requestSiteAccess() runs synchronously in the click so Chrome can show its prompt.
  $("saveJobBtn").addEventListener("click", () => saveJobFromPage($<HTMLButtonElement>("saveJobBtn"), requestSiteAccess()));
  $("replaceJobBtn").addEventListener("click", () => saveJobFromPage($<HTMLButtonElement>("replaceJobBtn"), requestSiteAccess()));
  $("clearJobBtn").addEventListener("click", async () => {
    // Removes it from this panel only; the application stays in CareerJogger.
    const removedId = savedJob?.appId;
    if (removedId) {
      const got = await chrome.storage.local.get(HIDDEN_JOBS_KEY);
      const hidden = ((got[HIDDEN_JOBS_KEY] as string[] | undefined) || []).filter((id) => id !== removedId);
      await chrome.storage.local.set({ [HIDDEN_JOBS_KEY]: [removedId, ...hidden].slice(0, 200) });
    }
    savedJobs = savedJobs.filter((j) => j.appId !== removedId);
    savedJob = savedJobs[0] || null;
    await persistSavedJobs();
    banner("Removed from this panel. It's still in your applications.", true);
    await suggestSaveJob();
  });
  $("jobPicker").addEventListener("change", async () => {
    savedJob = savedJobs.find((j) => j.appId === $<HTMLSelectElement>("jobPicker").value) || savedJob;
    await persistSavedJobs();
  });
  $("tailorBtn").addEventListener("click", () => tailorForSavedJob());

  $("logBtn").addEventListener("click", async () => {
    const btn = $<HTMLButtonElement>("logBtn");
    btn.disabled = true;
    $("logStatus").textContent = "Saving…";
    try {
      const reuse = savedJob && !savedJob.submitted ? savedJob.appId : null;
      const sent = savedJob?.attached || looseAttached;
      const res = await bg<{ alreadyLogged: boolean; sheet: string }>({
        type: "log",
        payload: {
          id: reuse || logId,
          existing: Boolean(reuse),
          jobDescription: savedJob?.text || "",
          jobUrl: savedJob?.url || "",
          attached: sent,
          company: $<HTMLInputElement>("logCompany").value.trim(),
          role: $<HTMLInputElement>("logRole").value.trim(),
          notes: $<HTMLTextAreaElement>("logNotes").value.trim(),
          url: tabUrl,
          cvVersion: sent.cv?.name || workspace?.masterCv?.fileName || "Master CV",
        },
      });
      const sheetNote =
        res.sheet === "updated" ? " and your Google Sheet" : res.sheet === "failed" ? " (Google Sheet not updated — sync it from the web app)" : "";
      $("logStatus").textContent = res.alreadyLogged ? "Already logged." : `Logged to CareerJogger${sheetNote}.`;
      logId = newRecordId("ext");
      $<HTMLTextAreaElement>("logNotes").value = "";
      if (savedJob && reuse) await updateActiveJob({ submitted: true });
      looseAttached = {};
    } catch (err) {
      // Same id is kept, so retrying can't create a duplicate.
      $("logStatus").textContent = `${(err as Error).message} You can retry safely.`;
    } finally {
      btn.disabled = false;
    }
  });

  $("disconnectBtn").addEventListener("click", async () => {
    await bg({ type: "disconnect" });
    savedJob = null;
    savedJobs = [];
    looseAttached = {};
    renderSavedJob();
    drafts.clear();
    frames = [];
    showConnect("Disconnected. Your session and cached data were removed from this browser.");
  });

  chrome.tabs.onActivated.addListener(async () => {
    drafts.clear();
    logId = newRecordId("ext");
    looseAttached = {};
    await refreshActiveTab();
    if (workspace) await scan();
  });
  chrome.tabs.onUpdated.addListener(async (id, info) => {
    if (id === tabId && info.status === "complete") {
      await refreshActiveTab();
      if (workspace) await scan();
    }
  });

  await start();
}

async function start() {
  const st = await bg<{ connected: boolean; email: string }>({ type: "status" });
  if (!st.connected) {
    showConnect();
    return;
  }
  showMain();
  await loadSavedJob();
  await loadWorkspace(false);
  await refreshActiveTab();
  await scan();
}

init().catch((err) => banner((err as Error).message));

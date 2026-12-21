/**
 * Injected on demand (chrome.scripting) into the active tab's frames only
 * after the user opens CareerJogger on that tab. It has no message listeners:
 * the extension calls the functions below via scripting.executeScript, so web
 * pages have no channel to talk to it.
 */
import { isLongFormQuestion, labelFingerprint, matchStandardProfileValue, type Profile } from "./lib/fields";

interface ScannedField {
  id: string;
  tag: string;
  type: string;
  label: string;
  fingerprint: string;
  value: string;
  isLongForm: boolean;
  maxLength?: number;
}

interface ScanResult {
  url: string;
  title: string;
  fields: ScannedField[];
  fileInputs: Array<{ id: string; label: string }>;
}

type FillableElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function randomId(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

function textOf(el: Element | null): string {
  return ((el as HTMLElement | null)?.innerText || el?.textContent || "").trim();
}

function getFieldLabel(el: Element): string {
  const aria = el.getAttribute("aria-label") || "";
  const labelledBy = (el.getAttribute("aria-labelledby") || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => textOf(document.getElementById(id)))
    .join(" ");
  const placeholder = el.getAttribute("placeholder") || "";
  let labelText = "";
  const id = el.getAttribute("id");
  if (id) labelText = textOf(document.querySelector(`label[for="${CSS.escape(id)}"]`));
  if (!labelText) labelText = textOf(el.closest("label"));
  if (!labelText) {
    const item = el.closest('[role="listitem"], fieldset');
    if (item) labelText = textOf(item.querySelector('[role="heading"], legend'));
  }
  if (!labelText) {
    const wrap = el.closest(".application-question, .field, .form-group, li, div");
    const lbl = wrap?.querySelector("label, .label, legend, h3, h4");
    if (lbl && lbl !== el) labelText = textOf(lbl);
  }
  return [labelText, labelledBy, aria, placeholder, el.getAttribute("name") || ""]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

function ensureId(el: Element): string {
  const existing = (el as HTMLElement).dataset.cjId;
  if (existing) return existing;
  const id = randomId();
  (el as HTMLElement).dataset.cjId = id;
  return id;
}

function isVisible(el: HTMLElement): boolean {
  if (el.offsetParent === null && getComputedStyle(el).position !== "fixed") return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function scan(): ScanResult {
  const fields: ScannedField[] = [];
  const fileInputs: ScanResult["fileInputs"] = [];
  const nodes = document.querySelectorAll<FillableElement>(
    'input:not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="checkbox"]):not([type="radio"]):not([type="password"]), textarea, select'
  );
  nodes.forEach((el) => {
    const label = getFieldLabel(el);
    if (el instanceof HTMLInputElement && el.type === "file") {
      fileInputs.push({ id: ensureId(el), label: label || "Resume / CV upload" });
      return;
    }
    if (!isVisible(el) || el.disabled || (el as HTMLInputElement).readOnly) return;
    const tag = el.tagName.toLowerCase();
    const maxLength = "maxLength" in el && el.maxLength > 0 ? el.maxLength : undefined;
    fields.push({
      id: ensureId(el),
      tag,
      type: (el as HTMLInputElement).type || tag,
      label: label || "Unlabelled field",
      fingerprint: labelFingerprint(label),
      value: el.value || "",
      isLongForm: tag !== "select" && isLongFormQuestion(tag, label),
      maxLength,
    });
  });
  return { url: location.href, title: document.title, fields, fileInputs };
}

function findField(id: string): FillableElement | null {
  return document.querySelector<FillableElement>(`[data-cj-id="${CSS.escape(id)}"]`);
}

function setNativeValue(el: FillableElement, value: string): boolean {
  if (el instanceof HTMLSelectElement) {
    const wanted = value.trim().toLowerCase();
    const option = Array.from(el.options).find(
      (o) => o.value.toLowerCase() === wanted || o.text.trim().toLowerCase() === wanted
    );
    if (!option) return false;
    value = option.value;
  }
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.dispatchEvent(new Event("blur", { bubbles: true }));
  return true;
}

/** Fill one field, refusing if the field is gone or its label changed since the scan. */
function fill(id: string, fingerprint: string, value: string, scroll: boolean) {
  const el = findField(id);
  if (!el) return { ok: false, reason: "That field is no longer on the page. Rescan and try again." };
  if (labelFingerprint(getFieldLabel(el)) !== fingerprint) {
    return { ok: false, reason: "The form changed since it was scanned. Rescan and try again." };
  }
  const ok = setNativeValue(el, value);
  if (ok && scroll) el.scrollIntoView({ behavior: "smooth", block: "center" });
  return ok ? { ok: true } : { ok: false, reason: "No matching option in that dropdown." };
}

function autofill(profile: Profile) {
  let filled = 0;
  for (const f of scan().fields) {
    if (f.isLongForm) continue;
    const el = findField(f.id);
    if (!el || el.value.trim()) continue;
    const val = matchStandardProfileValue(f.label, profile);
    if (val && setNativeValue(el, val)) filled++;
  }
  return { filled };
}

function attach(id: string, fileName: string, mimeType: string, base64: string) {
  const el = document.querySelector<HTMLInputElement>(`input[type="file"][data-cj-id="${CSS.escape(id)}"]`);
  if (!el) return { ok: false, reason: "Upload field not found. Rescan and try again." };
  try {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], fileName, { type: mimeType }));
    el.files = dt.files;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: Boolean(el.files && el.files.length > 0) };
  } catch {
    return { ok: false, reason: "This site blocked the file attachment. The PDF was downloaded instead." };
  }
}

function pageText(): string {
  return (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 15000);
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

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** HTML from JSON-LD to plain text. DOMParser builds an inert document: no scripts run. */
function htmlToText(html: string): string {
  const withBreaks = html.replace(/<\s*(br|\/p|\/li|\/h[1-6]|\/div)\b[^>]*>/gi, "\n");
  return new DOMParser().parseFromString(withBreaks, "text/html").body.textContent || "";
}

function findJobPosting(node: unknown): Record<string, unknown> | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = findJobPosting(n);
      if (hit) return hit;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const type = obj["@type"];
  if (type === "JobPosting" || (Array.isArray(type) && type.includes("JobPosting"))) return obj;
  return findJobPosting(obj["@graph"]);
}

/**
 * Reads the job advert on this page. Prefers schema.org JobPosting data, which
 * most job boards publish; otherwise the page's main text. Only returned to the
 * side panel; nothing is sent anywhere until the user clicks "Save this job".
 */
function jobInfo(): JobInfo {
  let title = "";
  let company = "";
  let jobLocation = "";
  let description = "";
  for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      const job = findJobPosting(JSON.parse(script.textContent || ""));
      if (!job) continue;
      title = str(job.title);
      const org = job.hiringOrganization as Record<string, unknown> | undefined;
      company = str(org?.name);
      const loc = (Array.isArray(job.jobLocation) ? job.jobLocation[0] : job.jobLocation) as Record<string, unknown> | undefined;
      const addr = loc?.address as Record<string, unknown> | undefined;
      jobLocation = [str(addr?.addressLocality), str(addr?.addressCountry)].filter(Boolean).join(", ");
      description = htmlToText(str(job.description));
      break;
    } catch {
      // Malformed JSON-LD: ignore and fall back to page text.
    }
  }
  const meta = (name: string) =>
    str(document.querySelector<HTMLMetaElement>(`meta[property="${name}"], meta[name="${name}"]`)?.content);
  // Best source first: the site's own structured description; else the main
  // content area if it holds real text; else the whole page.
  const mainText = document.querySelector<HTMLElement>('main, article, [role="main"]')?.innerText || "";
  const bodyText = document.body?.innerText || "";
  const structured = description.trim().length >= 150;
  const raw = structured ? description : mainText.trim().length >= 800 ? mainText : bodyText;
  const text = raw
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, 20000);
  const formFields = document.querySelectorAll(
    'input:not([type="hidden"]):not([type="search"]):not([type="submit"]):not([type="button"]), textarea, select'
  ).length;
  return {
    title: (title || meta("og:title") || document.title).slice(0, 200),
    company: (company || meta("og:site_name")).slice(0, 200),
    location: jobLocation.slice(0, 200),
    text,
    structured,
    formFields,
    url: location.href,
  };
}

/** Only a yes/no leaves the page: whether it looks like a job advert rather than a form. */
function looksLikeAdvert(): boolean {
  const info = jobInfo();
  return info.structured || (info.text.length > 1500 && info.formFields <= 3);
}

(globalThis as unknown as { __cj: unknown }).__cj = { scan, fill, autofill, attach, pageText, jobInfo, looksLikeAdvert };

import type { ApplicationLogEntry } from "../types/career";

/**
 * Pure mapping between application records and rows of the "Applications Log"
 * tab. The last column holds a stable CareerJogger ID so rows can be matched
 * regardless of sorting, inserted rows, or manual edits.
 */

export const LOG_HEADERS = [
  "Role",
  "Company",
  "Location",
  "Site link",
  "Application Deadline",
  "Submission Date",
  "Status",
  "Notes",
  "Company Profile",
  "Source",
  "other links",
  "interview-prep",
  "CareerJogger ID",
] as const;

export const ID_COLUMN_INDEX = LOG_HEADERS.length - 1; // column M
export const LOG_LAST_COLUMN = "M";

const VALID_ID = /^[a-zA-Z0-9_-]{1,120}$/;

/** cyrb53: small, fast, deterministic string hash (not cryptographic). */
function cyrb53(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

const norm = (v: string | undefined) => (v || "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Deterministic id for a row that has no CareerJogger ID yet, so pulling the
 * same sheet twice updates the same records instead of duplicating them.
 */
export function fingerprintId(role: string, company: string, siteLink: string, submissionDate: string): string {
  return `sheet_${cyrb53([norm(role), norm(company), norm(siteLink), norm(submissionDate)].join("|"))}`;
}

export function applicationToRow(a: ApplicationLogEntry): string[] {
  return [
    a.role || "",
    a.company || "",
    a.location || "",
    a.siteLink || "",
    a.deadline || "",
    a.submissionDate || "",
    a.status || "",
    a.notes || "",
    a.companyProfile || "",
    a.source || "",
    a.otherLinks || [a.cvDocUrl, a.coverDocUrl].filter(Boolean).join(" | "),
    a.interviewPrep || "",
    a.id,
  ];
}

export function rowId(row: string[]): string {
  const explicit = (row[ID_COLUMN_INDEX] || "").trim();
  if (VALID_ID.test(explicit)) return explicit;
  return fingerprintId(row[0] || "", row[1] || "", row[3] || "", row[5] || "");
}

export function rowToApplication(row: string[]): ApplicationLogEntry {
  const cell = (i: number) => (row[i] || "").trim();
  return {
    id: rowId(row),
    role: cell(0),
    company: cell(1),
    location: cell(2),
    siteLink: cell(3),
    deadline: cell(4),
    submissionDate: cell(5),
    status: cell(6) || "Not Applied",
    notes: cell(7),
    companyProfile: cell(8),
    source: cell(9) || "Google Sheet",
    otherLinks: cell(10),
    interviewPrep: cell(11),
  };
}

export const isBlankRow = (row: string[]) => !row.some((c) => (c || "").trim() !== "");

export interface SheetPushPlan {
  /** 1-based sheet row number → values to write in that row. */
  updates: Array<{ rowNumber: number; values: string[] }>;
  /** Rows to append below the existing data. */
  appends: string[][];
  /** Whether the header row must be (re)written. */
  writeHeader: boolean;
}

/**
 * Plans a non-destructive push: rows already in the sheet are updated in
 * place (matched by ID, or by fingerprint for rows without one), new
 * applications are appended, and rows that only exist in the sheet are left
 * untouched. Nothing is cleared.
 */
export function planSheetPush(existing: string[][], applications: ApplicationLogEntry[]): SheetPushPlan {
  const header = existing[0] || [];
  const writeHeader = LOG_HEADERS.some((h, i) => (header[i] || "") !== h);
  const rowById = new Map<string, number>();
  // Rows written before the ID column existed: match them by content so the
  // first push after upgrading claims them instead of appending duplicates.
  const legacyRowByFingerprint = new Map<string, number>();
  existing.slice(1).forEach((row, idx) => {
    if (isBlankRow(row)) return;
    const id = rowId(row);
    if (!rowById.has(id)) rowById.set(id, idx + 2);
    if (!VALID_ID.test((row[ID_COLUMN_INDEX] || "").trim()) && !legacyRowByFingerprint.has(id)) {
      legacyRowByFingerprint.set(id, idx + 2);
    }
  });

  const claimed = new Set<number>();
  const updates: SheetPushPlan["updates"] = [];
  const appends: string[][] = [];
  for (const app of applications) {
    const values = applicationToRow(app);
    let rowNumber = rowById.get(app.id);
    if (!rowNumber) {
      const fp = fingerprintId(app.role, app.company, app.siteLink, app.submissionDate);
      const legacy = legacyRowByFingerprint.get(fp);
      if (legacy && !claimed.has(legacy)) rowNumber = legacy;
    }
    if (rowNumber) claimed.add(rowNumber);
    if (rowNumber) {
      const current = existing[rowNumber - 1] || [];
      const changed = values.some((v, i) => (current[i] || "") !== v);
      if (changed) updates.push({ rowNumber, values });
    } else {
      appends.push(values);
    }
  }
  return { updates, appends, writeHeader };
}

/** Rows read from the sheet, de-duplicated by id (first occurrence wins). */
export function parseSheetRows(rows: string[][]): ApplicationLogEntry[] {
  const seen = new Set<string>();
  const out: ApplicationLogEntry[] = [];
  for (const row of rows.slice(1)) {
    if (isBlankRow(row)) continue;
    const app = rowToApplication(row);
    if (!app.company && !app.role) continue;
    if (seen.has(app.id)) continue;
    seen.add(app.id);
    out.push(app);
  }
  return out;
}

import { describe, expect, it } from "vitest";
import type { ApplicationLogEntry } from "../types/career";
import {
  applicationToRow,
  fingerprintId,
  LOG_HEADERS,
  parseSheetRows,
  planSheetPush,
  rowToApplication,
} from "./sheetRows";

const app = (id: string, extra: Partial<ApplicationLogEntry> = {}): ApplicationLogEntry => ({
  id,
  role: "Engineer",
  company: "Acme",
  location: "Remote",
  siteLink: "https://jobs.acme.com/1",
  deadline: "",
  submissionDate: "2026-11-01",
  status: "Submitted",
  notes: "",
  companyProfile: "",
  source: "Web",
  otherLinks: "",
  interviewPrep: "",
  ...extra,
});

const header = [...LOG_HEADERS];

describe("planSheetPush", () => {
  it("appends new applications and writes the header on an empty sheet", () => {
    const plan = planSheetPush([], [app("a1"), app("a2", { company: "Beta" })]);
    expect(plan.writeHeader).toBe(true);
    expect(plan.appends).toHaveLength(2);
    expect(plan.updates).toHaveLength(0);
  });

  it("updates rows in place by ID regardless of sort order and leaves unknown rows alone", () => {
    const existing = [
      header,
      ["Manual row", "Someone", "", "", "", "", "Interested", "", "", "", "", "", ""],
      applicationToRow(app("a2", { company: "Beta" })),
      applicationToRow(app("a1", { status: "Draft" })),
    ];
    const plan = planSheetPush(existing, [app("a1"), app("a2", { company: "Beta" })]);
    expect(plan.writeHeader).toBe(false);
    expect(plan.appends).toHaveLength(0);
    expect(plan.updates).toEqual([{ rowNumber: 4, values: applicationToRow(app("a1")) }]);
  });

  it("claims legacy rows without an ID column instead of duplicating them", () => {
    const legacyRow = applicationToRow(app("a1")).slice(0, 12);
    const plan = planSheetPush([header.slice(0, 12), legacyRow], [app("a1")]);
    expect(plan.appends).toHaveLength(0);
    expect(plan.updates).toEqual([{ rowNumber: 2, values: applicationToRow(app("a1")) }]);
  });
});

describe("pull", () => {
  it("uses the ID column when present", () => {
    expect(rowToApplication(applicationToRow(app("app_123"))).id).toBe("app_123");
  });

  it("derives a stable id for rows without one, so re-pulls don't duplicate", () => {
    const row = ["Engineer", "Acme", "", "https://x", "", "2026-01-01", "Submitted"];
    const first = rowToApplication(row).id;
    expect(first).toBe(fingerprintId("Engineer", "Acme", "https://x", "2026-01-01"));
    expect(rowToApplication([...row]).id).toBe(first);
  });

  it("ignores invalid IDs typed into the ID column", () => {
    const row = applicationToRow(app("x"));
    row[12] = "../../evil id";
    expect(rowToApplication(row).id).toMatch(/^sheet_/);
  });

  it("skips blank rows and de-duplicates by id", () => {
    const rows = [header, applicationToRow(app("a1")), [], applicationToRow(app("a1", { notes: "dup" }))];
    const parsed = parseSheetRows(rows);
    expect(parsed).toHaveLength(1);
    expect(parsed[0].notes).toBe("");
  });

  it("keeps formula-looking text as plain data", () => {
    const row = applicationToRow(app("a1", { role: '=IMPORTXML("http://evil")' }));
    expect(rowToApplication(row).role).toBe('=IMPORTXML("http://evil")');
  });
});

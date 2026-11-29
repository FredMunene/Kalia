import { describe, expect, it } from "vitest";
import { isLongFormQuestion, labelFingerprint, matchStandardProfileValue, newRecordId } from "./fields";

const profile = {
  fullName: "Ada Lovelace King",
  email: "ada@example.com",
  phone: "+44 1",
  location: "London",
  linkedinUrl: "https://linkedin.com/in/ada",
  workAuth: "UK citizen",
};

describe("matchStandardProfileValue", () => {
  it.each([
    ["First Name", "Ada"],
    ["Last name *", "Lovelace King"],
    ["Full name", "Ada Lovelace King"],
    ["Email address", "ada@example.com"],
    ["Mobile phone", "+44 1"],
    ["LinkedIn Profile", "https://linkedin.com/in/ada"],
    ["Are you legally authorized to work (visa sponsorship)?", "UK citizen"],
    ["Current city", "London"],
  ])("%s → %s", (label, expected) => expect(matchStandardProfileValue(label, profile)).toBe(expected));

  it("does not fill unrelated fields", () => {
    expect(matchStandardProfileValue("Company name", profile)).toBeNull();
    expect(matchStandardProfileValue("Are you willing to relocate to our city?", profile)).toBeNull();
  });
});

describe("helpers", () => {
  it("detects written questions", () => {
    expect(isLongFormQuestion("textarea", "Notes")).toBe(true);
    expect(isLongFormQuestion("input", "Describe a project you are proud of")).toBe(true);
    expect(isLongFormQuestion("input", "Email")).toBe(false);
  });

  it("fingerprints labels ignoring whitespace and case", () => {
    expect(labelFingerprint("  Why  US? ")).toBe(labelFingerprint("why us?"));
    expect(labelFingerprint("Why us?")).not.toBe(labelFingerprint("Why them?"));
  });

  it("creates ids that satisfy the Firestore rules and the background validator", () => {
    expect(newRecordId("ext")).toMatch(/^ext_[a-f0-9]{24}$/);
  });
});

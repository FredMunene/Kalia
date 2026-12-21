// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

type Cj = { jobInfo: () => { title: string; company: string; location: string; text: string; structured: boolean; formFields: number }; looksLikeAdvert: () => boolean };
const cj = () => (globalThis as unknown as { __cj: Cj }).__cj;

// jsdom has no layout, so innerText is undefined; mirror textContent for the test.
Object.defineProperty(HTMLElement.prototype, "innerText", {
  configurable: true,
  get(this: HTMLElement) {
    return this.textContent || "";
  },
});

beforeEach(async () => {
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  await import("./content");
});

describe("jobInfo", () => {
  it("reads a schema.org JobPosting and never runs markup from it", () => {
    const description = `<p>We build payments.</p><ul><li>${"Go and Postgres experience. ".repeat(20)}</li></ul><img src=x onerror="window.__pwned=1">`;
    const ld = document.createElement("script");
    ld.type = "application/ld+json";
    ld.textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@graph": [{ "@type": "Organization" }, {
        "@type": "JobPosting",
        title: "Senior Backend Engineer",
        hiringOrganization: { "@type": "Organization", name: "Acme" },
        jobLocation: { address: { addressLocality: "Nairobi", addressCountry: "KE" } },
        description,
      }],
    });
    document.head.append(ld);
    document.body.innerHTML = "<main>Apply now</main>";
    const info = cj().jobInfo();
    expect(info.title).toBe("Senior Backend Engineer");
    expect(info.company).toBe("Acme");
    expect(info.location).toBe("Nairobi, KE");
    expect(info.structured).toBe(true);
    expect(info.text).toContain("We build payments.");
    expect(info.text).not.toContain("<");
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    expect(cj().looksLikeAdvert()).toBe(true);
  });

  it("falls back to the main text and treats a form page as not an advert", () => {
    document.title = "Apply | Acme";
    document.body.innerHTML = `<main><h1>Apply</h1>${'<label>Q<input type="text"></label>'.repeat(6)}<textarea></textarea></main>`;
    const info = cj().jobInfo();
    expect(info.structured).toBe(false);
    expect(info.formFields).toBe(7);
    expect(cj().looksLikeAdvert()).toBe(false);
  });

  it("uses the whole page when the main area is short and there is no structured data", () => {
    document.body.innerHTML = `<main>Apply</main><div class="job">${"Design and ship backend services. ".repeat(40)}</div>`;
    const info = cj().jobInfo();
    expect(info.structured).toBe(false);
    expect(info.text).toContain("Design and ship backend services.");
    expect(info.text.length).toBeGreaterThan(1000);
  });

  it("ignores malformed JSON-LD and caps text at 20,000 characters", () => {
    const ld = document.createElement("script");
    ld.type = "application/ld+json";
    ld.textContent = "{not json";
    document.head.append(ld);
    document.body.innerHTML = `<article>${"Responsibilities include shipping. ".repeat(1000)}</article>`;
    const info = cj().jobInfo();
    expect(info.text.length).toBe(20000);
    expect(cj().looksLikeAdvert()).toBe(true);
  });
});

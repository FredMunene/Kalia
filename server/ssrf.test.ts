// @vitest-environment node
import { describe, expect, it } from "vitest";
import { assertPublicUrl, BlockedUrlError, fetchPublicPage, isBlockedAddress } from "./ssrf";

const resolveTo = (...ips: string[]) => async () => ips;

describe("isBlockedAddress", () => {
  it.each([
    "127.0.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "::1",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
  ])("blocks %s", (ip) => expect(isBlockedAddress(ip)).toBe(true));

  it.each(["8.8.8.8", "142.250.72.14", "2606:4700:4700::1111"])("allows %s", (ip) =>
    expect(isBlockedAddress(ip)).toBe(false)
  );
});

describe("assertPublicUrl", () => {
  it("rejects non-http schemes, credentials, odd ports and internal names", async () => {
    for (const url of [
      "file:///etc/passwd",
      "gopher://x",
      "http://user:pw@example.com",
      "http://example.com:22/",
      "http://localhost/",
      "http://metadata.google.internal/",
    ]) {
      await expect(assertPublicUrl(url, resolveTo("93.184.216.34"))).rejects.toBeInstanceOf(BlockedUrlError);
    }
  });

  it("rejects hosts that resolve to private addresses (incl. one of many)", async () => {
    await expect(assertPublicUrl("https://evil.test/", resolveTo("93.184.216.34", "10.0.0.5"))).rejects.toBeInstanceOf(
      BlockedUrlError
    );
  });

  it("rejects literal metadata IPs", async () => {
    await expect(assertPublicUrl("http://169.254.169.254/computeMetadata/v1/")).rejects.toBeInstanceOf(BlockedUrlError);
  });

  it("accepts public hosts", async () => {
    const url = await assertPublicUrl("https://jobs.example.com/123", resolveTo("93.184.216.34"));
    expect(url.hostname).toBe("jobs.example.com");
  });
});

describe("fetchPublicPage", () => {
  it("re-validates redirects and refuses to follow into private space", async () => {
    const fetchImpl = (async () =>
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } })) as typeof fetch;
    await expect(
      fetchPublicPage("https://jobs.example.com/", { fetchImpl, resolve: resolveTo("93.184.216.34") })
    ).rejects.toBeInstanceOf(BlockedUrlError);
  });

  it("caps the response size", async () => {
    const big = "a".repeat(5000);
    const fetchImpl = (async () =>
      new Response(big, { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
    const page = await fetchPublicPage("https://jobs.example.com/", {
      fetchImpl,
      resolve: resolveTo("93.184.216.34"),
      maxBytes: 1000,
    });
    expect(page.text.length).toBeLessThanOrEqual(1000);
  });

  it("ignores non-HTML responses", async () => {
    const fetchImpl = (async () =>
      new Response("{}", { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    const page = await fetchPublicPage("https://jobs.example.com/", { fetchImpl, resolve: resolveTo("93.184.216.34") });
    expect(page.ok).toBe(false);
  });
});

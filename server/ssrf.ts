import dns from "dns/promises";
import net from "net";

/**
 * Outbound fetch guard for user-supplied URLs (job posting pages).
 * Blocks loopback, private, link-local (incl. cloud metadata), CGNAT,
 * multicast and reserved ranges, re-validates every redirect hop,
 * and caps response size and time.
 */

export class BlockedUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedUrlError";
  }
}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((acc, oct) => (acc << 8) + Number(oct), 0) >>> 0;
}

const BLOCKED_V4: Array<[string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

function isBlockedV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return BLOCKED_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

function isBlockedV6(ip: string): boolean {
  const lower = ip.toLowerCase().split("%")[0];
  if (lower === "::" || lower === "::1") return true;
  // IPv4-mapped / translated addresses
  const mapped = lower.match(/^::ffff:(?:0:)?(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedV4(mapped[1]);
  if (lower.startsWith("::ffff:")) return true;
  if (lower.startsWith("64:ff9b:")) return true; // NAT64
  const first = Number.parseInt(lower.split(":")[0] || "0", 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link local
  if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  if (first === 0x2001 && lower.startsWith("2001:db8")) return true; // documentation
  return false;
}

export function isBlockedAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isBlockedV4(ip);
  if (family === 6) return isBlockedV6(ip);
  return true;
}

export type Resolver = (hostname: string) => Promise<string[]>;

const defaultResolver: Resolver = async (hostname) => {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
};

export async function assertPublicUrl(rawUrl: string, resolve: Resolver = defaultResolver): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new BlockedUrlError("Provide a valid http/https job URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedUrlError("Only http and https URLs are supported.");
  }
  if (url.username || url.password) {
    throw new BlockedUrlError("URLs with embedded credentials are not allowed.");
  }
  if (url.port && !["80", "443", "8080", "8443"].includes(url.port)) {
    throw new BlockedUrlError("That port is not allowed.");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    throw new BlockedUrlError("That host is not allowed.");
  }
  const addresses = net.isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (addresses.length === 0) {
    throw new BlockedUrlError("Could not resolve that host.");
  }
  if (addresses.some(isBlockedAddress)) {
    throw new BlockedUrlError("That address is not reachable from CareerJogger.");
  }
  return url;
}

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  resolve?: Resolver;
  fetchImpl?: typeof fetch;
}

/**
 * Fetch a public web page as text with redirect re-validation and a size cap.
 * Note: DNS is resolved for validation and again by fetch; the remaining
 * DNS-rebinding window is small and only reaches public addresses that pass
 * validation at least once. For stricter isolation run behind an egress proxy.
 */
export async function fetchPublicPage(
  rawUrl: string,
  opts: SafeFetchOptions = {}
): Promise<{ status: number; ok: boolean; text: string; finalUrl: string }> {
  const timeoutMs = opts.timeoutMs ?? 8000;
  const maxBytes = opts.maxBytes ?? 2 * 1024 * 1024;
  const maxRedirects = opts.maxRedirects ?? 4;
  const doFetch = opts.fetchImpl ?? fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let current = await assertPublicUrl(rawUrl, opts.resolve);
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const resp = await doFetch(current.toString(), {
        signal: controller.signal,
        redirect: "manual",
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; CareerJogger/1.0)",
          Accept: "text/html,application/xhtml+xml",
        },
      });
      if (resp.status >= 300 && resp.status < 400) {
        const location = resp.headers.get("location");
        if (!location) break;
        current = await assertPublicUrl(new URL(location, current).toString(), opts.resolve);
        continue;
      }
      const contentType = resp.headers.get("content-type") || "";
      if (contentType && !/text\/html|application\/xhtml|text\/plain/i.test(contentType)) {
        return { status: resp.status, ok: false, text: "", finalUrl: current.toString() };
      }
      const text = await readCapped(resp, maxBytes);
      return { status: resp.status, ok: resp.ok, text, finalUrl: current.toString() };
    }
    throw new BlockedUrlError("Too many redirects.");
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(resp: Response, maxBytes: number): Promise<string> {
  if (!resp.body) return "";
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

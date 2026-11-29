/**
 * Builds the Chrome Web Store package from extension/ into dist-extension/
 * and dist-extension.zip.
 *
 * Required env:
 *   EXTENSION_APP_URL   Public origin of the web app + API (e.g. https://app.careerjogger.com).
 *                       Falls back to APP_URL.
 * Optional env:
 *   EXTENSION_PUBLIC_KEY  Base64 public key to pin a stable extension ID for local/dev builds
 *                         (never set for the Web Store upload; the store assigns the key).
 *   EXTENSION_EXTRA_ORIGINS  Extra web origins allowed to message the extension (dev only).
 */
import "dotenv/config";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { build } from "esbuild";
import JSZip from "jszip";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const srcDir = path.join(root, "extension");
const outDir = path.join(root, "dist-extension");

const appUrlRaw = process.env.EXTENSION_APP_URL || process.env.APP_URL || "";
if (!/^https?:\/\//.test(appUrlRaw)) {
  console.error("Set EXTENSION_APP_URL (or APP_URL) to the web app origin, e.g. https://app.careerjogger.com");
  process.exit(1);
}
const appOrigin = new URL(appUrlRaw).origin;
const isProdOrigin = appOrigin.startsWith("https://");

const firebase = JSON.parse(fs.readFileSync(path.join(root, "firebase-applet-config.json"), "utf8")) as {
  apiKey: string;
  projectId: string;
  firestoreDatabaseId?: string;
  oAuthClientId?: string;
};
const baseManifest = JSON.parse(fs.readFileSync(path.join(srcDir, "manifest.base.json"), "utf8"));

const config = {
  apiBaseUrl: appOrigin,
  appOrigin,
  firebaseApiKey: firebase.apiKey,
  projectId: firebase.projectId,
  databaseId: firebase.firestoreDatabaseId || "(default)",
  oauthClientId: firebase.oAuthClientId || "",
  version: baseManifest.version as string,
};

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, "icons"), { recursive: true });

await build({
  entryPoints: {
    background: path.join(srcDir, "src/background.ts"),
    sidepanel: path.join(srcDir, "src/sidepanel.ts"),
    content: path.join(srcDir, "src/content.ts"),
  },
  outdir: outDir,
  bundle: true,
  format: "iife",
  target: "chrome116",
  minify: isProdOrigin,
  sourcemap: false,
  define: { __CJ_CONFIG__: JSON.stringify(config) },
  legalComments: "none",
});

for (const file of ["sidepanel.html", "sidepanel.css"]) {
  fs.copyFileSync(path.join(srcDir, "static", file), path.join(outDir, file));
}

// Icons: use extension/icons/*.png if present, otherwise generate placeholders.
for (const size of [16, 32, 48, 128]) {
  const custom = path.join(srcDir, "icons", `icon${size}.png`);
  const target = path.join(outDir, "icons", `icon${size}.png`);
  if (fs.existsSync(custom)) fs.copyFileSync(custom, target);
  else fs.writeFileSync(target, placeholderIcon(size));
}

const extraOrigins = (process.env.EXTENSION_EXTRA_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

const manifest = {
  ...baseManifest,
  externally_connectable: {
    matches: [appOrigin, ...extraOrigins].map((o) => `${new URL(o).origin}/*`),
  },
  ...(process.env.EXTENSION_PUBLIC_KEY ? { key: process.env.EXTENSION_PUBLIC_KEY } : {}),
};
fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));

const zip = new JSZip();
const addDir = (dir: string, prefix = "") => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) addDir(full, `${prefix}${entry.name}/`);
    else zip.file(`${prefix}${entry.name}`, fs.readFileSync(full));
  }
};
addDir(outDir);
const zipPath = path.join(root, `careerjogger-extension-${config.version}.zip`);
fs.writeFileSync(zipPath, await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));

console.log(`Built extension v${config.version} for ${appOrigin}`);
console.log(`  unpacked: ${path.relative(root, outDir)}/`);
console.log(`  package:  ${path.relative(root, zipPath)}`);
if (!config.oauthClientId) console.warn("  warning: no oAuthClientId; Drive PDF attach and Sheet logging will be unavailable.");

/** Minimal solid-colour PNG with a lighter inner square, so the build works before brand icons exist. */
function placeholderIcon(size: number): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const inset = Math.round(size * 0.28);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const inner = x >= inset && x < size - inset && y >= inset && y < size - inset;
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = inner ? 0xf8 : 0x0f;
      raw[o + 1] = inner ? 0xfa : 0x17;
      raw[o + 2] = inner ? 0xfc : 0x2a;
      raw[o + 3] = 0xff;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

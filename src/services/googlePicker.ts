import firebaseConfig from "../../firebase-applet-config.json";
import type { DriveFileEntry } from "../types/career";

/**
 * Google Picker: the user chooses files from their Drive, which grants
 * CareerJogger access to exactly those files under the drive.file scope.
 * Requires the Google Picker API enabled on the Cloud project; the browser
 * API key (VITE_GOOGLE_PICKER_API_KEY, falling back to the Firebase web key)
 * must allow the Picker API for the app's origin.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
declare global {
  interface Window {
    gapi?: { load: (lib: string, cb: { callback: () => void; onerror: () => void }) => void };
  }
}

let pickerLoader: Promise<void> | null = null;

function loadPicker(): Promise<void> {
  if ((window as any).google?.picker) return Promise.resolve();
  if (pickerLoader) return pickerLoader;
  pickerLoader = new Promise<void>((resolve, reject) => {
    const onGapi = () =>
      window.gapi!.load("picker", {
        callback: () => resolve(),
        onerror: () => reject(new Error("Could not load the Google Picker.")),
      });
    if (window.gapi) return onGapi();
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.onload = onGapi;
    script.onerror = () => {
      pickerLoader = null;
      reject(new Error("Could not load the Google Picker. Check your connection and retry."));
    };
    document.head.appendChild(script);
  });
  return pickerLoader;
}

const SUPPORTED_MIME_TYPES = [
  "application/vnd.google-apps.document",
  "application/vnd.google-apps.spreadsheet",
  "application/vnd.google-apps.presentation",
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "image/png",
  "image/jpeg",
  "image/webp",
].join(",");

export async function pickDriveFiles(
  accessToken: string,
  opts: { multiselect?: boolean; mimeTypes?: string; title?: string } = {}
): Promise<DriveFileEntry[]> {
  await loadPicker();
  const g = (window as any).google;
  const developerKey = (import.meta.env.VITE_GOOGLE_PICKER_API_KEY as string | undefined) || firebaseConfig.apiKey;
  const appId = (import.meta.env.VITE_GOOGLE_PROJECT_NUMBER as string | undefined) || firebaseConfig.messagingSenderId;

  return new Promise<DriveFileEntry[]>((resolve) => {
    const view = new g.picker.DocsView(g.picker.ViewId.DOCS)
      .setIncludeFolders(true)
      .setSelectFolderEnabled(false)
      .setMimeTypes(opts.mimeTypes || SUPPORTED_MIME_TYPES);
    let builder = new g.picker.PickerBuilder()
      .addView(view)
      .setOAuthToken(accessToken)
      .setDeveloperKey(developerKey)
      .setAppId(appId)
      .setOrigin(window.location.origin)
      .setTitle(opts.title || "Choose your CV and career documents")
      .setCallback((data: any) => {
        const action = data[g.picker.Response.ACTION];
        if (action === g.picker.Action.PICKED) {
          const docs = (data[g.picker.Response.DOCUMENTS] || []) as any[];
          resolve(
            docs.map((d) => ({
              id: d[g.picker.Document.ID],
              name: d[g.picker.Document.NAME],
              mimeType: d[g.picker.Document.MIME_TYPE],
              webViewLink: d[g.picker.Document.URL],
            }))
          );
        } else if (action === g.picker.Action.CANCEL) {
          resolve([]);
        }
      });
    if (opts.multiselect) builder = builder.enableFeature(g.picker.Feature.MULTISELECT_ENABLED);
    builder.build().setVisible(true);
  });
}

/** Let the user choose one existing Google Sheet, which grants drive.file access to it. */
export async function pickSpreadsheet(accessToken: string): Promise<DriveFileEntry | null> {
  const [file] = await pickDriveFiles(accessToken, {
    mimeTypes: "application/vnd.google-apps.spreadsheet",
    title: "Choose your job tracker sheet",
  });
  return file || null;
}

/**
 * Build-time configuration, injected by scripts/build-extension.ts via esbuild
 * `define`. Nothing here can be changed by web pages or stored session data.
 */
declare const __CJ_CONFIG__: {
  apiBaseUrl: string;
  appOrigin: string;
  firebaseApiKey: string;
  projectId: string;
  databaseId: string;
  oauthClientId: string;
  version: string;
};

export const CONFIG = __CJ_CONFIG__;

export const FIRESTORE_ROOT = `https://firestore.googleapis.com/v1/projects/${CONFIG.projectId}/databases/${encodeURIComponent(
  CONFIG.databaseId
)}/documents`;

export const DOC_PATH_PREFIX = `projects/${CONFIG.projectId}/databases/${CONFIG.databaseId}/documents`;

// drive.file covers Sheets API calls on the tracker sheet CareerJogger created
// or the user picked; no sensitive scope needed.
export const GOOGLE_SCOPES = ["https://www.googleapis.com/auth/drive.file"];

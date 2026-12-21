# CareerJogger launch runbook

The web app, API and Chrome extension ship from this repository. The extension is distributed only through the Chrome Web Store.

## 1. One-time Google Cloud and Firebase setup

| Item | Where | Notes |
| --- | --- | --- |
| Staging and production Firebase projects | Firebase console | Use separate projects. `firebase-applet-config.json` points at one, so keep a copy per environment and swap it in CI. |
| Service account role "Service Account Token Creator" | IAM, on the runtime service account | Needed by `createCustomToken` for extension pairing. |
| Firestore TTL policy on `usageDaily.expireAt` | Firestore → TTL | Deletes daily quota buckets after 35 days. |
| Firebase App Check with reCAPTCHA Enterprise | App Check | Set `VITE_RECAPTCHA_SITE_KEY`. Turn on `APP_CHECK_ENFORCE=true` once monitoring shows valid tokens. |
| Google Picker API enabled | APIs & Services | The browser key must allow the Picker API from the app origin. |
| OAuth consent screen | APIs & Services | Scope: `drive.file` only. It is non-sensitive and also covers the Docs and Sheets APIs for files the app created or the user picked, so no sensitive-scope verification is needed. Existing sheets are linked through the Google Picker. |
| OAuth web client | Credentials | Authorized JavaScript origins: the app origin. Authorized redirect URI: `https://<EXTENSION_ID>.chromiumapp.org/` (extension Drive access). |
| Admin users | `bun run set-admin you@example.com` | Grants the `admin` custom claim. No admin email is hard-coded anywhere. |
| AI cost report | `GEMINI_MODEL_RATES_JSON`, `USD_TO_KES_RATE`, `USD_TO_KES_RATE_AS_OF` | Admin Usage shows model-attributed token cost in USD/KSh and an editable subscription margin estimator. Update model prices and FX with their effective/as-of dates. |

## 2. Chrome Web Store

Work through these steps in order. The extension ID only exists after step 2.3, and steps 2.4 and later depend on it.

### 2.1 Developer account (one time)

1. Go to <https://chrome.google.com/webstore/devconsole> and sign in with the Google account that will own the listing. A shared team or brand account is better than a personal one.
2. Pay the one-time US$5 registration fee and accept the developer agreement.
3. **Account** tab:
   - Set the publisher display name ("CareerJogger").
   - Add a contact email and verify it. You cannot publish until the email is verified.
   - If you trade as a business in the EU, complete the trader declaration.
4. Optional: create a **Group publisher** so that more than one person can manage the item.

### 2.2 Build the first package

The store needs a ZIP before it creates the item. Build the ZIP against the **production** app origin, because the origin is fixed at build time:

```bash
EXTENSION_APP_URL=https://<production app origin> bun run build:extension
# → careerjogger-extension-3.0.0.zip
```

- Do **not** set `EXTENSION_PUBLIC_KEY` for a store build. The store assigns the key.
- Add real icons first: `extension/icons/icon16.png`, `icon32.png`, `icon48.png` and `icon128.png`. The 128 px icon should have about 16 px of transparent padding. The generated placeholders work for a draft but will not pass review as brand assets.

### 2.3 Create the item and get the extension ID

1. Click **New item** in the dev console and upload the ZIP.
2. The item is created as a draft. Its 32-character ID appears in the URL and under **Package**. It never changes, even across new uploads.
3. Write the ID down. Every later step needs it.

   **CareerJogger's ID: `oejogcgaidbiedckjibhgoffbicogdja`**. The OAuth redirect URI is `https://oejogcgaidbiedckjibhgoffbicogdja.chromiumapp.org/`.

### 2.4 Wire the ID into the backend

| Setting | Value |
| --- | --- |
| Server `EXTENSION_IDS` | `<id>` |
| Web build `VITE_EXTENSION_ID` | `<id>` |
| Web build `VITE_EXTENSION_STORE_URL` | `https://chromewebstore.google.com/detail/<id>` |
| Google Cloud → Credentials → OAuth web client → Authorized redirect URIs | `https://<id>.chromiumapp.org/` |

Redeploy the server and web app with these values **before** the extension goes live. Until then, pairing fails with "Origin not allowed".

### 2.5 Store listing tab

| Field | Suggested content |
| --- | --- |
| Name | CareerJogger — Job Application Autofill (taken from the manifest) |
| Summary (132 characters max) | Fill job applications from your verified career facts. Drafts answers for your review, attaches your CV, and logs each application. |
| Description | What it does, the fact that every draft is reviewed before it goes into a form, which sites it works on, and that a CareerJogger account is required. Don't use keyword stuffing, and don't use other companies' brand names except to state compatibility (for example "works on Greenhouse and Lever forms"). |
| Category | Productivity → Workflow & Planning |
| Language | English |
| Icon | 128×128 PNG (the same as `icon128.png`) |
| Screenshots | 1 to 5, 1280×800 or 640×400. Show the side panel on a sample job form: Fill tab, draft review, Log tab. Use only demo data, never a real CV. |
| Small promo tile | 440×280 PNG (required) |
| Marquee | 1400×560 (optional; only used if the item is featured) |
| Official URL / Homepage | The production app origin. The official URL must be verified in Google Search Console. |
| Support URL | A support page or `mailto:` link |

### 2.6 Privacy practices tab

**Single purpose**

> CareerJogger helps users complete job application forms using career facts they have saved in their CareerJogger account. It drafts answers for the user to review, inserts them only on request, attaches the user's CV and logs the application.

**Permission justifications**

| Permission | Justification |
| --- | --- |
| `activeTab` | Reads the job application form on the tab where the user opened CareerJogger, only after the user opens the side panel. |
| `scripting` | Injects the form scanner and filler into the active tab on demand. No content script runs on pages automatically. |
| `storage` | Keeps the user signed in (refresh token) and caches their profile for the browser session. |
| `sidePanel` | The extension's whole user interface is a side panel that stays open while the user fills a form. |
| `identity` | Lets the user grant Google Drive access to files CareerJogger created (scope `drive.file`) so their CV can be attached, and to update their own tracker sheet. |
| Host permissions (`https://*/*`, `http://*/*`, optional) | Job forms are hosted on thousands of employer and applicant-tracking domains, so the site list cannot be fixed in advance. Access is requested one site at a time, only when the user clicks **Allow on this site**, and the user can revoke it. Needed for forms inside iframes and for keeping access across page reloads. |

**Remote code:** "No, I am not using remote code." All JavaScript is bundled in the package. The API returns only JSON data.

**Data usage: tick these**

- **Personally identifiable information:** name, email, phone and location from the user's profile, used to fill forms.
- **Personal communications:** not collected. Leave unticked.
- **Website content:** form question labels and page text, sent to the CareerJogger API to draft answers when the user asks.
- **Authentication information:** the extension's own CareerJogger session token.

Leave the rest unticked (health, financial, location tracking, web history, user activity).

**Certify all three statements**

- Data is not sold to third parties.
- Data is not used or transferred for purposes unrelated to the single purpose.
- Data is not used to determine creditworthiness or for lending.

**Privacy policy URL:** a public HTTPS page on your domain, built from `docs/PRIVACY_POLICY.md` after legal review. It must name the data above and say that Google user data is used under the Limited Use requirements. The URL is required before you can submit.

### 2.7 Test instructions tab (for the reviewer)

The extension does nothing without an account, so reviewers need a path through it. Without one, a rejection for "functionality not reproducible" is likely.

1. Create a dedicated reviewer Google account. Do not use a personal account.
2. Seed it with sample facts and a demo CV.
3. In the test instructions, give the account's login details and these steps:
   1. Sign in at the app URL.
   2. Go to **Chrome Extension → Connect**.
   3. Open any public job form, for example a Greenhouse demo posting.
   4. Click the toolbar icon, then **Allow on this site**.
   5. Click **Fill** and review a draft.
4. Keep the account's 2-step verification off, or give a backup code. Rotate the password after review.

### 2.8 Distribution tab and submit

1. **Visibility:**
   - Start with **Unlisted**, so only people with the link can install, for a beta group.
   - Or start with **Private** plus trusted testers, giving them by email address.
2. **Regions:** all regions, unless legal advice says otherwise.
3. **Pricing:** free.
4. Click **Submit for review**.
   - Leave "Publish automatically after approval" off for the first release, so you can deploy the backend config first.
   - Review usually takes 1 to 3 days. Broad optional host permissions can lengthen it.
5. After approval, click **Publish**. Then do an end-to-end check: install from the store, pair, fill, attach and log.
6. Once beta feedback is in, switch visibility to **Public**.

### 2.9 Updates

1. Bump `version` in `extension/manifest.base.json`. Every upload must have a higher version number.
2. Rebuild the ZIP and upload it under **Package → Upload new package**, then submit.
3. Use a **staged (percentage) rollout** for risky changes.
4. Never add a required permission without a plan for it. Chrome disables the extension for existing users until they accept the new permission. Add permissions as optional ones instead.

## 3. Release order (every release)

Each step must keep working with the previous version of the next step.

1. **Firestore rules:** `firebase deploy --only firestore:rules`. Only loosen rules at this step; tighten them in a later release, once old clients are gone.
2. **Server:** `bun run build` then deploy `dist-server/` and `dist/` (`bun run start`).
3. **Web app:** ships with the server.
4. **Extension:** upload the new ZIP. Store review takes about 1 to 3 days; clients auto-update within about a day of approval.
5. When an extension version must be retired, raise `MIN_EXTENSION_VERSION` on the server. Older extensions are told to update (HTTP 426).

CI (`.github/workflows/ci.yml`) runs type checks, unit tests, the builds, and the Firestore rules tests against the emulator on every pull request.

## 4. Rollback

| Component | How |
| --- | --- |
| Rules | Redeploy the previous `firestore.rules` from git (keep every release tagged). |
| Server and web app | Redeploy the previous image or revision (Cloud Run: shift traffic to the previous revision). |
| Extension | The Web Store has no instant rollback. Publish a higher version number built from the previous tag. Meanwhile, raise `MIN_EXTENSION_VERSION` to block the bad build server-side (users see "update the extension"). |
| Security incident | `revokeRefreshTokens` per affected user (Account → **Sign out everywhere**, or the Admin SDK) ends their web and extension sessions. |

## 5. Migrating existing users

- **Old unpacked extension (v2.x, Developer mode):** it can no longer pair; the `window.postMessage` bridge is gone from the web app. Ask users to remove it from `chrome://extensions` and install from the store. Its stored refresh token was exposed to web pages, so run a one-off script that calls `revokeRefreshTokens` for every user whose `users/{uid}.extensionConnectedAt` was set before this release.
- **Saved Q&As:** new Q&As are stored in `users/{uid}/savedQAs`. Legacy `savedQAs` arrays on application documents remain readable and are shown alongside the new ones, but are no longer written.
- **Token usage:** `userStats` token counters are now server-written. Historical client-written counts remain as they were.
- **AI cost report:** cost attribution begins when model-level usage tracking is deployed. Earlier daily token totals remain visible as unpriced because the model cannot be reconstructed safely. Rates use the standard paid-tier token prices; the report excludes non-token charges and provider-specific discounts.
- **Google Sheets:** the first push after upgrading adds a **CareerJogger ID** column (M) and matches existing rows by content, so no duplicates are created. Rows added by hand are never deleted.
- **Drive:** files picked under the old `drive.readonly` scope must be picked again in the Picker before they can be re-imported.

## 6. Known limits / post-launch backlog

- In-memory per-minute rate limiting is per server instance; daily quotas are global (Firestore). Add a shared limiter (for example Redis or Cloud Armor) if abuse appears.
- After **Sign out everywhere**, Firestore still accepts already-issued ID tokens for up to one hour; the API rejects them immediately.
- The extension supports Chrome, Edge and Brave (Chromium 116+). Firefox and Safari are not supported.
- `signInWithPopup` with `authDomain` on `firebaseapp.com` can fail under third-party storage partitioning. Serve the auth helper from the app's own domain before relying on Safari.

## 7. Setup status (project `gen-lang-client-0465446971`)

| Item | Status |
| --- | --- |
| Chrome Web Store item `oejogcgaidbiedckjibhgoffbicogdja` (draft) | Created. Publisher verification submitted. |
| APIs: Picker, Sheets, Docs, Drive, IAM Credentials, reCAPTCHA Enterprise, App Check | Enabled |
| reCAPTCHA key `6LeMIjwuAAAAAEk1ejJ3Jx5ZwM2ahqQDdB49Axa7`, registered with App Check | Done. Allowed: `localhost`, `careerjogger.gitongacode.co.ke`. Not enforced. |
| Token Creator role on `firebase-adminsdk-fbsvc` | Done |
| Local admin key at `~/.config/careerjogger/sa.json` | Done (outside the repo) |
| Firestore rules | Deployed 2026-12-02 |
| OAuth scope: `drive.file` only (`drive.readonly`, `documents`, `spreadsheets` removed) | Done |
| OAuth redirect URI for the extension | Done and checked |
| Branding, Audience (Testing, test users added) | Done |
| TTL on `usageDaily.expireAt` | **Blocked: billing account not active** |
| Production domain | `careerjogger.gitongacode.co.ke` (DNS not working yet: Cloudflare refuses queries for the zone) |
| Hosting | Cloud Run (`Dockerfile`), waiting on billing |
| OAuth verification and store submission | Waiting on the production domain and privacy policy URL |

**Before publishing `public/privacy.html`:** it states that daily usage counters are deleted after 35 days and that Gemini data is not used for training. Both hold only once (1) billing is active on the project that owns the Gemini API key (the paid tier; the free tier may use data to improve Google products) and (2) the `usageDaily.expireAt` TTL policy is enabled. Do not submit the policy URL to the Chrome Web Store or to OAuth verification until both are true.

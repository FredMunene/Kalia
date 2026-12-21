/**
 * Firestore security rules tests. Run with:
 *   bun run test:rules
 * (starts the Firestore emulator via firebase-tools and runs this suite).
 */
import fs from "fs";
import path from "path";
import { afterAll, beforeAll, beforeEach, describe, it } from "vitest";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from "firebase/firestore";

let env: RulesTestEnvironment;

const verified = (uid: string, extra: Record<string, unknown> = {}) =>
  env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: true, ...extra }).firestore();
const unverified = (uid: string) =>
  env.authenticatedContext(uid, { email: `${uid}@example.com`, email_verified: false }).firestore();

function userDoc(uid: string) {
  return {
    uid,
    email: `${uid}@example.com`,
    displayName: uid,
    profile: {},
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function fact(id: string, ownerId: string) {
  return {
    id,
    ownerId,
    category: "Projects",
    title: "Built a thing",
    detail: "Shipped it",
    verified: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function application(id: string, ownerId: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    ownerId,
    company: "Acme",
    role: "Engineer",
    status: "Submitted",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...extra,
  };
}

function stats(uid: string, extra: Record<string, unknown> = {}) {
  return {
    uid,
    email: `${uid}@example.com`,
    displayName: uid,
    applicationCount: 0,
    masterCvUploaded: false,
    driveWorkspaceLinked: false,
    promptTokens: 0,
    outputTokens: 0,
    totalTokensUsed: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...extra,
  };
}

const qa = (i: number) => ({ id: `qa${i}`, question: "Why?", answer: "Because.", updatedAt: "2026-01-01" });

beforeAll(async () => {
  const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
  env = await initializeTestEnvironment({
    projectId: "demo-careerjogger",
    firestore: {
      host,
      port: Number(port),
      rules: fs.readFileSync(path.resolve(__dirname, "../../firestore.rules"), "utf8"),
    },
  });
});

afterAll(async () => {
  await env?.cleanup();
});

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "users/alice"), { ...userDoc("alice"), createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
    await setDoc(doc(db, "users/alice/facts/f1"), { ...fact("f1", "alice"), createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
    await setDoc(doc(db, "users/alice/applications/a1"), {
      ...application("a1", "alice"),
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    });
    await setDoc(doc(db, "userStats/alice"), { ...stats("alice"), createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
  });
});

describe("user workspace", () => {
  it("lets a verified owner create their workspace", async () => {
    await assertSucceeds(setDoc(doc(verified("bob"), "users/bob"), userDoc("bob")));
  });

  it("rejects ghost RBAC fields", async () => {
    await assertFails(setDoc(doc(verified("bob"), "users/bob"), { ...userDoc("bob"), isAdmin: true }));
  });

  it("rejects unverified emails", async () => {
    await assertFails(setDoc(doc(unverified("bob"), "users/bob"), userDoc("bob")));
  });

  it("blocks cross-tenant reads", async () => {
    await assertFails(getDoc(doc(verified("mallory"), "users/alice")));
  });

  it("requires updatedAt to be the server time", async () => {
    const db = verified("alice");
    await assertFails(updateDoc(doc(db, "users/alice"), { displayName: "A", updatedAt: Timestamp.fromDate(new Date(2000, 1, 1)) }));
    await assertSucceeds(updateDoc(doc(db, "users/alice"), { displayName: "A", updatedAt: serverTimestamp() }));
  });

  it("saves the master CV on a fully populated workspace (rules evaluation limit regression)", async () => {
    const s = (n: number) => "x".repeat(n);
    const full = {
      ...userDoc("alice"),
      profile: {
        fullName: s(30), email: "alice@example.com", phone: s(12), location: s(20), headline: s(80),
        linkedinUrl: s(40), githubUrl: s(40), portfolioUrl: s(40), xUrl: s(40), workAuth: s(20), yearsExperience: "4+",
      },
      workspaceConfig: {
        rootFolderId: s(33), rootFolderName: s(22), rootFolderUrl: s(72), trackersFolderId: s(33),
        cvsFolderId: s(33), coverLettersFolderId: s(33), sourcesFolderId: s(33), createdAt: s(24),
      },
      sheetConfig: {
        spreadsheetId: s(44), spreadsheetTitle: s(24), spreadsheetUrl: s(88),
        pipelineTab: s(15), logTab: s(16), lastSyncedAt: s(24),
      },
    };
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "users/alice"), { ...full, createdAt: Timestamp.now(), updatedAt: Timestamp.now() });
    });
    const masterCv = {
      fileName: "master.md", mimeType: "text/plain", googleDocId: s(44), googleDocUrl: s(90), driveFileId: s(33),
      driveFileUrl: s(80), factsFileId: s(33), rawTextPreview: s(12000), updatedAt: new Date().toISOString(),
    };
    const db = verified("alice");
    await assertSucceeds(updateDoc(doc(db, "users/alice"), { masterCv, updatedAt: serverTimestamp() }));
    // Changed fields are still validated.
    await assertFails(updateDoc(doc(db, "users/alice"), { masterCv: { ...masterCv, evil: true }, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db, "users/alice"), { profile: { fullName: 5 }, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(doc(db, "users/alice"), { uid: "mallory", updatedAt: serverTimestamp() }));
  });

  it("does not let clients delete the workspace (server handles account deletion)", async () => {
    await assertFails(deleteDoc(doc(verified("alice"), "users/alice")));
  });
});

describe("subcollection list queries (extension sync)", () => {
  it("allows owner queries filtered by ownerId", async () => {
    const db = verified("alice", { ext: true });
    await assertSucceeds(getDocs(query(collection(db, "users/alice/facts"), where("ownerId", "==", "alice"))));
    await assertSucceeds(getDocs(query(collection(db, "users/alice/applications"), where("ownerId", "==", "alice"))));
  });

  it("rejects unfiltered list queries (rules are not filters)", async () => {
    await assertFails(getDocs(collection(verified("alice"), "users/alice/facts")));
  });

  it("rejects another user's filtered query", async () => {
    await assertFails(getDocs(query(collection(verified("mallory"), "users/alice/facts"), where("ownerId", "==", "alice"))));
  });
});

describe("facts and applications", () => {
  it("blocks cross-tenant fact creation", async () => {
    await assertFails(setDoc(doc(verified("mallory"), "users/alice/facts/f2"), fact("f2", "mallory")));
  });

  it("rejects client-chosen createdAt", async () => {
    await assertFails(
      setDoc(doc(verified("alice"), "users/alice/facts/f2"), { ...fact("f2", "alice"), createdAt: Timestamp.fromDate(new Date(1999, 0, 1)) })
    );
  });

  it("rejects invalid document ids", async () => {
    const id = "x".repeat(200);
    await assertFails(setDoc(doc(verified("alice"), `users/alice/facts/${id}`), fact(id, "alice")));
  });

  it("stores saved Q&As as individually validated documents", async () => {
    const db = verified("alice");
    const good = { id: "q1", ownerId: "alice", applicationId: "a1", question: "Why?", answer: "Because.", createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
    await assertSucceeds(setDoc(doc(db, "users/alice/savedQAs/q1"), good));
    await assertFails(setDoc(doc(db, "users/alice/savedQAs/q2"), { ...good, id: "q2", payload: "x" }));
    await assertFails(setDoc(doc(verified("mallory"), "users/alice/savedQAs/q3"), { ...good, id: "q3", ownerId: "mallory" }));
    await assertSucceeds(getDocs(query(collection(db, "users/alice/savedQAs"), where("ownerId", "==", "alice"))));
  });

  it("no longer accepts writes to the legacy savedQAs array", async () => {
    await assertFails(updateDoc(doc(verified("alice"), "users/alice/applications/a1"), { savedQAs: [qa(0)], updatedAt: serverTimestamp() }));
  });

  it("keeps legacy documents with a savedQAs array editable", async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      await updateDoc(doc(ctx.firestore(), "users/alice/applications/a1"), { savedQAs: Array.from({ length: 14 }, (_, i) => qa(i)) });
    });
    await assertSucceeds(updateDoc(doc(verified("alice"), "users/alice/applications/a1"), { status: "Interview", updatedAt: serverTimestamp() }));
  });

  it("refuses to recreate an existing application (idempotent extension logging)", async () => {
    await assertFails(setDoc(doc(verified("alice"), "users/alice/applications/a1"), application("a1", "alice")));
  });

  it("blocks ownerId swaps", async () => {
    await assertFails(updateDoc(doc(verified("alice"), "users/alice/applications/a1"), { ownerId: "mallory", updatedAt: serverTimestamp() }));
  });

  it("stores a saved job description with the application, up to 20,000 characters", async () => {
    const db = verified("alice");
    await assertSucceeds(setDoc(doc(db, "users/alice/applications/a2"), application("a2", "alice", { jobDescription: "x".repeat(20000) })));
    await assertFails(setDoc(doc(db, "users/alice/applications/a3"), application("a3", "alice", { jobDescription: "x".repeat(20001) })));
    await assertFails(setDoc(doc(db, "users/alice/applications/a4"), application("a4", "alice", { jobDescription: 42 })));
  });

  it("marks a saved job as submitted with the apply page and the files sent", async () => {
    const db = verified("alice");
    const ref = doc(db, "users/alice/applications/ext_saved");
    await assertSucceeds(setDoc(ref, application("ext_saved", "alice", {
      status: "Not Applied", siteLink: "https://jobs.example.com/123", jobDescription: "Build payments.", submissionDate: "",
    })));
    await assertSucceeds(updateDoc(ref, {
      status: "Submitted", submissionDate: "2026-12-21", cvVersion: "Acme CV",
      otherLinks: "https://apply.example.com/form", cvDocId: "1AbCdEfGhIjK", cvDocUrl: "https://docs.google.com/document/d/1AbCdEfGhIjK/edit",
      coverDocId: "1ZyXwVuTsRqP", coverDocUrl: "https://docs.google.com/document/d/1ZyXwVuTsRqP/edit", updatedAt: serverTimestamp(),
    }));
    await assertFails(updateDoc(ref, { cvDocUrl: "x".repeat(1001), updatedAt: serverTimestamp() }));
  });

  it("updates the job description and status on a fully populated application", async () => {
    const s = (n: number) => "x".repeat(n);
    await env.withSecurityRulesDisabled(async (ctx) => {
      await setDoc(doc(ctx.firestore(), "users/alice/applications/full"), {
        ...application("full", "alice"),
        location: s(40), siteLink: s(200), cvVersion: s(40), notes: s(1000), deadline: s(10), submissionDate: s(10),
        companyProfile: s(500), source: s(20), otherLinks: s(200), interviewPrep: s(1000), matchScore: 80, tokensUsed: 5000,
        cvDocId: s(44), cvDocUrl: s(90), coverDocId: s(44), coverDocUrl: s(90), jobDescription: s(15000),
        createdAt: Timestamp.now(), updatedAt: Timestamp.now(),
      });
    });
    const db = verified("alice");
    const ref = doc(db, "users/alice/applications/full");
    await assertSucceeds(updateDoc(ref, { jobDescription: s(19000), status: "Submitted", submissionDate: "2026-12-21", updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { jobDescription: s(20001), updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { status: 7, updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { jobDescription: "ok", updatedAt: Timestamp.fromDate(new Date(2000, 1, 1)) }));
    await assertFails(updateDoc(doc(verified("bob"), "users/alice/applications/full"), { jobDescription: "x", updatedAt: serverTimestamp() }));
  });
});

describe("userStats", () => {
  it("lets a user create their record only with zero token usage", async () => {
    await assertSucceeds(setDoc(doc(verified("bob"), "userStats/bob"), stats("bob")));
    await assertFails(setDoc(doc(verified("carol"), "userStats/carol"), stats("carol", { totalTokensUsed: 5 })));
  });

  it("never lets clients change token counters", async () => {
    await assertFails(updateDoc(doc(verified("alice"), "userStats/alice"), { totalTokensUsed: 0, promptTokens: 1, updatedAt: serverTimestamp() }));
  });

  it("lets clients update activity flags", async () => {
    await assertSucceeds(
      updateDoc(doc(verified("alice"), "userStats/alice"), { applicationCount: 3, masterCvUploaded: true, updatedAt: serverTimestamp() })
    );
  });

  it("restricts listing to admins (custom claim, not email)", async () => {
    await assertFails(getDocs(collection(verified("mallory"), "userStats")));
    await assertFails(getDocs(collection(verified("mallory", { email: "owner@example.com" }), "userStats")));
    await assertSucceeds(getDocs(collection(verified("root", { admin: true }), "userStats")));
  });

  it("does not let admins rewrite other users' stats", async () => {
    await assertFails(updateDoc(doc(verified("root", { admin: true }), "userStats/alice"), { applicationCount: 99, updatedAt: serverTimestamp() }));
  });
});

describe("server-only collections", () => {
  it("denies client access to quota and pairing records", async () => {
    const db = verified("alice");
    await assertFails(getDoc(doc(db, "usageDaily/alice_20260101")));
    await assertFails(setDoc(doc(db, "usageDaily/alice_20260101"), { requests: 0 }));
    await assertFails(getDoc(doc(db, "extensionPairings/abc")));
    await assertFails(setDoc(doc(db, "extensionPairings/abc"), { uid: "alice" }));
    await assertFails(getDoc(doc(db, "userLimits/alice")));
    await assertFails(setDoc(doc(db, "userLimits/alice"), { blocked: false, tokensPerDay: 0 }));
  });
});

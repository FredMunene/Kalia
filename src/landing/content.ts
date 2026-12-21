/**
 * Every word on the public homepage. The example person, company and role in
 * the journey are invented demo data (marked `demo`), not customers or claims.
 */
export const content = {
  nav: { brand: "CareerJogger", privacy: "Privacy", signIn: "Sign in" },

  hero: {
    eyebrow: "Job applications, grounded in your facts",
    // The one serif word is wrapped in *asterisks*.
    title: ["Apply with what you've", "*actually* done."],
    lede:
      "CareerJogger keeps your career facts in one place, drafts each answer from them for you to review, fills the form, and logs the application to your own Google Sheet.",
    cta: "Sign in with Google",
    ctaBusy: "Setting up your workspace…",
    secondary: "See how it works",
    readout: "Nothing is filled until you click Insert",
  },

  journey: {
    id: "how-it-works",
    title: "One fact, all the way to the tracker",
    counterLabel: "Fields filled",
    counterTotal: 9,
    steps: [
      {
        node: "Your CV",
        title: "Your facts, extracted once",
        body: "Upload your CV. CareerJogger pulls out what you did, with the numbers, and you confirm each fact.",
        demo: { kind: "fact", label: "Onboarding rebuild", meta: "Savanna Pay · 2025", text: "Sign-up time cut from 3 days to 40 minutes." },
      },
      {
        node: "Draft",
        title: "A draft you review",
        body: "On a job form, each written question gets a draft built only from your confirmed facts, with the facts it used listed underneath.",
        demo: { kind: "draft", label: "Tell us about a product you shipped.", text: "At Savanna Pay I led the rebuild of merchant onboarding, cutting sign-up from 3 days to 40 minutes.", meta: "Based on: Onboarding rebuild" },
      },
      {
        node: "Form",
        title: "The form, filled on your click",
        body: "Name, email, phone and links fill in one go. Drafts go in only when you click Insert, and your CV attaches itself.",
        demo: { kind: "form", label: "Senior Product Engineer · Northwind Labs", text: "9 fields filled · CV attached", meta: "Inserted after your review" },
      },
      {
        node: "Tracker",
        title: "Logged to your own sheet",
        body: "Each application is saved to your account and added to a Google Sheet in your Drive, once, even if you click twice.",
        demo: { kind: "row", label: "Northwind Labs", text: "Senior Product Engineer · Applied", meta: "Row added to “Applications Log”" },
      },
    ],
  },

  promises: {
    eyebrow: "What stays yours",
    title: "Built so you stay in *charge*",
    items: [
      { title: "Nothing goes in without you", body: "Every drafted answer is shown for review. The extension inserts it only when you click." },
      { title: "Your Drive, not all of it", body: "Google access covers only files CareerJogger creates or that you pick. Your tracker and documents live in your own Drive." },
      { title: "Leave whenever you like", body: "Download your data, sign out of every device, or delete your account from the Account page." },
    ],
  },

  where: {
    eyebrow: "Where you apply",
    title: "A side panel on the job form",
    body: "The CareerJogger extension opens beside the form you're filling. It reads a site only after you allow it, one site at a time. Install the web app too, and CareerJogger gets its own window and icon.",
    points: ["Chrome, Edge and Brave", "Asks for access one site at a time", "Installs as an app from the address bar"],
  },

  close: {
    wordmark: "CareerJogger",
    line: "Your next application, from facts you've already proven.",
    cta: "Sign in with Google",
    footer: {
      maker: "Made by Fretammy Technologies, Kenya",
      privacy: "Privacy policy",
      terms: "Terms",
      contact: "fred@nallalabs.xyz",
    },
  },
} as const;

/** Splits "*word*" markers into plain and serif parts. */
export function serifParts(text: string): { text: string; serif: boolean }[] {
  return text.split(/(\*[^*]+\*)/).filter(Boolean).map((part) =>
    part.startsWith("*") ? { text: part.slice(1, -1), serif: true } : { text: part, serif: false }
  );
}

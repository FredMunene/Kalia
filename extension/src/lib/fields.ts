/** Pure form-field heuristics shared by the content script (and unit-tested). */

export interface Profile {
  fullName?: string;
  email?: string;
  phone?: string;
  location?: string;
  headline?: string;
  linkedinUrl?: string;
  githubUrl?: string;
  portfolioUrl?: string;
  xUrl?: string;
  workAuth?: string;
  yearsExperience?: string;
}

const LONG_FORM_HINT = /why|describe|tell us|project|experience|motivation|cover|proud|challenge|explain|example/i;

export function isLongFormQuestion(tag: string, label: string): boolean {
  return tag === "textarea" || label.length > 60 || LONG_FORM_HINT.test(label);
}

export function matchStandardProfileValue(label: string, profile: Profile | null | undefined): string | null {
  if (!profile) return null;
  const l = label.toLowerCase();
  const name = (profile.fullName || "").trim();
  if (/first\s*name|given\s*name|forename/.test(l)) return name ? name.split(/\s+/)[0] : null;
  if (/last\s*name|surname|family\s*name/.test(l)) {
    const parts = name.split(/\s+/);
    return parts.length > 1 ? parts.slice(1).join(" ") : null;
  }
  if (/full\s*name|your\s*name|^\s*name\b|\blegal name\b/.test(l) && !/company|user|middle|employer|school/.test(l)) {
    return name || null;
  }
  if (/e-?mail/.test(l)) return profile.email || null;
  if (/phone|mobile|telephone|whatsapp/.test(l)) return profile.phone || null;
  if (/linkedin/.test(l)) return profile.linkedinUrl || null;
  if (/github/.test(l)) return profile.githubUrl || null;
  if (/twitter|\bx\.com\b|\bx handle\b/.test(l)) return profile.xUrl || null;
  if (/portfolio|website|personal\s*site|blog/.test(l)) return profile.portfolioUrl || null;
  if (/work\s*auth|visa|sponsorship|right to work/.test(l)) return profile.workAuth || null;
  if (/years.*experience/.test(l)) return profile.yearsExperience || null;
  if (/\b(city|location|country|based)\b/.test(l) && !/relocat/.test(l)) return profile.location || null;
  return null;
}

/** Short stable fingerprint of a label, used to verify a field didn't change between scan and fill. */
export function labelFingerprint(label: string): string {
  const s = label.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 200);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** Valid Firestore-rules document id for client-generated records. */
export function newRecordId(prefix: string): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

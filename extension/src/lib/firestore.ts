/** Minimal Firestore REST helpers (the extension doesn't bundle the Firebase SDK). */

export type FsValue =
  | { stringValue: string }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number }
  | { timestampValue: string }
  | { nullValue: null }
  | { arrayValue: { values?: FsValue[] } }
  | { mapValue: { fields?: Record<string, FsValue> } };

export interface FsDocument {
  name: string;
  fields?: Record<string, FsValue>;
}

export function decodeValue(v: FsValue | undefined): unknown {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return Boolean(v.booleanValue);
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("nullValue" in v) return null;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodeValue);
  if ("mapValue" in v) return decodeFields(v.mapValue.fields || {});
  return null;
}

export function decodeFields(fields: Record<string, FsValue>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(fields)) out[k] = decodeValue(fields[k]);
  return out;
}

export function encodeValue(val: unknown): FsValue {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "string") return { stringValue: val };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (Array.isArray(val)) return { arrayValue: { values: val.map(encodeValue) } };
  if (typeof val === "object") {
    const fields: Record<string, FsValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) fields[k] = encodeValue(v);
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function encodeFields(obj: Record<string, unknown>): Record<string, FsValue> {
  const out: Record<string, FsValue> = {};
  for (const [k, v] of Object.entries(obj)) out[k] = encodeValue(v);
  return out;
}

/**
 * Structured query restricted to the owner's documents. Firestore rules are
 * not filters: an unfiltered list is rejected outright, so the ownerId filter
 * is mandatory.
 */
export function ownerQuery(collectionId: string, uid: string, pageSize: number, startAfterName?: string) {
  return {
    structuredQuery: {
      from: [{ collectionId }],
      where: {
        fieldFilter: { field: { fieldPath: "ownerId" }, op: "EQUAL", value: { stringValue: uid } },
      },
      orderBy: [{ field: { fieldPath: "__name__" }, direction: "ASCENDING" }],
      ...(startAfterName
        ? { startAt: { values: [{ referenceValue: startAfterName }], before: false } }
        : {}),
      limit: pageSize,
    },
  };
}

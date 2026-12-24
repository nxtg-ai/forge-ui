/**
 * Two copies of one list that were edited apart, put together again with the help of the copy that both
 * started from: what one side added or changed is kept, and what one side removed goes when the other
 * left it alone. Where both changed the same value, `own` decides.
 *
 * NEXUS: GoPMO 1.18.7.7.14.
 */

/** A workstream, its tasks and their fields are 4 levels. Below that a value counts as one. */
const MAX_DEPTH = 8;

/**
 * The same text for the same content, whatever the order of the keys: a state put together from two
 * files has another key order than the one that was written, with not a single value changed.
 */
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([key, v]) => `${JSON.stringify(key)}:${canonicalStringify(v)}`).join(",")}}`;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** A value that is not there is not the same as null. */
const same = (a: unknown, b: unknown) => (a === undefined || b === undefined ? a === b : canonicalStringify(a) === canonicalStringify(b));

/** The text of an entry's id, with its type: 7 is not "7". */
const idOf = (entry: unknown) => (isObject(entry) && (typeof entry.id === "string" || typeof entry.id === "number") ? JSON.stringify(entry.id) : null);

/** The ids that a list uses more than once. They do not say which entry is meant. */
function doubled(list: readonly unknown[]): (string | null)[] {
  const seen = new Set<string | null>();
  return list.map(idOf).filter((id) => seen.has(id) || !seen.add(id));
}

/** Each entry under its id, or under its content where that does not tell; a number tells equal ones apart. */
function byId(list: readonly unknown[], unclear: ReadonlySet<string | null>): Map<string, unknown> {
  const seen = new Map<string, number>();
  return new Map(
    list.map((entry) => {
      const id = idOf(entry);
      const name = id === null || unclear.has(id) ? canonicalStringify(entry) : `id ${id}`;
      const count = (seen.get(name) ?? 0) + 1;
      seen.set(name, count);
      return [`${count} ${name}`, entry];
    }),
  );
}

function mergeEntries(base: Map<string, unknown>, other: Map<string, unknown>, own: Map<string, unknown>, depth: number): Map<string, unknown> {
  const merged = new Map<string, unknown>();
  for (const key of new Set([...other.keys(), ...own.keys()])) {
    if (other.has(key) && own.has(key)) {
      merged.set(key, mergeValue(base.get(key), other.get(key), own.get(key), depth));
      continue;
    }
    // Only one side has it: the other removed it, unless it is new or was changed since.
    const left = other.has(key) ? other.get(key) : own.get(key);
    if (!base.has(key) || !same(base.get(key), left)) merged.set(key, left);
  }
  return merged;
}

function mergeValue(base: unknown, other: unknown, own: unknown, depth: number): unknown {
  if (same(own, other) || same(base, other) || depth >= MAX_DEPTH) return own;
  if (same(base, own)) return other;
  if (Array.isArray(other) && Array.isArray(own)) return mergeLists(Array.isArray(base) ? base : [], other, own, depth + 1);
  if (isObject(other) && isObject(own)) {
    const fields = (value: unknown) => new Map(isObject(value) ? Object.entries(value) : []);
    return Object.fromEntries(mergeEntries(fields(base), fields(other), fields(own), depth + 1));
  }
  return own;
}

/** In the order of `other`, then what only `own` has. An empty `base` means that nothing counts as removed. */
export function mergeLists(base: readonly unknown[], other: readonly unknown[], own: readonly unknown[], depth = 0): unknown[] {
  const unclear = new Set([base, other, own].flatMap(doubled));
  return [...mergeEntries(byId(base, unclear), byId(other, unclear), byId(own, unclear), depth).values()];
}

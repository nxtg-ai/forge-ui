/**
 * governance.json is written by people, hooks and other programs too, so an entry of a list can be
 * anything. One broken entry must not take the whole page away. NEXUS: GoPMO 1.18.7.7.23.
 */
export const objectsIn = <T extends object>(list: readonly T[] | null | undefined): T[] =>
  Array.isArray(list) ? list.filter((entry) => typeof entry === "object" && entry !== null && !Array.isArray(entry)) : [];

/** A percentage that somebody wrote, or null. A number outside of 0 to 100 is none. */
export const writtenPercent = (value: unknown): number | null =>
  typeof value === "number" && value >= 0 && value <= 100 ? value : null;

/** Project progress: the average of the workstreams that have one, and how many those are. */
export function averageProgress(workstreams: readonly { progress?: unknown }[] | null | undefined) {
  const written = objectsIn(workstreams).flatMap(({ progress }) => writtenPercent(progress) ?? []);
  const sum = written.reduce((total, progress) => total + progress, 0);
  return { progress: written.length === 0 ? null : Math.round(sum / written.length), progressFrom: written.length };
}

/**
 * The folder of the project that this window shows as open. A field where a person writes keeps it from
 * the first letter on and sends it with the save (forFolder). When another project is open by then, the
 * server saves nothing: another window can have opened it. NEXUS: GoPMO 1.18.7.7.23.
 */
let folder: string | undefined;

export const setOpenFolder = (now: string | undefined): void => {
  folder = now;
};

export const getOpenFolder = (): string | undefined => folder;

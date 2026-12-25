/** How many parts forge-ui's own health estimate has when all of them can be measured. */
export const ESTIMATE_PARTS = 4;

/** What a health number of our own stands on. */
export const estimateFrom = (parts: number) => `estimate from ${parts} of ${ESTIMATE_PARTS} parts`;

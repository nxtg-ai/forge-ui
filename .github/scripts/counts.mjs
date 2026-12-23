#!/usr/bin/env node
// Prints counts.json for a release: the numbers about forge-ui that other pages state, measured and not
// typed. deploy.yml runs it on the results of the full test run it does anyway, and each GitHub release
// carries the output as an asset. The file is never committed.
//
//   npm test -- --run --reporter=json --outputFile.json=test-results.json
//   node .github/scripts/counts.mjs test-results.json > counts.json
//
// `tests` is the number of tests that ran and passed; skipped ones are not in it. Exits 1, printing
// nothing to stdout, when the run failed or gives no such number: never guessed, never 0.
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** @param {{ success?: boolean, numPassedTests?: number }} results vitest's JSON report */
export function counts(results, version) {
  const tests = results.numPassedTests;
  if (results.success !== true) throw new Error("the test run did not succeed");
  if (!Number.isInteger(tests) || tests <= 0) throw new Error("the test report has no count of passed tests");
  return { schema: "nxtg-forge-counts.v1", product: "forge-ui", version, counts: { tests } };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    if (!process.argv[2]) throw new Error("usage: counts.mjs <vitest json report>");
    const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
    console.log(JSON.stringify(counts(JSON.parse(readFileSync(process.argv[2], "utf8")), version), null, 2));
  } catch (error) {
    console.error(`counts: ${error.message}`);
    process.exitCode = 1;
  }
}

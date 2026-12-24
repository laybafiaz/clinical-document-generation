import { buildConduct, checkConduct } from "../src/server/conduct/build.mjs";

// Compiles src/server/conduct/layers into src/server/conduct/layers.generated.ts and
// writes each layer's hash into manifest.json (or, with --check, fails when a layer
// file or the generated module no longer matches the committed manifest).
const check = process.argv.includes("--check");
const problems = check ? checkConduct() : buildConduct();
if (problems.length) {
  for (const problem of problems) console.error(`conduct: ${problem}`);
  process.exit(1);
}
console.log(check ? "conduct layers are in sync" : "conduct layers built");

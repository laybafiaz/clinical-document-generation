import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import openapiTS, { astToString } from "openapi-typescript";
const input = new URL("../contracts/search-v2.openapi.yaml", import.meta.url);
const output = new URL("../src/shared/knowledge/v2/generated.ts", import.meta.url);
export async function generate(schema: string) {
  const document = JSON.parse(schema);
  for (const name of [
    "version",
    "documents",
    "search",
    "read",
    "table",
    "page",
    "check",
    "answer",
    "feedback",
    "reviews",
    "suggestions",
  ]) {
    const operation = document.paths[`/v2/tool/${name}`]?.post;
    if (!operation?.requestBody || !operation.responses["200"] || !operation.responses["400"])
      throw new Error("Incomplete search contract");
  }
  const rendered = astToString(await openapiTS(document, { defaultNonNullable: false }));
  const recursive = rendered.match(/        JsonValue: ([\s\S]*?);\n        Scope:/);
  if (!recursive) throw new Error("Missing recursive JSON type");
  const alias = recursive[1].replaceAll('components["schemas"]["JsonValue"]', "GeneratedJsonValue");
  return (
    "// Generated from the search v2 contract. Do not edit.\n" +
    rendered.replace(recursive[0], "        JsonValue: GeneratedJsonValue;\n        Scope:") +
    `\nexport type GeneratedJsonValue = ${alias};\n`
  );
}
async function main() {
  const expected = await generate(await readFile(input, "utf8"));
  if (process.argv.includes("--check")) {
    if ((await readFile(output, "utf8").catch(() => "")) !== expected) {
      console.error("Search contract types are stale");
      process.exitCode = 1;
    }
  } else await writeFile(output, expected);
}
if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) void main();

import { readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { ErrorEnvelope } from "../src/shared/api/common";
import { BenchmarkFilters } from "../src/shared/api/benchmarks";
import { allRoutes, type RouteSpec } from "../src/shared/api/routes";

// Writes public/openapi.json from src/shared/api/routes.ts (or, with --check,
// fails when the committed file no longer matches the code).
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
const errorSchema = z.toJSONSchema(ErrorEnvelope);

function operation(route: RouteSpec): Record<string, unknown> {
  const op: Record<string, unknown> = { summary: route.summary, tags: [route.tag], "x-auth": route.auth };
  if (route.permission) op["x-permission"] = route.permission;
  const parameters: unknown[] = [...route.path.matchAll(/\{([^}]+)\}/g)].map((m) => ({
    name: m[1],
    in: "path",
    required: true,
    schema: { type: "string" },
  }));
  for (const [name, description] of Object.entries(route.query ?? {}))
    parameters.push({ name, in: "query", required: false, description, schema: { type: "string" } });
  if (route.path === "/api/benchmarks") {
    const properties = z.toJSONSchema(BenchmarkFilters).properties ?? {};
    for (const parameter of parameters as { name: string; schema: unknown }[])
      parameter.schema = properties[parameter.name] ?? parameter.schema;
  }
  if (parameters.length) op.parameters = parameters;
  if (route.request) {
    op.requestBody = {
      required: true,
      content: {
        "application/json": {
          schema: z.toJSONSchema(route.request, {
            io: "input",
            override: ({ path, jsonSchema }) => {
              if (path.includes("skill_type")) delete jsonSchema.default;
            },
          }),
        },
      },
    };
  } else if (route.multipart) {
    op.requestBody = {
      required: true,
      content: {
        "multipart/form-data": {
          schema: {
            type: "object",
            required: ["file"],
            properties: {
              file: { type: "string", format: "binary" },
              kind: {
                type: "string",
                description:
                  "reference (default), template, training, validation, test-result, test-input, test-template, test-training, test-validation",
              },
              stage: { type: "string", description: "creation (default) or testing" },
              on_conflict: { type: "string", enum: ["cancel", "keep", "replace"] },
            },
          },
        },
      },
    };
  }
  const success = route.binary
    ? { description: "OK", content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } } }
    : route.response
      ? { description: "OK", content: { "application/json": { schema: z.toJSONSchema(route.response) } } }
      : { description: "No content" };
  op.responses = {
    [String(route.status ?? 200)]: success,
    default: { description: "Error", content: { "application/json": { schema: errorSchema } } },
  };
  return op;
}

const paths: Record<string, Record<string, unknown>> = {};
for (const route of allRoutes()) (paths[route.path] ??= {})[route.method.toLowerCase()] = operation(route);
const document = {
  openapi: "3.1.0",
  info: {
    title: "DocGen web API",
    version: pkg.version,
    description:
      "Routes served by the docgen-web application. Authentication is the session cookie; mutating requests must come from the application's origin.",
  },
  paths,
};
const text = `${JSON.stringify(document, null, 2)}\n`;
const target = new URL("../public/openapi.json", import.meta.url);

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {
    // missing file: stale
  }
  if (current !== text) {
    console.error("public/openapi.json is out of date: run `npm run openapi` and commit the result.");
    process.exit(1);
  }
  console.log("public/openapi.json is up to date.");
} else {
  writeFileSync(target, text);
  console.log(`wrote public/openapi.json (${Object.keys(paths).length} paths)`);
}

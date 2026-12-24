import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { allRoutes } from "@/shared/api/routes";

// Route groups the web app serves itself. Everything else under src/app/api is
// the in-memory studio, which the registry does not describe.
const SERVED = [
  "health",
  "auth",
  "users",
  "skills",
  "skill-sessions",
  "notifications",
  "home",
  "library",
  "assistant",
  "knowledge",
  "benchmarks",
];
const APP_API = path.resolve(__dirname, "../../src/app/api");

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    return statSync(full).isDirectory() ? routeFiles(full) : entry === "route.ts" ? [full] : [];
  });
}

function endpointsOnDisk(): string[] {
  return SERVED.flatMap((group) => routeFiles(path.join(APP_API, group))).flatMap((file) => {
    const relative = path.relative(APP_API, path.dirname(file)).split(path.sep).join("/");
    const url = `/api/${relative}`.replace(/\[(?:\.\.\.)?([^\]]+)\]/g, "{$1}");
    const methods = [
      ...readFileSync(file, "utf8").matchAll(/export (?:const |async function )(GET|POST|PUT|PATCH|DELETE)(?: = |\()/g),
    ].map((m) => m[1]);
    return methods.map((method) => `${method} ${url}`);
  });
}

describe("route registry", () => {
  it("lists exactly the endpoints the served route files export", () => {
    const registered = allRoutes()
      .map((route) => `${route.method} ${route.path}`)
      .sort();
    expect(endpointsOnDisk().sort()).toEqual(registered);
  });
  it("uses OpenAPI path parameters and snake_case tags", () => {
    for (const route of allRoutes()) {
      expect(route.path).not.toMatch(/\[/);
      expect(route.tag).toMatch(/^[a-z-]+$/);
    }
  });
});

import type { paths, components } from "./generated";
export const tools = [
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
] as const;
export type Tool = (typeof tools)[number];
export type ToolPath<T extends Tool> = `/v2/tool/${T}`;
export type ToolRequest<T extends Tool> = paths[ToolPath<T>]["post"]["requestBody"]["content"]["application/json"];
export type ToolResponse<T extends Tool> = paths[ToolPath<T>]["post"]["responses"][200]["content"]["application/json"];
export type Schema<K extends keyof components["schemas"]> = components["schemas"][K];

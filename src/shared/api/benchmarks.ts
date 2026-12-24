import { z } from "zod";
export const RunId = z.string().regex(/^[0-9]{8}T[0-9]{6}-[a-f0-9]{12}$/);
export const Arm = z.enum(["oracle", "retrieval", "production"]);
export const BenchmarkFilters = z
  .object({
    trigger: z.enum(["schedule", "manual"]).default("schedule"),
    runId: RunId.optional(),
    arm: Arm.optional(),
    source: z.string().min(1).max(160).optional(),
    kind: z.string().min(1).max(80).optional(),
    status: z.enum(["reviewed", "example", "proposed", "disputed"]).optional(),
    author: z.string().min(1).max(160).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,2000}$/)
      .optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, "Date range is reversed");
export type BenchmarkFilters = z.output<typeof BenchmarkFilters>;
export const Scalar = z.union([z.string(), z.number().finite(), z.boolean(), z.null()]);
export const BenchmarkRow = z.record(z.string(), Scalar);
export type BenchmarkRow = z.output<typeof BenchmarkRow>;
export const BenchmarkDashboard = z.object({
  configured: z.boolean(),
  available: z.boolean(),
  reason: z.enum(["not_configured", "unavailable"]).optional(),
  runs: z.array(BenchmarkRow),
  scores: z.array(BenchmarkRow),
  failures: z.array(BenchmarkRow),
  questions: z.array(BenchmarkRow),
  gold: z.array(BenchmarkRow),
  targets: z.array(BenchmarkRow),
  retrieval: z.array(BenchmarkRow),
  goldDetail: z.array(BenchmarkRow),
  regressions: z.array(BenchmarkRow),
  scoped: z.array(BenchmarkRow),
  inventoryCounts: z.array(BenchmarkRow),
  nextCursor: z.string().nullable(),
  selectedRunId: RunId.nullable(),
});
export type BenchmarkDashboard = z.output<typeof BenchmarkDashboard>;
export const benchmarkQuery = {
  trigger: "schedule or manual",
  runId: "Exact historical run",
  arm: "oracle, retrieval or production",
  source: "Source slice",
  kind: "Question kind",
  status: "Gold status",
  author: "Gold author",
  from: "Start date",
  to: "End date",
  cursor: "Opaque run cursor",
  limit: "Run page size, 1 to 500",
};

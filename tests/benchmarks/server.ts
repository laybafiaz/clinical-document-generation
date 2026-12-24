import { createServer } from "node:http";
import { createHash } from "node:crypto";
import next from "next";
import { makeDeps, setDeps } from "@/server/deps";
import { readConfig } from "@/server/config";
import { MemoryDatabase } from "@/server/data/memory";
import { BenchmarkArtifacts } from "@/server/benchmarks/artifacts";
import { empty } from "@/server/benchmarks/types";
import { seedRoster } from "../support/skills";
import { synthetic } from "../knowledge/v2/synthetic";
const runId = "20261008T010000-abcdef123456";
const bucket = "synthetic-bucket";
const smallRunId = "20261008T020000-abcdef123456";
const port = Number(process.env.BENCHMARK_FIXTURE_PORT ?? "3003");
const objects = new Map<string, Buffer>();
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=",
  "base64",
);
for (let i = 1; i <= 51; i++) objects.set(`page-assets/synthetic-page-${String(i).padStart(3, "0")}.png`, png);
objects.set(
  "gallery.html",
  Buffer.from(
    `<!doctype html><html><head><style>img{width:20px;height:20px}</style></head><body><h1>Synthetic gallery</h1><button id="filter">Filter</button>${[...objects.keys()].map((key) => `<img src="${key}" alt="${key}">`).join("")}<script>try{parent.document.body.dataset.compromised='yes';document.body.dataset.isolated='no'}catch{document.body.dataset.isolated='yes'}document.querySelector('#filter').onclick=()=>document.body.dataset.filtered='yes';</script></body></html>`,
  ),
);
objects.set("report.md", Buffer.from("Synthetic report"));
objects.set(
  "manifest.json",
  Buffer.from(
    JSON.stringify({
      run_id: runId,
      files: [...objects].map(([name, body]) => ({
        name,
        sha256: createHash("sha256").update(body).digest("hex"),
        content_type: name.endsWith(".png") ? "image/png" : name.endsWith(".html") ? "text/html" : "text/markdown",
        generation: 1,
      })),
    }),
  ),
);
const smallObjects = new Map(objects);
smallObjects.set(
  "gallery.html",
  Buffer.from(
    '<!doctype html><html><body><h1>Synthetic single-page gallery</h1><img src="page-assets/synthetic-page-001.png" alt="Synthetic page 1"></body></html>',
  ),
);
smallObjects.set(
  "manifest.json",
  Buffer.from(
    JSON.stringify({
      run_id: smallRunId,
      files: [...smallObjects]
        .filter(([name]) => name !== "manifest.json")
        .map(([name, body]) => ({
          name,
          sha256: createHash("sha256").update(body).digest("hex"),
          content_type: name.endsWith(".png") ? "image/png" : name.endsWith(".html") ? "text/html" : "text/markdown",
          generation: 1,
        })),
    }),
  ),
);
const artifacts = new BenchmarkArtifacts(
  bucket,
  async (id) => ([runId, smallRunId].includes(id) ? `gs://${bucket}/bench/${id}/` : null),
  async (key, generation) => {
    const id = key.split("/")[1];
    const name = key.split("/").slice(2).join("/");
    if (name !== "manifest.json" && generation !== 1) throw new Error("Generation required");
    return (id === smallRunId ? smallObjects : objects).get(name) ?? null;
  },
);
const config = readConfig();
const deps = makeDeps(config, new MemoryDatabase(), {
  benchmarks: {
    outputsUri: async () => `gs://${bucket}/bench/${runId}/`,
    read: async (filters) => {
      const selectedRun = filters.runId === smallRunId ? smallRunId : runId;
      return filters.trigger === "schedule"
        ? empty(true)
        : {
            ...empty(true),
            selectedRunId: selectedRun,
            runs: [
              {
                run_id: selectedRun,
                label: "synthetic",
                started_at: "2026-10-08T01:00:00Z",
                n: 6,
                errors: 0,
                total: 6,
                outputs_uri: `gs://${bucket}/bench/${selectedRun}/`,
              },
            ],
            scores: ["oracle", "retrieval", "production"].map((arm) => ({
              run_id: selectedRun,
              started_at: "2026-10-08T01:00:00Z",
              arm,
              n: 2,
              errors: 0,
              total: 2,
              correct_numerator: 1,
              correct_denominator: 2,
              answer_pass_numerator: 2,
              answer_pass_denominator: 2,
              mean_anls_numerator: arm === "production" ? null : 1.8,
              mean_anls_denominator: arm === "production" ? null : 2,
              number_audit_n: 2,
              wrong_numbers_shown: 0,
              checked_numbers: 2,
            })),
            goldDetail: [
              {
                question_id: "synthetic",
                source: "SYNTH-001",
                status: "reviewed",
                author: "synthetic",
                kind: "prose",
                revision: 1,
              },
            ],
            questions: [
              {
                question_id: "synthetic",
                source: "SYNTH-001",
                page: 1,
                arm: "retrieval",
                gold_rank: 1,
                keyword_rank: 1,
                vector_rank: 1,
                category: "pass",
              },
            ],
            targets: [{ arm: "production", metric: "wrong_numbers_shown", actual_value: null, outcome: "no data" }],
          };
    },
  },
  benchmarkArtifacts: artifacts,
  searchV2: {
    call: async (tool: string) => (tool === "documents" ? synthetic.documentsReply() : {}),
    asset: async () => ({ body: png, contentType: "image/png" }),
  } as never,
});
async function main() {
  await seedRoster(deps);
  setDeps(deps);
  const app = next({ dev: true, hostname: "0.0.0.0", port });
  await app.prepare();
  const handler = app.getRequestHandler();
  const server = createServer((request, response) => {
    if (request.url === "/__fixture/stop") {
      response.end("stopped");
      server.close();
      void app.close().then(() => process.exit(0));
      return;
    }
    void handler(request, response);
  });
  server.listen(port);
  process.on("SIGTERM", () => {
    server.close();
    void app.close().then(() => process.exit(0));
  });
}
void main();

import spec from "../../../../public/openapi.json";

// The API description, rendered from the generated document. Behind the
// session gate like every page; no third-party viewer so the image stays small.
type Schema = Record<string, unknown>;
type Operation = {
  summary?: string;
  tags?: string[];
  "x-auth"?: string;
  "x-permission"?: string | string[];
  parameters?: { name: string; in: string; required?: boolean; description?: string }[];
  requestBody?: { content: Record<string, { schema: Schema }> };
  responses?: Record<string, { description: string; content?: Record<string, { schema: Schema }> }>;
};

const METHOD_ORDER = ["get", "post", "put", "patch", "delete"];

function Block({ title, schema }: { title: string; schema: Schema }) {
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-sm text-slate-600">{title}</summary>
      <pre className="mt-1 overflow-x-auto rounded bg-slate-50 p-3 text-xs">{JSON.stringify(schema, null, 2)}</pre>
    </details>
  );
}

export default function ApiDocsPage() {
  const paths = spec.paths as Record<string, Record<string, Operation>>;
  const byTag = new Map<string, { method: string; path: string; op: Operation }[]>();
  for (const [path, ops] of Object.entries(paths)) {
    for (const method of METHOD_ORDER) {
      const op = ops[method];
      if (!op) continue;
      const tag = op.tags?.[0] ?? "other";
      byTag.set(tag, [...(byTag.get(tag) ?? []), { method, path, op }]);
    }
  }
  return (
    <main className="mx-auto max-w-4xl p-6">
      <h1 className="text-2xl font-semibold">{spec.info.title}</h1>
      <p className="mt-1 text-sm text-slate-600">
        Version {spec.info.version}. {spec.info.description} The machine-readable document is <a className="underline" href="/openapi.json">/openapi.json</a>.
      </p>
      {[...byTag.entries()].map(([tag, endpoints]) => (
        <section key={tag} className="mt-8">
          <h2 className="text-lg font-semibold capitalize">{tag}</h2>
          {endpoints.map(({ method, path, op }) => (
            <article key={`${method} ${path}`} className="mt-4 rounded border border-slate-200 p-4">
              <div className="flex items-baseline gap-3">
                <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs uppercase text-white">{method}</span>
                <code className="font-mono text-sm">{path}</code>
              </div>
              <p className="mt-2 text-sm">{op.summary}</p>
              <p className="mt-1 text-xs text-slate-600">
                Auth: {op["x-auth"]}
                {op["x-permission"] ? ` · Permission: ${Array.isArray(op["x-permission"]) ? op["x-permission"].join(" or ") : op["x-permission"]}` : ""}
              </p>
              {op.parameters?.length ? (
                <ul className="mt-2 text-xs text-slate-700">
                  {op.parameters.map((p) => (
                    <li key={p.name}>
                      <code>{p.name}</code> ({p.in}{p.required ? ", required" : ""}){p.description ? ` — ${p.description}` : ""}
                    </li>
                  ))}
                </ul>
              ) : null}
              {op.requestBody ? <Block title="Request body" schema={Object.values(op.requestBody.content)[0].schema} /> : null}
              {Object.entries(op.responses ?? {}).map(([status, response]) =>
                response.content ? <Block key={status} title={`Response ${status}`} schema={Object.values(response.content)[0].schema} /> : <p key={status} className="mt-2 text-xs text-slate-600">Response {status}: {response.description}</p>,
              )}
            </article>
          ))}
        </section>
      ))}
    </main>
  );
}

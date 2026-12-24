// Which model the app talks to. Read from the environment at startup; shown in the UI so a demo is never
// mistaken for a live model.
//   vertex  DOCGEN_WEB_GENAI_PROJECT or DOCGEN_WEB_GCP_PROJECT (Gemini and Claude on Vertex AI)
//   key     GEMINI_API_KEY (Gemini API, no cloud project)
//   demo    neither: the offline demo model (genai/demo.ts) and the passage-based document drafter
export type AiMode = "vertex" | "key" | "demo";

export function aiMode(genaiProject: string, env: Record<string, string | undefined> = process.env): AiMode {
  if (genaiProject) return "vertex";
  if ((env.GEMINI_API_KEY ?? "").trim()) return "key";
  return "demo";
}

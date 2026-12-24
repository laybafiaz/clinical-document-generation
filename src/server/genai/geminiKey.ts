// Gemini through the public Gemini API with an API key (GEMINI_API_KEY), for running the app with a real model and
// no Google Cloud project. Same request shape, errors and timeout as VertexGenAI.
//
// Model choice: GEMINI_MODEL, when set, is used for every call. Otherwise a gemini-* model the app asks for is used
// as is, and any other model (the Claude ids in the picker, which need Vertex) falls back to DEFAULT_MODEL.
import { GoogleGenAI } from "@google/genai";
import { GenAIError, type GenAI, type GenerateRequest } from "./vertex";

export const DEFAULT_MODEL = "gemini-2.5-flash";

export function keyModel(requested: string, env: Record<string, string | undefined> = process.env): string {
  const forced = (env.GEMINI_MODEL ?? "").trim();
  if (forced) return forced;
  return requested.startsWith("gemini-") ? requested : DEFAULT_MODEL;
}

export class GeminiKeyGenAI implements GenAI {
  private client?: GoogleGenAI;

  constructor(private readonly apiKey: string) {}

  private gemini(): GoogleGenAI {
    return (this.client ??= new GoogleGenAI({ apiKey: this.apiKey }));
  }

  async generate(request: GenerateRequest): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const response = await this.gemini().models.generateContent({
        model: keyModel(request.model),
        contents: [...(request.history ?? []).map((turn) => ({ role: turn.role, parts: turn.parts })), { role: "user", parts: request.contents }],
        config: {
          systemInstruction: request.systemInstruction,
          temperature: request.temperature,
          maxOutputTokens: request.maxOutputTokens,
          ...(request.responseJsonSchema ? { responseMimeType: "application/json", responseJsonSchema: request.responseJsonSchema } : {}),
          abortSignal: controller.signal,
          httpOptions: { timeout: request.timeoutMs },
        },
      });
      return response.text ?? "";
    } catch (error) {
      if (controller.signal.aborted) throw new GenAIError(504, "timeout");
      throw new GenAIError(502, error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
}

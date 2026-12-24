import { AnthropicVertex } from "@anthropic-ai/vertex-sdk";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";

export type Part = { text: string } | { inlineData: { mimeType: string; data: string } }; // data = base64

// Which feature is asking. Real models ignore it; the offline demo model (genai/demo.ts) answers by it.
export type GenAITask = "builder" | "assistant" | "preRun" | "fromExamples" | "skillTest";

export interface GenerateRequest {
  task?: GenAITask;
  model: string;
  systemInstruction: string;
  contents: Part[]; // the final (current) user turn
  // Earlier turns, oldest first, sent ahead of `contents`. Omit for a single-turn call.
  history?: { role: "user" | "model"; parts: Part[] }[];
  temperature?: number;
  maxOutputTokens?: number;
  responseJsonSchema?: Record<string, unknown>; // when set, responseMimeType is application/json
  thinkingLevel?: "low";
  timeoutMs: number;
}

export class GenAIError extends Error {
  constructor(
    public readonly status: 400 | 502 | 504,
    message: string,
  ) {
    super(message);
  }
}

export interface GenAI {
  generate(request: GenerateRequest): Promise<string>; // the response text ("" when empty)
}

export const isClaudeModel = (model: string): boolean => model.startsWith("claude-");

// Anthropic's models on Vertex are served only at the global, us and eu locations, never in a single region.
export const CLAUDE_LOCATIONS: ReadonlySet<string> = new Set(["global", "us", "eu"]);

type ClaudeBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: { type: "base64"; media_type: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; data: string } }
  | { type: "document"; source: { type: "base64"; media_type: "application/pdf"; data: string } };

const CLAUDE_IMAGES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

// A part as Claude reads it: text, an image or a PDF. Any other attachment is sent as its text when it is text, and
// otherwise named, so a turn never fails on a file type Claude does not take.
function claudeBlock(part: Part): ClaudeBlock {
  if ("text" in part) return { type: "text", text: part.text };
  const { mimeType, data } = part.inlineData;
  if (CLAUDE_IMAGES.has(mimeType)) return { type: "image", source: { type: "base64", media_type: mimeType as "image/png", data } };
  if (mimeType === "application/pdf") return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  if (mimeType.startsWith("text/") || mimeType === "application/json") return { type: "text", text: Buffer.from(data, "base64").toString("utf8") };
  return { type: "text", text: `[An attached ${mimeType} file was not sent: this model does not read that type.]` };
}

// Limits Claude's structured output does not take. The caller still validates the reply against its full schema.
const UNSUPPORTED_LIMITS = new Set(["maxItems", "minItems", "minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "pattern", "format", "default"]);

// A JSON schema as Claude's structured output takes it: without UNSUPPORTED_LIMITS, and every object closed to
// properties it does not list, as Claude requires.
export function claudeSchema(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(claudeSchema);
  if (!value || typeof value !== "object") return value;
  const schema = Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !UNSUPPORTED_LIMITS.has(key))
      .map(([key, item]) => [key, key === "properties" ? Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([name, property]) => [name, claudeSchema(property)])) : claudeSchema(item)]),
  );
  if (schema.type === "object" && schema.properties) schema.additionalProperties = false;
  return schema;
}

// The Messages API request for a GenerateRequest. A structured request asks for JSON in the request's schema
// (output_config.format), so the reply text is that JSON, as Gemini's is. No temperature: the current Claude models
// refuse it.
export function claudeRequest(request: GenerateRequest) {
  const turns = [...(request.history ?? []), { role: "user" as const, parts: request.contents }]
    .map((turn) => ({ role: turn.role === "model" ? ("assistant" as const) : ("user" as const), content: turn.parts.map(claudeBlock) }))
    .filter((turn) => turn.content.length);
  return {
    model: request.model,
    system: request.systemInstruction,
    messages: turns,
    max_tokens: request.maxOutputTokens ?? 8192,
    ...(request.responseJsonSchema ? { output_config: { format: { type: "json_schema" as const, schema: claudeSchema(request.responseJsonSchema) as Record<string, unknown> } } } : {}),
  };
}

// The reply text of a Claude message: its text blocks, joined.
export function claudeReply(content: readonly { type: string; text?: string }[]): string {
  return content
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

export class VertexGenAI implements GenAI {
  private client?: GoogleGenAI;
  private claudeClient?: AnthropicVertex;

  constructor(
    private readonly project: string,
    private readonly location: string,
    // Where Claude is called: the configured Vertex location when Claude is served there, else global.
    private readonly claudeLocation: string = CLAUDE_LOCATIONS.has(location) ? location : "global",
  ) {}

  private vertex(): GoogleGenAI {
    return (this.client ??= new GoogleGenAI({ vertexai: true, project: this.project, location: this.location }));
  }

  private claude(): AnthropicVertex {
    return (this.claudeClient ??= new AnthropicVertex({ projectId: this.project, region: this.claudeLocation }));
  }

  async generate(request: GenerateRequest): Promise<string> {
    if (isClaudeModel(request.model)) return this.generateClaude(request);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const response = await this.vertex().models.generateContent({
        model: request.model,
        contents: [...(request.history ?? []).map((turn) => ({ role: turn.role, parts: turn.parts })), { role: "user", parts: request.contents }],
        config: {
          systemInstruction: request.systemInstruction,
          temperature: request.temperature,
          maxOutputTokens: request.maxOutputTokens,
          ...(request.responseJsonSchema ? { responseMimeType: "application/json", responseJsonSchema: request.responseJsonSchema } : {}),
          // @google/genai@2.22.0's ThinkingConfig.thinkingLevel takes the SDK's
          // ThinkingLevel enum ("LOW", not "low"); map our lowercase level to it.
          ...(request.thinkingLevel === "low" ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } : {}),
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

  // Claude through Vertex's Anthropic endpoint, with the same request shape, errors and timeout as Gemini.
  private async generateClaude(request: GenerateRequest): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), request.timeoutMs);
    try {
      const message = await this.claude().messages.create(claudeRequest(request) as never, { signal: controller.signal, timeout: request.timeoutMs, maxRetries: 1 });
      return claudeReply((message as { content: { type: string; text?: string }[] }).content);
    } catch (error) {
      if (controller.signal.aborted) throw new GenAIError(504, "timeout");
      throw new GenAIError(502, error instanceof Error ? error.message : String(error));
    } finally {
      clearTimeout(timer);
    }
  }
}

type ScriptedReply = string | Error | ((request: GenerateRequest) => string | Promise<string>);

// The in-memory twin tests script against instead of calling Vertex: queue up
// replies (or errors) with script(), then every generate() call pops the next
// one, in order, recording the request it was called with.
export class MemoryGenAI implements GenAI {
  readonly requests: GenerateRequest[] = [];
  private readonly scripted: ScriptedReply[] = [];

  script(reply: ScriptedReply): void {
    this.scripted.push(reply);
  }

  async generate(request: GenerateRequest): Promise<string> {
    this.requests.push(request);
    const reply = this.scripted.shift();
    if (reply === undefined) throw new Error("MemoryGenAI: no scripted reply");
    if (reply instanceof Error) throw reply;
    if (typeof reply === "function") return reply(request);
    return reply;
  }
}

export const textPart = (text: string): Part => ({ text });
export const bytesPart = (data: Buffer | Uint8Array, mimeType: string): Part => ({
  inlineData: { mimeType, data: Buffer.from(data).toString("base64") },
});

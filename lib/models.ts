import { z } from "zod";

const profileSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]{2,64}$/),
  label: z.string().min(2).max(120),
  provider: z.enum(["openai-compatible", "anthropic-messages"]),
  model: z.string().min(1).max(160),
  baseUrl: z.string().url(),
  endpoint: z.string().url().optional(),
  apiKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]{2,100}$/),
});

export type ModelProfile = z.infer<typeof profileSchema>;

export type AnthropicToolOutput = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
};

export function configuredModels(): ModelProfile[] {
  const raw = process.env.MODEL_PROFILES_JSON;
  if (!raw) return [];
  const parsed = z.array(profileSchema).safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error("MODEL_PROFILES_JSON is invalid");
  return parsed.data;
}

export function configuredModel(id: string) {
  return configuredModels().find((profile) => profile.id === id) ?? null;
}

function jsonFromModelText(text: string) {
  const normalized = text.trim();
  const fenced = normalized.match(/```(?:json)?\s*([\s\S]*?)\s*```/i)?.[1];
  const candidate = (fenced ?? normalized).trim();
  try {
    return JSON.parse(candidate) as unknown;
  } catch {
    // Some providers add a short sentence before an otherwise valid object.
    // Keep the model protocol strict, while accepting that harmless wrapper.
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("MODEL_RESPONSE_NOT_JSON");
    return JSON.parse(candidate.slice(start, end + 1)) as unknown;
  }
}

export async function generateJson<T>(
  modelProfile: ModelProfile,
  system: string,
  user: string,
  options?: { anthropicToolOutput?: AnthropicToolOutput; temperature?: number },
): Promise<T> {
  const apiKey = process.env[modelProfile.apiKeyEnv];
  if (!apiKey) throw new Error(`Model profile ${modelProfile.id} is missing its server secret`);
  const endpoint = modelProfile.endpoint ?? new URL(modelProfile.provider === "anthropic-messages" ? "/v1/messages" : "/v1/chat/completions", modelProfile.baseUrl).toString();
  const isAnthropic = modelProfile.provider === "anthropic-messages";
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: isAnthropic
        ? {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "anthropic-version": "2023-06-01",
            "User-Agent": "island-server-workbench/0.1",
          }
        : { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(isAnthropic
        ? {
            model: modelProfile.model,
            system,
            // Claude-style responses contain both the full script and its
            // structural blocks. They need a larger output allowance than a
            // short JSON-only analysis response.
            max_tokens: 8000,
            temperature: options?.temperature ?? 0.45,
            messages: [{ role: "user", content: user }],
            ...(options?.anthropicToolOutput
              ? {
                  tools: [{
                    name: options.anthropicToolOutput.name,
                    description: options.anthropicToolOutput.description,
                    input_schema: options.anthropicToolOutput.inputSchema,
                  }],
                  tool_choice: { type: "tool", name: options.anthropicToolOutput.name },
                }
              : {}),
          }
        : {
            model: modelProfile.model,
            max_tokens: 8000,
            temperature: options?.temperature ?? 0.45,
            response_format: { type: "json_object" },
            messages: [{ role: "system", content: system }, { role: "user", content: user }],
          }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError")
      throw new Error("MODEL_TIMEOUT");
    throw new Error("MODEL_NETWORK_FAILED");
  }
  if (!response.ok) {
    throw new Error(`MODEL_REQUEST_FAILED:${response.status}`);
  }
  let payload: {
    choices?: Array<{ message?: { content?: string } }>;
    content?: Array<{ type?: string; text?: string; name?: string; input?: unknown }>;
  };
  try {
    payload = await response.json() as typeof payload;
  } catch {
    throw new Error("MODEL_RESPONSE_READ_FAILED");
  }
  if (isAnthropic && options?.anthropicToolOutput) {
    const toolUse = payload.content?.find(
      (item) => item.type === "tool_use" && item.name === options.anthropicToolOutput?.name,
    );
    if (toolUse?.input !== undefined) return toolUse.input as T;
  }
  const content = isAnthropic
    ? payload.content?.filter((item) => item.type === "text").map((item) => item.text ?? "").join("\n")
    : payload.choices?.[0]?.message?.content;
  if (!content) throw new Error("MODEL_RESPONSE_EMPTY");
  try {
    return jsonFromModelText(content) as T;
  } catch {
    throw new Error("MODEL_RESPONSE_NOT_JSON");
  }
}

import type {AiTokenUsage} from './openAiClient';

const count = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/** Embedding and rerank providers use both OpenAI and input_tokens spellings. */
export function readInputUsage(response: unknown): AiTokenUsage | undefined {
    if (typeof response !== 'object' || response === null || !('usage' in response)) return undefined;
    const usage = response.usage;
    if (typeof usage !== 'object' || usage === null) return undefined;
    const fields = usage as Record<string, unknown>;
    const total = count(fields.total_tokens);
    const completionTokens = count(fields.completion_tokens) ?? count(fields.output_tokens) ?? 0;
    const promptTokens = count(fields.prompt_tokens) ?? count(fields.input_tokens)
        ?? (total !== undefined ? Math.max(0, total - completionTokens) : undefined);
    if (promptTokens === undefined) return undefined;
    return {promptTokens, completionTokens, totalTokens: total ?? promptTokens + completionTokens};
}

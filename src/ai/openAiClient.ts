import type {AiProviderProfile} from '../library/libraryModels';
import {
    type AiHttpResponse,
    type AiStreamTransport,
    type AiTransport,
    createAiStreamTransport,
    createAiTransport,
    normalizeAiTransportError,
} from './aiTransport';
import {createThinkingTagParser} from './thinkingTagParser';

export type AiMessage = {
    role: 'system' | 'user' | 'assistant';
    content: string;
};

export type AiTokenUsage = {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    reasoningTokens?: number;
    cachedTokens?: number;
    estimated?: boolean;
};

type AiResponseOptions = {
    signal?: AbortSignal;
    timeoutMs?: number;
    /** Reasoning supplied by the provider, kept out of the answer. */
    onReasoning?(text: string): void;
    onUsage?(usage: AiTokenUsage): void;
    /** Accounting metadata, including responses that later fail validation. */
    onProviderUsage?(usage: AiTokenUsage): void;
};

export type AiCompletionOptions = AiResponseOptions & {
    transport?: AiTransport;
};

export type AiStreamOptions = AiResponseOptions & {
    transport?: AiStreamTransport;
    /** Visible answer text, delivered as the provider produces it. */
    onDelta?(text: string): void;
};

/** Default chat budget. Reasoning models routinely need more than a minute. */
export const CHAT_TIMEOUT_MS = 120_000;

/** Validates a service address without deciding which endpoint it serves. */
export function parseServiceUrl(value: string): URL {
    const input = value.trim();
    const invalidUrl = () => new Error('AI 服务地址必须是有效的 HTTP 或 HTTPS 地址，且不能包含账号、查询参数或片段。');
    if (!/^https?:\/\//i.test(input) || /[\u0000-\u001f\u007f?#]/.test(input)) {
        throw invalidUrl();
    }
    let url: URL;
    try {
        url = new URL(input);
    } catch {
        throw invalidUrl();
    }
    if (!url.hostname || url.username || url.password || /^https?:\/\/[^/]*@/i.test(input)) {
        throw invalidUrl();
    }
    return url;
}

/** A service path with trailing slashes removed; `/` counts as no path at all. */
export function servicePath(url: URL): string {
    return url.pathname.replace(/\/+$/, '');
}

export function normalizeBaseUrl(value: string): string {
    const url = parseServiceUrl(value);
    const path = servicePath(url);
    if (path.endsWith('/chat/completions')) {
        url.pathname = path;
        return url.toString();
    }
    // A bare host is the most common way an OpenAI-compatible address is pasted.
    // Those services expose the chat endpoint under a version prefix, so guessing
    // `/v1` turns a silent 404 into a working configuration.
    url.pathname = path ? `${path}/chat/completions` : '/v1/chat/completions';
    return url.toString();
}

export async function requestCompletion(
    provider: AiProviderProfile,
    key: string,
    messages: AiMessage[],
    options: AiCompletionOptions = {},
): Promise<string> {
    const {apiKey, url, body} = prepareCompletion(provider, key, messages, false, options.signal);
    const parsed = await requestAiJson(url, apiKey, body, {
        ...options,
        timeoutMs: options.timeoutMs ?? CHAT_TIMEOUT_MS
    });
    const providerUsage = readUsage(parsed);
    if (providerUsage) options.onProviderUsage?.(providerUsage);
    const choice = firstChoice(parsed);
    const message = isRecord(choice?.message) ? choice.message : null;
    let content = '';
    let reasoning = readReasoning(message);
    const parser = createThinkingTagParser((text) => {
        content += text;
    }, (text) => {
        reasoning += text;
    });
    if (typeof message?.content === 'string') parser.push(message.content);
    parser.flush();
    if (options.signal?.aborted) throw normalizeAiTransportError('AI_HTTP_CANCELLED');
    if (!content.trim()) {
        if (reasoning.trim()) throw thinkingOnlyError();
        throw new Error('AI 服务未返回可用文本，请确认模型支持 Chat Completions 文本输出。');
    }
    if (reasoning) options.onReasoning?.(redact(reasoning, apiKey));
    if (options.signal?.aborted) throw normalizeAiTransportError('AI_HTTP_CANCELLED');
    options.onUsage?.(providerUsage ?? estimateTokenUsage(messages, content, reasoning));
    return redact(content, apiKey);
}

/**
 * Streams one chat completion, returning the full answer once the provider
 * finishes. Deltas reach `onDelta` in order; a cancelled signal stops delivery
 * before the next delta, so a discarded answer never reaches the transcript.
 */
export async function streamCompletion(
    provider: AiProviderProfile,
    key: string,
    messages: AiMessage[],
    options: AiStreamOptions = {},
): Promise<string> {
    const {apiKey, url, body} = prepareCompletion(provider, key, messages, true, options.signal);
    const timeoutMs = options.timeoutMs ?? CHAT_TIMEOUT_MS;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000) {
        throw new Error('AI 请求超时必须在 1000 至 120000 毫秒之间。');
    }
    const transport = options.transport ?? createAiStreamTransport();
    let includeUsage = true;
    for (; ;) {
        let status = 0;
        let errorBody = '';
        let acceptingEvents = true;
        const response = createStreamResponse(apiKey, options);
        try {
            await transport({
                url, apiKey, timeoutMs, requestId: crypto.randomUUID(),
                body: includeUsage ? {...body, stream_options: {include_usage: true}} : body,
            }, (event) => {
                if (!acceptingEvents || options.signal?.aborted) return;
                if (event.kind === 'status') status = event.status;
                else if (event.kind === 'chunk') {
                    if (status >= 200 && status < 300) response.consume(event.data);
                    else errorBody = (errorBody + event.data).slice(0, 4000);
                }
            }, options.signal);
        } catch (error) {
            throw normalizeAiTransportError(error);
        } finally {
            acceptingEvents = false;
        }
        if (options.signal?.aborted) throw normalizeAiTransportError('AI_HTTP_CANCELLED');
        if (!Number.isInteger(status) || status < 100 || status > 599) throw new Error('AI 服务返回了无效的响应。');
        if (includeUsage && (status === 400 || status === 422) && !response.started()) {
            // Some compatible gateways reject stream_options or omit the offending field from their error.
            includeUsage = false;
            continue;
        }
        if (status < 200 || status >= 300) throw httpError(status, errorBody, apiKey);
        return response.finish(messages);
    }
}

function createStreamResponse(apiKey: string, options: AiStreamOptions) {
    let buffer = '';
    let failure: Error | null = null;
    let content = '';
    let reasoning = '';
    let usage: AiTokenUsage | undefined;
    let started = false;
    const answerOutput = createStreamRedactor(apiKey, (text) => {
        if (!options.signal?.aborted) options.onDelta?.(text);
    });
    const reasoningOutput = createStreamRedactor(apiKey, (text) => {
        if (!options.signal?.aborted) options.onReasoning?.(text);
    });
    const acceptReasoning = (text: string) => {
        reasoning += text;
        reasoningOutput.push(text);
    };
    const parser = createThinkingTagParser((text) => {
        content += text;
        answerOutput.push(text);
    }, acceptReasoning);

    function consume(text: string) {
        const {payloads, rest} = readSseEvents(buffer + text);
        buffer = rest;
        for (const payload of payloads) {
            if (failure || options.signal?.aborted) break;
            if (payload === '[DONE]') continue;
            let parsed: unknown;
            try {
                parsed = JSON.parse(payload);
            } catch {
                continue;
            }
            if (!isRecord(parsed)) continue;
            if (parsed.error !== undefined && parsed.error !== null) {
                failure = withProviderDetail(new Error('AI 服务在流式响应中返回了错误。'), payload, apiKey);
                break;
            }
            const receivedUsage = readUsage(parsed);
            if (receivedUsage) {
                usage = receivedUsage;
                options.onProviderUsage?.(receivedUsage);
            }
            const choice = firstChoice(parsed);
            const delta = isRecord(choice?.delta) ? choice.delta : isRecord(choice?.message) ? choice.message : null;
            const chunk = typeof delta?.content === 'string' ? delta.content : '';
            const thought = readReasoning(delta);
            if (chunk || thought || usage) started = true;
            if (thought) acceptReasoning(thought);
            if (chunk && !options.signal?.aborted) parser.push(chunk);
        }
    }

    return {
        consume,
        started: () => started,
        finish(messages: AiMessage[]) {
            if (buffer && !failure) consume('\n\n');
            if (options.signal?.aborted) throw normalizeAiTransportError('AI_HTTP_CANCELLED');
            if (failure) throw failure;
            parser.flush();
            if (!content.trim()) {
                if (reasoning.trim()) throw thinkingOnlyError();
                if (usage) throw new Error('AI 服务完成了流式响应，但没有返回正式回答。请检查模型配置或提高最大输出 Token。');
                // The caller can try non-streaming when a compatible gateway sends no events.
                throw Object.assign(new Error('AI 服务没有返回任何回答内容，请确认模型支持流式 Chat Completions 输出。'), {code: 'AI_STREAM_EMPTY'});
            }
            answerOutput.flush();
            if (options.signal?.aborted) throw normalizeAiTransportError('AI_HTTP_CANCELLED');
            reasoningOutput.flush();
            if (options.signal?.aborted) throw normalizeAiTransportError('AI_HTTP_CANCELLED');
            options.onUsage?.(usage ?? estimateTokenUsage(messages, content, reasoning));
            return redact(content, apiKey);
        },
    };
}

/**
 * Splits complete server-sent events out of a streaming buffer and returns the
 * incomplete tail, so a frame split across native chunks is never dropped.
 */
export function readSseEvents(buffer: string): { payloads: string[]; rest: string } {
    const payloads: string[] = [];
    let rest = buffer;
    for (; ;) {
        const boundary = /\r?\n\r?\n/.exec(rest);
        if (!boundary) break;
        const frame = rest.slice(0, boundary.index);
        rest = rest.slice(boundary.index + boundary[0].length);
        const data = frame.split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).replace(/^ /, ''))
            .join('\n');
        if (data) payloads.push(data);
    }
    return {payloads, rest};
}

function normalizeApiKey(key: string): string {
    if (/[\u0000-\u001f\u007f]/.test(key)) throw new Error('API Key 或服务令牌不能包含控制字符。');
    return key.trim();
}

/** Shared bounded native HTTP path for chat, embeddings and Milvus REST requests. */
export async function requestAiJson(
    url: string, key: string, body: Record<string, unknown>,
    options: { signal?: AbortSignal; transport?: AiTransport; timeoutMs?: number } = {},
): Promise<unknown> {
    const apiKey = normalizeApiKey(key);
    if (options.signal?.aborted) throw normalizeAiTransportError('AI_HTTP_CANCELLED');
    const timeoutMs = options.timeoutMs ?? 60_000;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 120_000) {
        throw new Error('AI 请求超时必须在 1000 至 120000 毫秒之间。');
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    options.signal?.addEventListener('abort', cancel, {once: true});
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs);
    let rejectCancelled: () => void = () => undefined;
    const cancelled = new Promise<never>((_resolve, reject) => {
        rejectCancelled = () => reject(normalizeAiTransportError(timedOut ? 'AI_HTTP_TIMEOUT' : 'AI_HTTP_CANCELLED'));
    });
    controller.signal.addEventListener('abort', rejectCancelled, {once: true});
    let response: AiHttpResponse;
    try {
        response = await Promise.race([
            (options.transport ?? createAiTransport())({
                url,
                apiKey,
                body,
                timeoutMs,
                requestId: crypto.randomUUID(),
            }, controller.signal),
            cancelled,
        ]);
        if (controller.signal.aborted) {
            throw normalizeAiTransportError(timedOut ? 'AI_HTTP_TIMEOUT' : 'AI_HTTP_CANCELLED');
        }
    } catch (error) {
        throw normalizeAiTransportError(error);
    } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener('abort', cancel);
        controller.signal.removeEventListener('abort', rejectCancelled);
    }
    if (!response || !Number.isInteger(response.status) || response.status < 100 || response.status > 599 || typeof response.body !== 'string') {
        throw new Error('AI 服务返回了无效的响应。');
    }
    if (response.status < 200 || response.status >= 300) {
        throw httpError(response.status, response.body, apiKey);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(response.body);
    } catch {
        throw new Error('AI 服务返回的内容不是有效的 JSON 响应。');
    }
    return parsed;
}

function prepareCompletion(provider: AiProviderProfile, key: string, messages: AiMessage[], stream: boolean, signal?: AbortSignal) {
    if (signal?.aborted) throw normalizeAiTransportError('AI_HTTP_CANCELLED');
    const apiKey = normalizeApiKey(key);
    const model = provider.model.trim();
    if (!model) throw new Error('请填写 AI 模型名称。');
    const url = normalizeBaseUrl(provider.baseUrl);
    if (!messages.length || messages.some((message) =>
        !['system', 'user', 'assistant'].includes(message.role) || typeof message.content !== 'string')) {
        throw new Error('AI 请求必须包含有效的文本消息。');
    }
    const body: Record<string, unknown> = {
        model,
        messages: messages.map(({role, content}) => ({role, content})),
        stream
    };
    const {maxTokens, temperature, thinkingMode} = provider;
    if (typeof maxTokens === 'number' && Number.isSafeInteger(maxTokens) && maxTokens > 0) body.max_tokens = maxTokens;
    if (typeof temperature === 'number' && temperature >= 0 && temperature <= 2) body.temperature = temperature;

    const alibaba = /(?:^|\.)(?:maas|dashscope(?:-intl)?)\.aliyuncs\.com$/i.test(new URL(url).hostname);
    const qwen27b = /^qwen3\.8-27b(?:-|$)/i.test(model);
    const hybridQwen = qwen27b || /^qwen(?:4-max|3\.8-(?:max(?:-0902)?|flash)|3\.[5-7]-(?:plus|flash)(?:-\d{4}-\d{2}-\d{2})?|3\.7-max|-(?:plus(?:-latest)?|flash))$/i.test(model);
    if (alibaba && hybridQwen) {
        if (thinkingMode === 'enabled' || thinkingMode === 'disabled') body.enable_thinking = thinkingMode === 'enabled';
        // This deployment's synchronous endpoint rejects its default thinking mode.
        else if (!stream && qwen27b) body.enable_thinking = false;
    }
    return {apiKey, url, body};
}

function firstChoice(value: unknown): Record<string, unknown> | null {
    if (!isRecord(value) || !Array.isArray(value.choices) || !isRecord(value.choices[0])) return null;
    return value.choices[0];
}

function readReasoning(value: Record<string, unknown> | null): string {
    if (typeof value?.reasoning_content === 'string' && value.reasoning_content) return value.reasoning_content;
    return typeof value?.reasoning === 'string' ? value.reasoning : '';
}

function thinkingOnlyError(): Error {
    return new Error('AI 模型只返回了思考内容，没有正式回答。请换用非推理模型或提高模型的输出长度上限。');
}

function count(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function readUsage(value: unknown): AiTokenUsage | undefined {
    if (!isRecord(value) || !isRecord(value.usage)) return undefined;
    const usage = value.usage;
    const promptTokens = count(usage.prompt_tokens);
    const completionTokens = count(usage.completion_tokens);
    if (promptTokens === undefined || completionTokens === undefined) return undefined;
    const reasoningTokens = isRecord(usage.completion_tokens_details) ? count(usage.completion_tokens_details.reasoning_tokens) : undefined;
    const cachedTokens = isRecord(usage.prompt_tokens_details) ? count(usage.prompt_tokens_details.cached_tokens) : undefined;
    return {
        promptTokens, completionTokens, totalTokens: count(usage.total_tokens) ?? promptTokens + completionTokens,
        ...(reasoningTokens !== undefined ? {reasoningTokens} : {}),
        ...(cachedTokens !== undefined ? {cachedTokens} : {}),
    };
}

const cjkCharacter = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

function approximateTokens(text: string): number {
    let cjk = 0;
    let other = 0;
    for (const character of text) {
        if (cjkCharacter.test(character)) cjk += 1;
        else other += 1;
    }
    return cjk / 1.5 + other / 4;
}

/** Approximates content without the provider's tokenizer or per-message overhead. */
export function estimateTokenUsage(messages: readonly Pick<AiMessage, 'content'>[], answer: string, reasoning = ''): AiTokenUsage {
    const promptTokens = Math.ceil(messages.reduce((sum, message) => sum + approximateTokens(message.content), 0));
    const reasoningEstimate = approximateTokens(reasoning);
    const completionTokens = Math.ceil(approximateTokens(answer) + reasoningEstimate);
    return {
        promptTokens, completionTokens, totalTokens: promptTokens + completionTokens, estimated: true,
        ...(reasoningEstimate > 0 ? {reasoningTokens: Math.ceil(reasoningEstimate)} : {}),
    };
}

function redact(text: string, apiKey: string): string {
    return apiKey ? text.split(apiKey).join('[已隐藏 API Key]') : text;
}

/** Holds possible key prefixes between deltas; failed streams never flush them. */
function createStreamRedactor(apiKey: string, emit?: (text: string) => void) {
    if (!apiKey) return {
        push(text: string) {
            if (text) emit?.(text);
        },
        flush() {
        },
    };
    let pending = '';
    return {
        push(text: string) {
            pending += text;
            let output = '';
            for (let at = pending.indexOf(apiKey); at >= 0; at = pending.indexOf(apiKey)) {
                output += `${pending.slice(0, at)}[已隐藏 API Key]`;
                pending = pending.slice(at + apiKey.length);
            }
            let held = Math.min(apiKey.length - 1, pending.length);
            while (held > 0 && !pending.endsWith(apiKey.slice(0, held))) held -= 1;
            output += pending.slice(0, pending.length - held);
            pending = pending.slice(pending.length - held);
            if (output) emit?.(output);
        },
        flush() {
            if (pending) emit?.(pending);
            pending = '';
        },
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads the provider's own explanation off a failure. It is attached to the
 * error rather than written into its message, because a provider may echo the
 * request — which carries document excerpts — back in an error body. Only the
 * connection tests, whose requests contain no document text, show it.
 */
export function providerDetail(error: unknown): string {
    const detail = typeof error === 'object' && error !== null ? (error as {
        providerMessage?: unknown
    }).providerMessage : null;
    return typeof detail === 'string' ? detail : '';
}

function withProviderDetail(error: Error, body: string | undefined, apiKey: string): Error {
    const message = extractDetail(body, apiKey);
    return message ? Object.assign(error, {providerMessage: message}) : error;
}

/** HTTP status of a failed AI request, or 0 when it never reached a response. */
export function failureStatus(error: unknown): number {
    const status = typeof error === 'object' && error !== null ? (error as { status?: unknown }).status : null;
    return typeof status === 'number' ? status : 0;
}

/** Model-not-found and quota failures are only actionable with this text, so it
 * is kept, bounded, stripped of control characters and scrubbed of the key. */
function extractDetail(body: string | undefined, apiKey: string): string {
    if (!body?.trim()) return '';
    let message = '';
    try {
        const parsed: unknown = JSON.parse(body);
        const record = isRecord(parsed) ? parsed : null;
        const error = isRecord(record?.error) ? record.error : null;
        for (const candidate of [error?.message, record?.message, record?.msg, record?.detail, record?.error]) {
            if (typeof candidate === 'string' && candidate.trim()) {
                message = candidate;
                break;
            }
        }
    } catch {
        message = body;
    }
    message = redact(message || body, apiKey).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
    return message.length > 300 ? `${message.slice(0, 300)}…` : message;
}

function httpError(status: number, body?: string, apiKey = ''): Error {
    const messages: Record<number, string> = {
        400: 'AI 服务拒绝了请求参数，请检查模型名称和服务配置。',
        401: '该服务需要有效的 API Key，请在 AI 设置中填写密钥或更新已失效的密钥。',
        403: '当前 API Key 没有调用该模型的权限。',
        404: '未找到 AI 接口或模型，请检查服务地址和模型名称。Base URL 通常需要包含版本前缀，例如 https://api.example.com/v1。',
        422: 'AI 服务拒绝了请求参数，请检查模型名称和服务配置。',
        429: 'AI 服务请求过于频繁或已达到限额，请稍后重试并检查配额。',
    };
    const hint = messages[status] ?? (status >= 300 && status < 400
        ? 'AI 服务要求重定向，请直接填写最终的服务地址。'
        : status >= 500 ? 'AI 服务暂时不可用，请稍后重试。' : 'AI 请求失败，请检查服务配置。');
    return withProviderDetail(Object.assign(new Error(`${hint}（HTTP ${status}）`), {status}), body, apiKey);
}

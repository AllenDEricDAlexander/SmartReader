import type {AiProviderProfile} from '../library/libraryModels';
import type {AiTransport} from './aiTransport';
import {type AiTokenUsage, estimateTokenUsage, parseServiceUrl, requestAiJson, servicePath} from './openAiClient';
import {observeAiUsage} from './aiUsageTracker';
import {readInputUsage} from './aiUsageMetrics';

export type RerankResult = { index: number; score: number };

const DASHSCOPE_NATIVE_PATH = '/api/v1/services/rerank/text-rerank/text-rerank';
const DASHSCOPE_COMPAT_BASE = '/compatible-api/v1';
const RERANK_TIMEOUT_MS = 12_000;

export function normalizeRerankUrl(value: string): string {
    const url = parseServiceUrl(value);
    const base = servicePath(url).replace(/\/(?:chat\/completions|embeddings)$/, '');
    const dashscope = /(?:^|\.)(?:maas|dashscope(?:-intl)?)\.aliyuncs\.com$/i.test(url.hostname);
    if (base.endsWith(DASHSCOPE_NATIVE_PATH) || /\/reranks?$/.test(base)) {
        url.pathname = base;
    } else if (dashscope && base === DASHSCOPE_COMPAT_BASE) {
        url.pathname = `${base}/reranks`;
    } else if (dashscope && ['', '/v1', '/api/v1', '/compatible-mode/v1'].includes(base)) {
        // The native endpoint supports both GTE and Qwen. Preserve the same host
        // because the workspace and region are part of the credential's scope.
        url.pathname = DASHSCOPE_NATIVE_PATH;
    } else {
        url.pathname = base ? `${base}/rerank` : '/v1/rerank';
    }
    return url.toString();
}

export async function requestRerank(
    provider: AiProviderProfile, key: string, question: string, documents: string[],
    options: {
        signal?: AbortSignal;
        transport?: AiTransport;
        timeoutMs?: number;
        onUsage?(usage: AiTokenUsage): void
    } = {},
): Promise<RerankResult[]> {
    const model = provider.rerankModel?.trim();
    if (!model || !documents.length) return [];
    const query = question.trim();
    if (!query || documents.some((document) => !document.trim())) throw new Error('重排序需要问题和有效的候选片段。');

    return observeAiUsage({
            scene: 'rerank', provider, model, signal: options.signal,
            estimate: () => estimateTokenUsage([query, ...documents].map((content) => ({content})), '')
        },
        (onUsage) => rerankDocuments(provider, key, query, documents, {
            ...options, onUsage: (usage) => {
                onUsage(usage);
                options.onUsage?.(usage);
            }
        }));
}

async function rerankDocuments(
    provider: AiProviderProfile, key: string, query: string, documents: string[],
    options: { signal?: AbortSignal; transport?: AiTransport; timeoutMs?: number; onUsage?(usage: AiTokenUsage): void },
): Promise<RerankResult[]> {
    const model = provider.rerankModel!.trim();

    const url = normalizeRerankUrl(provider.rerankBaseUrl?.trim() || provider.baseUrl);
    const native = new URL(url).pathname.endsWith(DASHSCOPE_NATIVE_PATH);
    const body = native
        ? {model, input: {query, documents}, parameters: {return_documents: false}}
        : {model, query, documents, return_documents: false};
    const response = await requestAiJson(url, key, body, {
        ...options,
        timeoutMs: options.timeoutMs ?? RERANK_TIMEOUT_MS
    });
    options.onUsage?.(readInputUsage(response) ?? estimateTokenUsage([query, ...documents].map((content) => ({content})), ''));
    const output = native && isRecord(response) ? response.output : response;
    const results = isRecord(output) ? output.results : undefined;
    if (!Array.isArray(results)) throw new Error('重排序服务未返回有效结果，请检查模型和地址。');

    const seen = new Set<number>();
    return results.map((item: unknown) => {
        const result = isRecord(item) ? item : undefined;
        const index = result?.index;
        const score = result?.relevance_score ?? result?.score;
        if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= documents.length
            || seen.has(index) || typeof score !== 'number' || !Number.isFinite(score)) {
            throw new Error('重排序响应的索引或评分格式无效。');
        }
        seen.add(index);
        return {index, score};
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

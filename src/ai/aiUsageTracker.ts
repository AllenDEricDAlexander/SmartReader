import {invoke as tauriInvoke} from '@tauri-apps/api/core';
import type {AiProviderProfile} from '../library/libraryModels';
import type {Invoke} from '../persistence/persistenceApi';
import {isTauriRuntimeAvailable} from '../platform/tauriRuntime';
import type {AiTokenUsage} from './openAiClient';

export const aiUsageScenes = [
    'library_chat', 'direct_chat', 'reader_chat', 'enrich', 'embedding', 'hypergraph', 'rerank', 'probe',
] as const;
export type AiUsageScene = typeof aiUsageScenes[number];
export const aiUsageStatuses = ['success', 'error', 'cancelled'] as const;
export type AiUsageStatus = typeof aiUsageStatuses[number];
export type AiUsageRange = 'today' | '7d' | '30d' | 'all';

const errorCategories = [
    'cancelled', 'timeout', 'unauthorized', 'forbidden', 'rate_limit', 'network', 'invalid_request', 'invalid_response', 'request_failed',
] as const;
export type AiUsageError = typeof errorCategories[number];

type TokenCounts = Required<Pick<AiTokenUsage,
    'promptTokens' | 'completionTokens' | 'reasoningTokens' | 'cachedTokens' | 'totalTokens'
>>;

export type NewAiUsageLog = TokenCounts & {
    createdAt?: string;
    scene: AiUsageScene;
    providerId?: string | null;
    providerName: string;
    model: string;
    estimated: boolean;
    latencyMs: number;
    status: AiUsageStatus;
    errorSummary?: string | null;
};

export type AiUsageLog = NewAiUsageLog & {
    id: number;
    createdAt: string;
    dayBucket: string;
};

export type AiUsageQuery = { range: AiUsageRange; scene?: AiUsageScene };
export type AiUsageLogQuery = AiUsageQuery & {
    status?: AiUsageStatus;
    search?: string;
    limit?: number;
    offset?: number;
    maxId?: number;
};
export type AiUsageLogPage = {
    items: AiUsageLog[];
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
    snapshotMaxId: number;
};
export type AiUsageTotals = TokenCounts & {
    requestCount: number;
    successCount: number;
    errorCount: number;
    cancelledCount: number;
    estimatedCount: number;
    avgLatencyMs: number;
};
export type AiUsageDay = Omit<TokenCounts, 'cachedTokens'> & { day: string; requestCount: number };
export type AiUsageByScene = Pick<TokenCounts, 'promptTokens' | 'completionTokens' | 'totalTokens'> & {
    scene: AiUsageScene;
    requestCount: number;
    avgLatencyMs: number;
};
export type AiUsageByModel = {
    providerName: string;
    model: string;
    requestCount: number;
    totalTokens: number;
    avgLatencyMs: number;
    errorCount: number;
};
export type AiUsageSummary = {
    totals: AiUsageTotals;
    daily: AiUsageDay[];
    byScene: AiUsageByScene[];
    byModel: AiUsageByModel[];
};

const DAY_MS = 86_400_000;
const MAX_COUNTER = 0xffff_ffff;
const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/u;
const timestampFormat = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/iu;
const ranges = ['today', '7d', '30d', 'all'] as const;
const zeroTokens: TokenCounts = {
    promptTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    cachedTokens: 0,
    totalTokens: 0
};

function safeErrorCategory(value: string): AiUsageError {
    return errorCategories.find((category) => category === value) ?? 'request_failed';
}

/** Only structured status and code metadata may influence the stored reason. */
export function safeUsageError(error: unknown, signal?: AbortSignal): AiUsageError {
    if (signal?.aborted) return 'cancelled';
    try {
        const fields = error as { status?: number; code?: string; name?: string } | null | undefined;
        const code = fields?.code;
        const status = fields?.status;
        if (fields?.name === 'AbortError' || code === 'AI_HTTP_CANCELLED') return 'cancelled';
        if (fields?.name === 'TimeoutError' || code === 'AI_HTTP_TIMEOUT' || status === 408 || status === 504) return 'timeout';
        if (status === 401) return 'unauthorized';
        if (status === 403) return 'forbidden';
        if (status === 429) return 'rate_limit';
        if (code === 'AI_HTTP_NETWORK') return 'network';
        if (code === 'AI_HTTP_INVALID_REQUEST' || code === 'AI_HTTP_REQUEST_TOO_LARGE' || (status !== undefined && status >= 400 && status < 500)) return 'invalid_request';
        if (code === 'AI_HTTP_INVALID_RESPONSE' || code === 'AI_HTTP_RESPONSE_TOO_LARGE' || code === 'AI_STREAM_EMPTY') return 'invalid_response';
    } catch {
        // Classification never reads or copies the exception's message.
    }
    return 'request_failed';
}

function boundedInteger(value: number, max = MAX_COUNTER): number {
    if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error('AI 用量记录数值超出范围。');
    return value;
}

function label(value: string, maxLength: number): string {
    const trimmed = value.trim();
    if (!trimmed || controlCharacters.test(value) || [...trimmed].length > maxLength) {
        throw new Error('AI 用量记录文本无效。');
    }
    return trimmed;
}

function timestamp(value: string): string {
    if (value.length > 64 || !timestampFormat.test(value)) throw new Error('AI 用量记录时间无效。');
    const utc = new Date(value).toISOString();
    if (utc.length !== 24) throw new Error('AI 用量记录时间超出范围。');
    return utc;
}

function normalizeEntry(entry: NewAiUsageLog): NewAiUsageLog {
    if (!aiUsageScenes.includes(entry.scene) || !aiUsageStatuses.includes(entry.status)) throw new Error('AI 用量记录分类无效。');
    const createdAt = entry.createdAt === undefined ? undefined : timestamp(entry.createdAt);
    return {
        createdAt,
        scene: entry.scene,
        providerId: entry.providerId == null ? null : label(entry.providerId, 128),
        providerName: label(entry.providerName, 80),
        model: label(entry.model, 200),
        promptTokens: boundedInteger(entry.promptTokens ?? 0),
        completionTokens: boundedInteger(entry.completionTokens ?? 0),
        reasoningTokens: boundedInteger(entry.reasoningTokens ?? 0),
        cachedTokens: boundedInteger(entry.cachedTokens ?? 0),
        totalTokens: boundedInteger(entry.totalTokens ?? 0),
        estimated: entry.estimated ?? false,
        latencyMs: boundedInteger(entry.latencyMs ?? 0),
        status: entry.status,
        errorSummary: entry.status === 'success' || entry.errorSummary == null ? null : safeErrorCategory(entry.errorSummary),
    };
}

function utcDay(now: number, daysAgo = 0): string {
    return new Date(now - daysAgo * DAY_MS).toISOString().slice(0, 10);
}

// Browser previews use the same UTC buckets and filter semantics as SQLite.
function filterRows(rows: AiUsageLog[], query: AiUsageQuery): AiUsageLog[] {
    if (!ranges.includes(query.range) || (query.scene !== undefined && !aiUsageScenes.includes(query.scene))) {
        throw new Error('AI 用量筛选条件无效。');
    }
    const daysAgo = query.range === '30d' ? 29 : query.range === '7d' ? 6 : 0;
    const now = Date.now();
    const start = utcDay(now, daysAgo);
    const end = utcDay(now);
    return rows.filter((row) => (!query.scene || row.scene === query.scene)
        && (query.range === 'all' || (row.dayBucket >= start && row.dayBucket <= end)));
}

function totalsFor(rows: AiUsageLog[]): AiUsageTotals {
    const totals: AiUsageTotals = {
        ...zeroTokens,
        requestCount: rows.length,
        successCount: 0,
        errorCount: 0,
        cancelledCount: 0,
        estimatedCount: 0,
        avgLatencyMs: 0,
    };
    let latency = 0;
    for (const row of rows) {
        const status = {success: 'successCount', error: 'errorCount', cancelled: 'cancelledCount'} as const;
        totals[status[row.status]] += 1;
        totals.estimatedCount += Number(row.estimated);
        totals.promptTokens += row.promptTokens;
        totals.completionTokens += row.completionTokens;
        totals.reasoningTokens += row.reasoningTokens;
        totals.cachedTokens += row.cachedTokens;
        totals.totalTokens += row.totalTokens;
        latency += row.latencyMs;
    }
    if (rows.length) totals.avgLatencyMs = latency / rows.length;
    return totals;
}

function groupBy<K>(rows: AiUsageLog[], getKey: (row: AiUsageLog) => K): Array<[K, AiUsageLog[]]> {
    const groups = new Map<K, AiUsageLog[]>();
    for (const row of rows) {
        const key = getKey(row);
        const group = groups.get(key);
        if (group) group.push(row);
        else groups.set(key, [row]);
    }
    return [...groups];
}

function compareLabel(left: string, right: string): number {
    return left === right ? 0 : left < right ? -1 : 1;
}

function compareTotals(left: { totalTokens: number; requestCount: number }, right: {
    totalTokens: number;
    requestCount: number
}): number {
    return right.totalTokens - left.totalTokens || right.requestCount - left.requestCount;
}

function summarize(rows: AiUsageLog[]): AiUsageSummary {
    const daily = groupBy(rows, (row) => row.dayBucket).map(([day, group]) => {
        const {promptTokens, completionTokens, reasoningTokens, totalTokens, requestCount} = totalsFor(group);
        return {day, promptTokens, completionTokens, reasoningTokens, totalTokens, requestCount};
    }).sort((a, b) => compareLabel(a.day, b.day));
    const byScene = groupBy(rows, (row) => row.scene).map(([scene, group]) => {
        const {requestCount, totalTokens, promptTokens, completionTokens, avgLatencyMs} = totalsFor(group);
        return {scene, requestCount, totalTokens, promptTokens, completionTokens, avgLatencyMs};
    }).sort((a, b) => compareTotals(a, b) || compareLabel(a.scene, b.scene));
    const byModel = groupBy(rows, (row) => JSON.stringify([row.providerName, row.model])).map(([, group]) => {
        const {providerName, model} = group[0];
        const {requestCount, totalTokens, avgLatencyMs, errorCount} = totalsFor(group);
        return {providerName, model, requestCount, totalTokens, avgLatencyMs, errorCount};
    }).sort((a, b) => compareTotals(a, b) || compareLabel(a.providerName, b.providerName) || compareLabel(a.model, b.model));
    return {totals: totalsFor(rows), daily, byScene, byModel};
}

function asciiLowerCase(value: string): string {
    return value.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

export function createAiUsageApi(invoke?: Invoke) {
    let rows: AiUsageLog[] = [];
    let nextId = 1;
    const listeners = new Set<() => void>();
    const native = () => invoke ?? (typeof window !== 'undefined' && isTauriRuntimeAvailable() ? tauriInvoke : undefined);

    function notify() {
        for (const listener of [...listeners]) {
            try {
                listener();
            } catch { /* An observer cannot invalidate a committed write. */
            }
        }
    }

    return {
        async record(entry: NewAiUsageLog): Promise<void> {
            const normalized = normalizeEntry(entry);
            const send = native();
            if (send) await send<void>('record_ai_usage', {entry: normalized});
            else {
                const createdAt = normalized.createdAt ?? new Date().toISOString();
                rows.push({...normalized, id: nextId++, createdAt, dayBucket: createdAt.slice(0, 10)});
            }
            notify();
        },
        async summary(query: AiUsageQuery): Promise<AiUsageSummary> {
            const send = native();
            return send ? send<AiUsageSummary>('load_ai_usage_summary', {query}) : summarize(filterRows(rows, query));
        },
        async list(query: AiUsageLogQuery): Promise<AiUsageLogPage> {
            const send = native();
            if (send) return send<AiUsageLogPage>('list_ai_usage_logs', {query});
            const limit = Math.min(200, Math.max(1, boundedInteger(query.limit ?? 50)));
            const offset = boundedInteger(query.offset ?? 0, Number.MAX_SAFE_INTEGER);
            const maxId = boundedInteger(query.maxId ?? Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
            const search = query.search?.trim() ? asciiLowerCase(label(query.search, 200)) : '';
            if (query.status !== undefined && !aiUsageStatuses.includes(query.status)) throw new Error('AI 用量筛选条件无效。');
            const sorted = filterRows(rows, query)
                .filter((row) => row.id <= maxId && (!query.status || row.status === query.status)
                    && (!search || asciiLowerCase(row.providerName).includes(search) || asciiLowerCase(row.model).includes(search)))
                .sort((a, b) => compareLabel(b.createdAt, a.createdAt) || b.id - a.id);
            const items = sorted.slice(offset, offset + limit).map((row) => ({...row}));
            const snapshotMaxId = sorted.reduce((max, row) => Math.max(max, row.id), 0);
            return {
                items,
                total: sorted.length,
                limit,
                offset,
                hasMore: offset + items.length < sorted.length,
                snapshotMaxId
            };
        },
        async clear(beforeDays?: number): Promise<number> {
            const send = native();
            let deleted: number;
            if (send) deleted = await send<number>('clear_ai_usage_logs', {beforeDays});
            else {
                const cutoff = beforeDays === undefined ? null : utcDay(Date.now(), boundedInteger(beforeDays, 36_500));
                const remaining = cutoff === null ? [] : rows.filter((row) => row.dayBucket >= cutoff);
                deleted = rows.length - remaining.length;
                rows = remaining;
            }
            notify();
            return deleted;
        },
        subscribe(listener: () => void): () => void {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
}

export const aiUsageApi = createAiUsageApi();
export const subscribeAiUsage = aiUsageApi.subscribe;

export async function recordAiUsage(entry: NewAiUsageLog): Promise<void> {
    try {
        await aiUsageApi.record(entry);
    } catch { /* Ledger writes must not interrupt AI operations. */
    }
}

type AiUsageContext = {
    scene: AiUsageScene;
    provider: AiProviderProfile;
    model?: string;
    signal?: AbortSignal;
    estimate?: () => AiTokenUsage;
};

function observedCounter(value: number | undefined): number {
    return value !== undefined && Number.isFinite(value) ? Math.min(MAX_COUNTER, Math.max(0, Math.round(value))) : 0;
}

function observedTokens(usage?: AiTokenUsage): TokenCounts {
    if (!usage) return zeroTokens;
    return {
        promptTokens: observedCounter(usage.promptTokens),
        completionTokens: observedCounter(usage.completionTokens),
        reasoningTokens: observedCounter(usage.reasoningTokens),
        cachedTokens: observedCounter(usage.cachedTokens),
        totalTokens: observedCounter(usage.totalTokens),
    };
}

/** Records one completion of an observed request without awaiting persistence. */
export async function observeAiUsage<T>(
    context: AiUsageContext,
    execute: (onUsage: (usage: AiTokenUsage) => void) => Promise<T>,
): Promise<T> {
    const started = performance.now();
    let observed: { tokens: TokenCounts; estimated: boolean } | undefined;
    let finished = false;
    let status: AiUsageStatus = 'success';
    let errorSummary: AiUsageError | undefined;
    try {
        const result = await execute((usage) => {
            try {
                if (finished || !usage || (observed?.estimated === false && usage.estimated)) return;
                observed = {tokens: observedTokens(usage), estimated: usage.estimated === true};
            } catch {
                // A custom adapter can provide malformed metadata without failing the request.
            }
        });
        if (context.signal?.aborted) {
            status = 'cancelled';
            errorSummary = 'cancelled';
        }
        return result;
    } catch (error) {
        errorSummary = safeUsageError(error, context.signal);
        status = errorSummary === 'cancelled' ? 'cancelled' : 'error';
        throw error;
    } finally {
        finished = true;
        try {
            const latencyMs = observedCounter(performance.now() - started);
            const {provider, scene} = context;
            const {id: providerId, name: providerName} = provider;
            const model = context.model ?? provider.model;
            let tokens = observed?.tokens ?? zeroTokens;
            if (!observed && context.estimate) {
                try {
                    tokens = observedTokens(context.estimate());
                } catch { /* A failed estimate still records the outcome. */
                }
            }
            void recordAiUsage({
                scene, providerId, providerName, model, ...tokens, estimated: observed?.estimated ?? true,
                latencyMs, status, errorSummary,
            });
        } catch {
            // Telemetry, including unexpected metadata, never replaces the result.
        }
    }
}

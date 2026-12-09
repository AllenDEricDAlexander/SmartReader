import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {AiProviderProfile} from '../library/libraryModels';
import {
    aiUsageApi,
    createAiUsageApi,
    type NewAiUsageLog,
    observeAiUsage,
    recordAiUsage,
    safeUsageError,
    subscribeAiUsage,
} from './aiUsageTracker';

const provider: AiProviderProfile = {
    id: 'provider-1', name: 'Local Models', model: 'reader-model', baseUrl: 'http://localhost:8080/v1',
    savedKey: null, storedKey: 'never-store-this-key',
};
const entry: NewAiUsageLog = {
    scene: 'reader_chat', providerId: provider.id, providerName: provider.name, model: provider.model,
    promptTokens: 20, completionTokens: 10, reasoningTokens: 4, cachedTokens: 8, totalTokens: 30,
    estimated: false, latencyMs: 200, status: 'success',
};
const all = {range: 'all'} as const;

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

describe('AI usage ledger API', () => {
    beforeEach(() => {
        vi.useFakeTimers({toFake: ['Date']});
        vi.setSystemTime(new Date('2026-12-03T15:00:00.000Z'));
    });

    it('uses UTC day buckets, computes all four summary views and applies filters', async () => {
        const api = createAiUsageApi();
        await api.record({...entry, createdAt: '2026-12-02T20:01:00-04:00'});
        await api.record({
            ...entry, scene: 'embedding', providerName: 'Cloud Models', model: 'embed-text',
            estimated: true, status: 'error', errorSummary: 'rate_limit', latencyMs: 400,
            promptTokens: 9, completionTokens: 0, reasoningTokens: 0, cachedTokens: 0, totalTokens: 9
        });
        await api.record({...entry, createdAt: '2026-11-27T00:00:00Z', status: 'cancelled'});
        await api.record({...entry, createdAt: '2026-11-26T23:59:59.999Z'});
        await api.record({...entry, createdAt: '2026-11-04T00:00:00Z'});
        await api.record({...entry, createdAt: '2026-11-03T23:59:59.999Z'});
        await api.record({...entry, createdAt: '2026-12-04T00:00:00Z'});

        await expect(api.summary({range: '7d'})).resolves.toEqual({
            totals: {
                requestCount: 3, successCount: 1, errorCount: 1, cancelledCount: 1,
                promptTokens: 49, completionTokens: 20, reasoningTokens: 8, cachedTokens: 16, totalTokens: 69,
                estimatedCount: 1, avgLatencyMs: 800 / 3
            },
            daily: [
                {
                    day: '2026-11-27',
                    promptTokens: 20,
                    completionTokens: 10,
                    reasoningTokens: 4,
                    totalTokens: 30,
                    requestCount: 1
                },
                {
                    day: '2026-12-03',
                    promptTokens: 29,
                    completionTokens: 10,
                    reasoningTokens: 4,
                    totalTokens: 39,
                    requestCount: 2
                },
            ],
            byScene: [
                {
                    scene: 'reader_chat',
                    requestCount: 2,
                    totalTokens: 60,
                    promptTokens: 40,
                    completionTokens: 20,
                    avgLatencyMs: 200
                },
                {
                    scene: 'embedding',
                    requestCount: 1,
                    totalTokens: 9,
                    promptTokens: 9,
                    completionTokens: 0,
                    avgLatencyMs: 400
                },
            ],
            byModel: [
                {
                    providerName: 'Local Models',
                    model: 'reader-model',
                    requestCount: 2,
                    totalTokens: 60,
                    avgLatencyMs: 200,
                    errorCount: 0
                },
                {
                    providerName: 'Cloud Models',
                    model: 'embed-text',
                    requestCount: 1,
                    totalTokens: 9,
                    avgLatencyMs: 400,
                    errorCount: 1
                },
            ],
        });
        expect((await api.summary({range: '30d'})).totals.requestCount).toBe(5);
        expect((await api.summary(all)).totals.requestCount).toBe(7);
        expect((await api.summary({range: 'today', scene: 'embedding'})).totals).toMatchObject({
            requestCount: 1,
            errorCount: 1,
            totalTokens: 9
        });
        expect((await api.summary({range: 'today', scene: 'probe'})).totals).toMatchObject({
            requestCount: 0,
            avgLatencyMs: 0
        });
    });

    it('paginates with a stable tie-break and treats model or provider search as a literal substring', async () => {
        const api = createAiUsageApi();
        for (const model of ['abc_FILTER%', 'older-model', 'ABC_filter%']) {
            await api.record({...entry, scene: 'embedding', model, status: 'error'});
        }
        await api.record({...entry, scene: 'probe', model: 'filter%', status: 'error'});
        await api.record({...entry, scene: 'embedding', model: 'filter%'});
        await api.record({
            ...entry,
            scene: 'embedding',
            model: 'ABC_filter%',
            status: 'error',
            createdAt: '2026-11-01T00:00:00Z'
        });
        const query = {range: '7d', scene: 'embedding', status: 'error', search: ' _Filter% ', limit: 1} as const;
        const first = await api.list(query);
        expect(first).toMatchObject({
            items: [{id: 3, model: 'ABC_filter%'}],
            limit: 1,
            offset: 0,
            total: 2,
            hasMore: true
        });
        first.items[0].model = 'mutated by caller';
        await expect(api.list(query)).resolves.toMatchObject({items: [{model: 'ABC_filter%'}]});
        await expect(api.list({...query, offset: 1})).resolves.toMatchObject({
            items: [{id: 1, model: 'abc_FILTER%'}],
            limit: 1,
            offset: 1,
            total: 2,
            hasMore: false
        });
        await expect(api.list({...all, search: 'LOCAL MODEL', limit: 500})).resolves.toMatchObject({
            limit: 200,
            total: 6,
            hasMore: false
        });
        await expect(api.list(all)).resolves.toMatchObject({limit: 50, total: 6, hasMore: false});
    });

    it('publishes committed changes, isolates listeners and clears history before a UTC day or entirely', async () => {
        const api = createAiUsageApi();
        api.subscribe(() => {
            throw new Error('listener failure');
        });
        const notified = vi.fn();
        const unsubscribe = api.subscribe(notified);
        await api.record({...entry, createdAt: '2026-12-02T23:59:59.999Z'});
        await api.record({...entry, createdAt: '2026-12-03T00:00:00.000Z'});
        expect(notified).toHaveBeenCalledTimes(2);
        await expect(api.clear(0)).resolves.toBe(1);
        expect(notified).toHaveBeenCalledTimes(3);
        await expect(api.list(all)).resolves.toMatchObject({total: 1, items: [{dayBucket: '2026-12-03'}]});
        unsubscribe();
        await expect(api.clear()).resolves.toBe(1);
        expect(notified).toHaveBeenCalledTimes(3);
        await expect(api.list(all)).resolves.toMatchObject({total: 0, items: []});
    });

    it('keeps every row in the initial filter snapshot when newer and backdated rows arrive', async () => {
        const api = createAiUsageApi();
        for (const createdAt of ['2026-12-01T00:00:00Z', '2026-12-03T00:00:00Z', '2026-12-02T00:00:00Z']) {
            await api.record({...entry, createdAt, status: 'error'});
        }
        await api.record(entry);
        const query = {...all, status: 'error', scene: 'reader_chat', limit: 1} as const;
        const first = await api.list(query);
        expect(first).toMatchObject({total: 3, snapshotMaxId: 3, items: [{id: 2}]});
        await api.record({...entry, status: 'error'});
        await api.record({...entry, status: 'error', createdAt: '2026-12-01T12:00:00Z'});
        const stable = {...query, maxId: first.snapshotMaxId};
        const second = await api.list({...stable, offset: 1});
        const third = await api.list({...stable, offset: 2});
        expect([...first.items, ...second.items, ...third.items].map(({id}) => id)).toEqual([2, 3, 1]);
        expect(second).toMatchObject({total: 3, snapshotMaxId: 3, hasMore: true});
        expect(third).toMatchObject({total: 3, snapshotMaxId: 3, hasMore: false});
        await expect(api.list({...stable, offset: 3})).resolves.toMatchObject({items: [], total: 3, snapshotMaxId: 3});
        await expect(api.list(query)).resolves.toMatchObject({total: 5, snapshotMaxId: 6, items: [{id: 5}]});
        await expect(api.list({...query, maxId: 0})).resolves.toMatchObject({items: [], total: 0, snapshotMaxId: 0});
        for (const maxId of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
            await expect(api.list({...query, maxId})).rejects.toThrow();
        }
    });

    it('validates rows and only forwards allowed metadata to the Tauri commands', async () => {
        const invoke = vi.fn().mockResolvedValue(0);
        const api = createAiUsageApi(invoke);
        const notify = vi.fn();
        api.subscribe(notify);
        for (const bad of [
            {promptTokens: -1}, {latencyMs: 3.5}, {totalTokens: Number.POSITIVE_INFINITY},
            {providerName: '汉'.repeat(81)}, {model: 'control\ncharacter'}, {providerId: ' '}, {createdAt: '2026-12-03'},
        ]) {
            await expect(api.record({...entry, ...bad})).rejects.toThrow();
        }
        expect(invoke).not.toHaveBeenCalled();
        expect(notify).not.toHaveBeenCalled();

        const unsafe = {
            ...entry, status: 'error', errorSummary: 'prompt with API key and PDF text',
            question: 'sensitive question', apiKey: provider.storedKey, pdf: 'sensitive PDF'
        } as const;
        await api.record(unsafe);
        expect(invoke).toHaveBeenNthCalledWith(1, 'record_ai_usage', {
            entry: {
                ...entry,
                status: 'error',
                errorSummary: 'request_failed'
            }
        });
        await api.summary({range: '30d', scene: 'enrich'});
        expect(invoke).toHaveBeenNthCalledWith(2, 'load_ai_usage_summary', {query: {range: '30d', scene: 'enrich'}});
        await api.list({...all, status: 'cancelled', limit: 20, offset: 40, maxId: 80});
        expect(invoke).toHaveBeenNthCalledWith(3, 'list_ai_usage_logs', {
            query: {
                ...all,
                status: 'cancelled',
                limit: 20,
                offset: 40,
                maxId: 80
            }
        });
        await expect(api.clear(30)).resolves.toBe(0);
        expect(invoke).toHaveBeenNthCalledWith(4, 'clear_ai_usage_logs', {beforeDays: 30});
        expect(notify).toHaveBeenCalledTimes(2);
    });
});

describe('AI request observation', () => {
    const context = {scene: 'reader_chat', provider} as const;
    const genuine = {promptTokens: 5, completionTokens: 3, totalTokens: 8, reasoningTokens: 2, cachedTokens: 1};

    it('keeps the last actual usage and duration, writes exactly once and releases the response while writing', async () => {
        vi.spyOn(performance, 'now').mockReturnValueOnce(10).mockReturnValueOnce(98.3);
        const save = vi.spyOn(aiUsageApi, 'record').mockReturnValue(new Promise(() => undefined));
        const estimate = vi.fn();
        let report: ((usage: typeof genuine) => void) | undefined;
        const answer = await observeAiUsage({...context, model: 'chosen-model', estimate}, async (onUsage) => {
            report = onUsage;
            onUsage({...genuine, estimated: true, totalTokens: 4});
            onUsage(genuine);
            onUsage({...genuine, estimated: true, totalTokens: 9});
            return 'answer that does not belong in the ledger';
        });
        report?.({...genuine, totalTokens: 20});
        expect(answer).toBe('answer that does not belong in the ledger');
        expect(estimate).not.toHaveBeenCalled();
        expect(save).toHaveBeenCalledExactlyOnceWith({
            scene: 'reader_chat', providerId: provider.id, providerName: provider.name, model: 'chosen-model',
            ...genuine, estimated: false, status: 'success', latencyMs: 88, errorSummary: undefined,
        });
    });

    it('marks estimated failures, preserves the original error and swallows a rejected write', async () => {
        const save = vi.spyOn(aiUsageApi, 'record').mockRejectedValue(new Error('simulated disk error'));
        const error = Object.assign(new Error('the provider message includes private document text'), {status: 429});
        await expect(observeAiUsage({
            ...context,
            estimate: () => ({promptTokens: 3, completionTokens: 0, totalTokens: 3})
        }, async () => {
            throw error;
        })).rejects.toBe(error);
        expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            status: 'error', errorSummary: 'rate_limit',
            estimated: true, promptTokens: 3, totalTokens: 3, latencyMs: expect.any(Number)
        }));
        expect(JSON.stringify(save.mock.calls)).not.toContain(error.message);
        await expect(recordAiUsage(entry)).resolves.toBeUndefined();
        await expect(observeAiUsage(context, async () => 'successful answer')).resolves.toBe('successful answer');
    });

    it('preserves available server usage when the operation was cancelled', async () => {
        const controller = new AbortController();
        const cancelled = new Error('the cancellation reason contains private data');
        const save = vi.spyOn(aiUsageApi, 'record').mockResolvedValue(undefined);
        await expect(observeAiUsage({...context, signal: controller.signal}, async (onUsage) => {
            onUsage(genuine);
            controller.abort(cancelled);
            throw cancelled;
        })).rejects.toBe(cancelled);
        expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            status: 'cancelled', errorSummary: 'cancelled',
            ...genuine, estimated: false
        }));
    });

    it('refreshes subscribers when observations reach the browser fallback', async () => {
        await aiUsageApi.clear();
        const refresh = vi.fn();
        const unsubscribe = subscribeAiUsage(refresh);
        try {
            await observeAiUsage(context, async () => 123);
            await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
            const {items} = await aiUsageApi.list(all);
            expect(items).toMatchObject([{scene: 'reader_chat', status: 'success', totalTokens: 0, estimated: true}]);
        } finally {
            unsubscribe();
            await aiUsageApi.clear();
        }
    });

    it('classifies structured failures without reading the provider error message', () => {
        const message = vi.fn(() => {
            throw new Error('raw text should not be read');
        });
        const error = Object.defineProperty({status: 401}, 'message', {get: message});
        expect(safeUsageError(error)).toBe('unauthorized');
        expect(safeUsageError({code: 'AI_HTTP_TIMEOUT'})).toBe('timeout');
        expect(safeUsageError({name: 'AbortError'})).toBe('cancelled');
        expect(safeUsageError({status: 403})).toBe('forbidden');
        expect(safeUsageError({code: 'AI_HTTP_NETWORK'})).toBe('network');
        expect(safeUsageError({code: 'AI_HTTP_INVALID_RESPONSE'})).toBe('invalid_response');
        expect(safeUsageError({status: 400})).toBe('invalid_request');
        expect(safeUsageError({
            code: 'unknown internal code with private data',
            message: 'private message'
        })).toBe('request_failed');
        expect(message).not.toHaveBeenCalled();
    });
});

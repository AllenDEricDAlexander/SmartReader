import {webcrypto} from 'node:crypto';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {AiProviderProfile} from '../library/libraryModels';
import type {AiHttpRequest} from './aiTransport';
import {providerDetail} from './openAiClient';
import {normalizeRerankUrl, requestRerank} from './rerankClient';
import {aiUsageApi} from './aiUsageTracker';

const provider: AiProviderProfile = {
    id: 'provider', name: '任意厂商', baseUrl: 'https://host.example/gateway/v1/chat/completions', model: 'chat-model',
    rerankModel: 'BAAI/bge-reranker-v2-m3', savedKey: null,
};
const key = 'fixture-rerank-secret';
const documents = ['候选片段一', '候选片段二'];
const nativePath = '/api/v1/services/rerank/text-rerank/text-rerank';

beforeEach(() => vi.stubGlobal('crypto', webcrypto));

describe('rerank client', () => {
    it.each([
        ['https://host.example', 'https://host.example/v1/rerank'],
        ['https://host.example/v1/chat/completions/', 'https://host.example/v1/rerank'],
        ['https://host.example/search/v1/rerank/', 'https://host.example/search/v1/rerank'],
        ['http://localhost:8080/rerank', 'http://localhost:8080/rerank'],
        ['https://dashscope.aliyuncs.com.example/v1', 'https://dashscope.aliyuncs.com.example/v1/rerank'],
        ['https://dashscope-intl.aliyuncs.com/compatible-mode/v1', `https://dashscope-intl.aliyuncs.com${nativePath}`],
    ])('normalizes %s to %s without changing its host', (input, output) => {
        expect(normalizeRerankUrl(input)).toBe(output);
    });

    it('uses the standard flat request on the same host and parses scores without keeping returned text', async () => {
        const transport = vi.fn(async (_request: AiHttpRequest) => ({
            status: 200,
            body: JSON.stringify({
                results: [{
                    index: 1,
                    relevance_score: 0.9,
                    document: {text: '忽略这个回显文本'}
                }, {index: 0, relevance_score: -0.2}]
            }),
        }));
        expect(await requestRerank(provider, key, '  测试问题  ', documents, {transport})).toEqual([
            {index: 1, score: 0.9}, {index: 0, score: -0.2},
        ]);
        expect(transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            url: 'https://host.example/gateway/v1/rerank', apiKey: key,
            body: {model: provider.rerankModel, query: '测试问题', documents, return_documents: false},
        }), expect.any(AbortSignal));
    });

    it('reranks with a local service without an API key', async () => {
        const transport = vi.fn(async (_request: AiHttpRequest) => ({
            status: 200,
            body: '{"results":[{"index":1,"relevance_score":0.9}]}'
        }));
        const local = {...provider, rerankBaseUrl: 'http://localhost:8080/rerank'};
        await expect(requestRerank(local, '', '测试问题', documents, {transport})).resolves.toEqual([{
            index: 1,
            score: 0.9
        }]);
        expect(transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            url: 'http://localhost:8080/rerank', apiKey: '',
            body: {model: provider.rerankModel, query: '测试问题', documents, return_documents: false},
        }), expect.any(AbortSignal));
    });

    it.each([
        {usage: {prompt_tokens: 21}, tokens: 21, estimated: false},
        {usage: {input_tokens: 23}, tokens: 23, estimated: false},
        {usage: {total_tokens: 25}, tokens: 25, estimated: false},
        {usage: undefined, tokens: 10, estimated: true},
    ])('records $tokens reranking tokens with estimated=$estimated', async ({usage, tokens, estimated}) => {
        const record = vi.spyOn(aiUsageApi, 'record').mockResolvedValue(undefined);
        const onUsage = vi.fn();
        const transport = async () => ({
            status: 200,
            body: JSON.stringify({results: [{index: 1, relevance_score: 0.9}], usage})
        });
        try {
            await expect(requestRerank(provider, key, '测试问题', documents, {
                transport,
                onUsage
            })).resolves.toEqual([{index: 1, score: 0.9}]);
            const counts = {promptTokens: tokens, completionTokens: 0, totalTokens: tokens};
            expect(onUsage).toHaveBeenCalledExactlyOnceWith({...counts, ...(estimated ? {estimated: true} : {})});
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                ...counts, estimated, scene: 'rerank',
                providerId: provider.id, model: provider.rerankModel, status: 'success', latencyMs: expect.any(Number)
            }));
            expect(JSON.stringify(record.mock.calls)).not.toMatch(/fixture-rerank-secret|测试问题|候选片段/);
        } finally {
            record.mockRestore();
        }
    });

    it('uses the DashScope native request on the original workspace host', async () => {
        const host = 'https://project.cn-beijing.maas.aliyuncs.com';
        const transport = vi.fn(async (_request: AiHttpRequest) => ({
            status: 200, body: '{"output":{"results":[{"index":1,"relevance_score":0.7}]}}',
        }));
        expect(await requestRerank({
                ...provider,
                baseUrl: `${host}/compatible-mode/v1/chat/completions`,
                rerankModel: 'gte-rerank-v2'
            },
            key, '测试问题', documents, {transport})).toEqual([{index: 1, score: 0.7}]);
        expect(transport.mock.calls[0][0]).toMatchObject({
            url: `${host}${nativePath}`, body: {
                model: 'gte-rerank-v2', input: {query: '测试问题', documents}, parameters: {return_documents: false},
            }
        });
    });

    it('uses the flat schema on the separately configured DashScope compatible endpoint', async () => {
        const endpoint = 'https://project.cn-beijing.maas.aliyuncs.com/compatible-api/v1';
        const transport = vi.fn(async (_request: AiHttpRequest) => ({
            status: 200,
            body: '{"results":[{"index":0,"relevance_score":0.8}]}'
        }));
        expect(await requestRerank({
            ...provider,
            rerankBaseUrl: endpoint,
            rerankModel: 'qwen3-rerank'
        }, key, '测试问题', documents, {transport}))
            .toEqual([{index: 0, score: 0.8}]);
        expect(transport.mock.calls[0][0]).toMatchObject({
            url: `${endpoint}/reranks`, body: {
                model: 'qwen3-rerank', query: '测试问题', documents, return_documents: false,
            }
        });
    });

    it('skips requests when reranking is disabled or no candidates were found', async () => {
        const transport = vi.fn();
        await expect(requestRerank({
            ...provider,
            rerankModel: ' '
        }, key, '测试问题', documents, {transport})).resolves.toEqual([]);
        await expect(requestRerank(provider, key, '测试问题', [], {transport})).resolves.toEqual([]);
        expect(transport).not.toHaveBeenCalled();
    });

    it.each([
        '{}',
        '{"results":[{"index":1,"relevance_score":0.2},{"index":1,"relevance_score":0.3}]}',
        '{"results":[{"index":2,"relevance_score":0.2}]}',
        '{"results":[{"index":-1,"relevance_score":0.2}]}',
        '{"results":[{"index":0.5,"relevance_score":0.2}]}',
        '{"results":[{"index":0,"relevance_score":1e999}]}',
        '{"results":[{"index":0,"relevance_score":"0.2"}]}',
    ])('rejects malformed endpoint results instead of risking candidate mixups', async (body) => {
        await expect(requestRerank(provider, key, '测试问题', documents, {
            transport: async () => ({
                status: 200,
                body
            })
        }))
            .rejects.toThrow(/重排序/);
    });

    it('refuses credential-bearing endpoint URLs before dispatch', async () => {
        const transport = vi.fn();
        await expect(requestRerank({
            ...provider,
            rerankBaseUrl: 'https://user:password@wrong.example/v1'
        }, key, '测试问题', documents, {transport}))
            .rejects.toThrow('不能包含账号');
        expect(transport).not.toHaveBeenCalled();
    });

    it('keeps echoed excerpts out of the visible HTTP error and redacts the key', async () => {
        const record = vi.spyOn(aiUsageApi, 'record').mockResolvedValue(undefined);
        try {
            const failure = await requestRerank(provider, key, '测试问题', documents, {
                transport: async () => ({
                    status: 400, body: JSON.stringify({message: `${documents[0]}: ${key}`}),
                })
            }).catch((error: unknown) => error);
            expect(failure).toMatchObject({status: 400, message: expect.not.stringContaining(documents[0])});
            expect(providerDetail(failure)).not.toContain(key);
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                scene: 'rerank',
                status: 'error',
                errorSummary: 'invalid_request',
                estimated: true
            }));
            expect(JSON.stringify(record.mock.calls)).not.toMatch(/fixture-rerank-secret|测试问题|候选片段/);
        } finally {
            record.mockRestore();
        }
    });

    it('propagates abort even if the transport does not resolve', async () => {
        const controller = new AbortController();
        const pending = requestRerank(provider, key, '测试问题', documents, {
            signal: controller.signal, transport: () => new Promise(() => undefined),
        });
        const rejected = expect(pending).rejects.toMatchObject({name: 'AbortError'});
        controller.abort();
        await rejected;
    });

    it('limits the time a reranker can delay retrieval', async () => {
        vi.useFakeTimers();
        try {
            const pending = requestRerank(provider, key, '测试问题', documents, {
                timeoutMs: 1000, transport: () => new Promise(() => undefined),
            });
            const rejected = expect(pending).rejects.toMatchObject({name: 'TimeoutError'});
            await vi.advanceTimersByTimeAsync(1000);
            await rejected;
        } finally {
            vi.useRealTimers();
        }
    });
});

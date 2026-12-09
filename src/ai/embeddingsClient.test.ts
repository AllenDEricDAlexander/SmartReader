import {webcrypto} from 'node:crypto';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {requestEmbeddings} from './embeddingsClient';
import type {AiProviderProfile} from '../library/libraryModels';
import type {AiHttpRequest} from './aiTransport';
import {aiUsageApi} from './aiUsageTracker';

const provider: AiProviderProfile = {
    id: 'ali',
    name: '阿里云',
    baseUrl: 'https://example.test/compatible-mode/v1/chat/completions',
    model: 'qwen-chat',
    embeddingModel: 'text-embedding-v4',
    savedKey: null
};
beforeEach(() => vi.stubGlobal('crypto', webcrypto));

describe('OpenAI-compatible embedding contract', () => {
    it('supports a separately configured full embeddings URL without appending another embeddings segment', async () => {
        const transport = vi.fn(async (_request: AiHttpRequest) => ({
            status: 200,
            body: '{"data":[{"index":0,"embedding":[1,0]}]}'
        }));
        await requestEmbeddings({
            ...provider,
            embeddingBaseUrl: 'https://vectors.example.test/v1/embeddings'
        }, 'test-key', ['A'], {transport});
        expect(transport.mock.calls[0][0].url).toBe('https://vectors.example.test/v1/embeddings');
    });
    it('uses the separate model and embeddings endpoint with the same provider key and restores response order', async () => {
        const transport = vi.fn(async () => ({
            status: 200,
            body: JSON.stringify({data: [{index: 1, embedding: [0, 1]}, {index: 0, embedding: [1, 0]}]})
        }));
        const vectors = await requestEmbeddings(provider, 'test-key', ['A', 'B'], {transport});
        expect(vectors).toEqual([[1, 0], [0, 1]]);
        expect(transport).toHaveBeenCalledWith(expect.objectContaining({
            url: 'https://example.test/compatible-mode/v1/embeddings',
            apiKey: 'test-key',
            body: {model: 'text-embedding-v4', input: ['A', 'B'], encoding_format: 'float'}
        }), expect.any(AbortSignal));
    });

    it('requests embeddings from a local service without an API key', async () => {
        const transport = vi.fn(async (_request: AiHttpRequest) => ({
            status: 200,
            body: '{"data":[{"embedding":[1,0]}]}'
        }));
        const local = {...provider, baseUrl: 'http://localhost:11434/v1', embeddingModel: 'local-embedding'};
        await expect(requestEmbeddings(local, '', ['A'], {transport})).resolves.toEqual([[1, 0]]);
        expect(transport).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            url: 'http://localhost:11434/v1/embeddings', apiKey: '',
            body: {model: 'local-embedding', input: ['A'], encoding_format: 'float'},
        }), expect.any(AbortSignal));
    });

    it.each([
        {usage: {prompt_tokens: 23, total_tokens: 23}, promptTokens: 23, estimated: false},
        {usage: undefined, promptTokens: 3, estimated: true},
    ])('records embedding usage with estimated=$estimated and returns the same counts to the caller', async ({
                                                                                                                 usage,
                                                                                                                 promptTokens,
                                                                                                                 estimated
                                                                                                             }) => {
        const record = vi.spyOn(aiUsageApi, 'record').mockResolvedValue(undefined);
        const onUsage = vi.fn();
        const transport = async () => ({
            status: 200,
            body: JSON.stringify({data: [{embedding: [1, 0]}, {embedding: [0, 1]}], usage})
        });
        try {
            await expect(requestEmbeddings(provider, 'fixture-key', ['甲乙', 'abcd'], {
                transport,
                onUsage
            })).resolves.toEqual([[1, 0], [0, 1]]);
            const counts = {promptTokens, completionTokens: 0, totalTokens: promptTokens};
            expect(onUsage).toHaveBeenCalledExactlyOnceWith({...counts, ...(estimated ? {estimated: true} : {})});
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                ...counts,
                estimated,
                scene: 'embedding',
                providerId: provider.id,
                model: provider.embeddingModel,
                status: 'success',
                latencyMs: expect.any(Number)
            }));
            expect(JSON.stringify(record.mock.calls)).not.toMatch(/fixture-key|甲乙|abcd/);
        } finally {
            record.mockRestore();
        }
    });

    it('reports usage to an embedding probe without adding a second ledger entry', async () => {
        const record = vi.spyOn(aiUsageApi, 'record').mockResolvedValue(undefined);
        const onUsage = vi.fn();
        try {
            const transport = async () => ({
                status: 200,
                body: '{"data":[{"embedding":[1,0]}],"usage":{"prompt_tokens":4,"total_tokens":4}}'
            });
            await expect(requestEmbeddings(provider, '', ['Probe'], {
                transport,
                onUsage,
                trackUsage: false
            })).resolves.toEqual([[1, 0]]);
            expect(onUsage).toHaveBeenCalledExactlyOnceWith({promptTokens: 4, completionTokens: 0, totalTokens: 4});
            expect(record).not.toHaveBeenCalled();
        } finally {
            record.mockRestore();
        }
    });

    it.each([
        {data: [{index: 0, embedding: [1, 0]}]},
        {data: [{index: 0, embedding: [1, 0]}, {index: 0, embedding: [0, 1]}]},
        {data: [{index: 0, embedding: [1, 0]}, {index: 1, embedding: [1, 0, 1]}]},
        {data: [{index: 0, embedding: [0, 0]}, {index: 1, embedding: [0, 1]}]},
    ])('rejects missing, duplicated, mismatched or zero vectors', async ({data}) => {
        await expect(requestEmbeddings(provider, 'test-key', ['A', 'B'], {
            transport: async () => ({
                status: 200,
                body: JSON.stringify({data})
            })
        })).rejects.toThrow(/向量|索引/);
    });

    it('does not use the chat model when no embedding model has been configured', async () => {
        const transport = vi.fn();
        await expect(requestEmbeddings({
            ...provider,
            embeddingModel: ''
        }, 'test-key', ['A'], {transport})).rejects.toThrow('embedding');
        expect(transport).not.toHaveBeenCalled();
    });

    it('cancels a delayed embedding even when transport ignores the signal', async () => {
        const controller = new AbortController();
        const record = vi.spyOn(aiUsageApi, 'record').mockResolvedValue(undefined);
        try {
            const work = requestEmbeddings(provider, 'test-key', ['A'], {
                signal: controller.signal,
                transport: () => new Promise(() => undefined)
            });
            const rejected = expect(work).rejects.toMatchObject({name: 'AbortError'});
            controller.abort();
            await rejected;
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                scene: 'embedding', status: 'cancelled',
                errorSummary: 'cancelled', promptTokens: 1, totalTokens: 1, estimated: true
            }));
        } finally {
            record.mockRestore();
        }
    });
});

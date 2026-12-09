import {createKnowledgeTestDependencies} from '../test/knowledgeTestSupport';
import {webcrypto} from 'node:crypto';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {AiCompletionOptions, AiStreamOptions, AiTokenUsage} from './openAiClient';
import {streamCompletion} from './openAiClient';
import {AiService, boundedHistory, parseMetadataResponse, verifyCitations} from './aiService';
import {aiUsageApi} from './aiUsageTracker';
import {defaultAiPrompts, maxAiPromptLength} from './aiPrompts';
import {KnowledgeService} from './knowledgeService';
import type {requestEmbeddings} from './embeddingsClient';
import {LibraryService} from '../library/libraryService';
import {emptyMetadata, type LibrarySnapshot} from '../library/libraryModels';
import type {LibraryStorage} from '../library/libraryStorage';

function setup(pages = [{
    page: 1,
    text: 'Attention improves learning through cognitive mechanisms.'
}], embeddings?: typeof requestEmbeddings) {
    let snapshot: LibrarySnapshot | null = null;
    let revision = 0;
    const files = new Map<string, Uint8Array>();
    const storage: LibraryStorage = {
        async load() {
            return {revision, data: structuredClone(snapshot)};
        },
        async commit(expected, data, blobs) {
            if (expected !== revision) throw new Error('conflict');
            for (const blob of blobs) {
                if (blob.bytes) files.set(blob.id, blob.bytes.slice());
                else files.delete(blob.id);
            }
            snapshot = structuredClone(data);
            return ++revision;
        },
        async readFile(id) {
            return files.get(id)!.slice();
        },
    };
    const library = new LibraryService(storage, async () => ({
        metadata: {...emptyMetadata('Attention study'), abstract: 'Attention improves learning.'},
        pages, pageCount: pages.length,
    }));
    const completion = vi.fn().mockResolvedValue('{"researchFields":["认知神经"],"disciplines":["神经科学"],"year":"2025","journalType":"期刊论文","researchTopics":["注意力"]}');
    const ai = new AiService(library, completion, {...createKnowledgeTestDependencies(), ...(embeddings ? {embeddings} : {})});
    return {
        library,
        ai,
        completion,
        storage,
        snapshot: () => structuredClone(snapshot),
        persisted: () => JSON.stringify(snapshot)
    };
}

const pdf = new TextEncoder().encode('%PDF-1.7\nAI fixture');
const profile = {name: '兼容厂商', baseUrl: 'https://example.org/v1', model: 'research-model'};

function readerRequest() {
    return {
        title: 'Opened PDF', scope: 'page' as const, currentPage: 2, pageCount: 3,
        readPageText: vi.fn(async () => 'Evidence on the current page.'),
        signal: new AbortController().signal,
    };
}

beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
});

describe('research AI service', () => {
    it('records successful direct chat, library chat, reader chat and enrichment with actual usage and per-call latency', async () => {
        const {ai, library, completion} = setup();
        const record = vi.spyOn(aiUsageApi, 'record');
        const clock = vi.spyOn(performance, 'now');
        const usage: AiTokenUsage = {
            promptTokens: 300,
            completionTokens: 40,
            reasoningTokens: 8,
            cachedTokens: 100,
            totalTokens: 340
        };
        let elapsed = 500;
        clock.mockImplementation(() => elapsed);
        completion.mockImplementation(async (_provider, _key, _messages, options: AiCompletionOptions) => {
            elapsed += 17;
            options.onUsage?.(usage);
            return '{"researchFields":["Cognitive science"]}';
        });
        try {
            const provider = await ai.saveProvider(profile, 'fixture-secret');
            await ai.ask('First question has no library context');
            const paper = await library.importPdf(pdf, 'private-usage-fixture.pdf');
            await ai.ask('What does the paper say about attention?', {paperIds: [paper.id]});
            await ai.askAboutDocument('Summarize the current page', readerRequest());
            await ai.enrich(paper.id);

            expect(record.mock.calls.map(([entry]) => entry.scene)).toEqual(['direct_chat', 'library_chat', 'reader_chat', 'enrich']);
            for (const [entry] of record.mock.calls) {
                expect(entry).toMatchObject({
                    ...usage, providerId: provider.id, providerName: provider.name, model: provider.model,
                    estimated: false, latencyMs: 17, status: 'success'
                });
                expect(entry.errorSummary).toBeUndefined();
            }
            expect(JSON.stringify(record.mock.calls)).not.toMatch(/fixture-secret|private-usage-fixture|First question|Evidence on the current page|Cognitive science/);
        } finally {
            clock.mockRestore();
            record.mockRestore();
            ai.dispose();
        }
    });

    it('records chat and embedding probes once each under the models they actually call', async () => {
        const usage: AiTokenUsage = {promptTokens: 22, completionTokens: 0, totalTokens: 22};
        const embeddings = vi.fn<typeof requestEmbeddings>().mockImplementation(async (_provider, _key, _texts, options) => {
            options?.onUsage?.(usage);
            return [[0, 1]];
        });
        const {ai, completion} = setup(undefined, embeddings);
        const record = vi.spyOn(aiUsageApi, 'record');
        try {
            await ai.saveProvider({...profile, embeddingModel: 'local-embedding'});
            completion.mockResolvedValueOnce('OK');
            await ai.testConnection();
            await expect(ai.testEmbeddingConnection()).resolves.toBe(2);
            expect(embeddings).toHaveBeenCalledExactlyOnceWith(expect.any(Object), '', ['知识库向量连接验证。'],
                expect.objectContaining({trackUsage: false, onUsage: expect.any(Function)}));
            expect(record.mock.calls.map(([entry]) => entry)).toEqual([
                expect.objectContaining({
                    scene: 'probe',
                    model: profile.model,
                    estimated: true,
                    status: 'success',
                    latencyMs: expect.any(Number)
                }),
                expect.objectContaining({
                    ...usage,
                    scene: 'probe',
                    model: 'local-embedding',
                    estimated: false,
                    status: 'success',
                    latencyMs: expect.any(Number)
                }),
            ]);
        } finally {
            record.mockRestore();
            ai.dispose();
        }
    });

    it('returns an answer while usage persistence is pending and tolerates a failed write', async () => {
        const {ai, completion} = setup();
        let fail!: (error: Error) => void;
        const record = vi.spyOn(aiUsageApi, 'record').mockImplementationOnce(() => new Promise((_resolve, reject) => {
            fail = reject;
        }))
            .mockRejectedValueOnce(new Error('账本不可写'));
        try {
            await ai.saveProvider(profile);
            completion.mockResolvedValue('Readable answer');
            await expect(ai.ask('First question')).resolves.toMatchObject({text: 'Readable answer'});
            expect(record).toHaveBeenCalledOnce();
            fail(new Error('账本不可写'));
            await expect(ai.askAboutDocument('Another question', readerRequest())).resolves.toMatchObject({text: 'Readable answer'});
            expect(record).toHaveBeenCalledTimes(2);
        } finally {
            record.mockRestore();
            ai.dispose();
        }
    });

    it('uses a keyless provider for chat, reader questions, connection probes and automatic vector indexing', async () => {
        const embeddings = vi.fn<typeof requestEmbeddings>().mockImplementation(async (_provider, _key, texts) => texts.map(() => [1, 0]));
        const {ai, library, completion} = setup(undefined, embeddings);
        try {
            const local = await ai.saveProvider({
                ...profile,
                name: '本地模型',
                baseUrl: 'http://localhost:11434/v1',
                embeddingModel: 'local-embedding'
            });
            expect(ai.hasApiKey(local.id)).toBe(false);
            await expect(ai.testConnection()).resolves.toBeUndefined();
            await expect(ai.ask('Hello', {grounding: 'direct'})).resolves.toMatchObject({providerName: local.name});
            await expect(ai.askAboutDocument('Explain this page', readerRequest())).resolves.toMatchObject({providerName: local.name});
            expect(completion).toHaveBeenCalledTimes(3);
            expect(completion.mock.calls.every(([, key]) => key === '')).toBe(true);
            await expect(ai.testEmbeddingConnection()).resolves.toBe(2);

            await ai.setAutoEnrich(true);
            const paper = await library.importPdf(pdf, 'local-model-paper.pdf');
            await vi.waitFor(() => {
                expect(library.getPaper(paper.id)?.aiStatus).toBe('ready');
                expect(ai.getView().indexedPaperIds).toContain(paper.id);
            });
            expect(completion).toHaveBeenCalledTimes(4);
            expect(completion.mock.calls.every(([, key]) => key === '')).toBe(true);
            expect(embeddings.mock.calls.some(([, , texts]) => texts.some((text) => text.includes('Attention improves learning')))).toBe(true);
            expect(embeddings.mock.calls.every(([, key]) => key === '')).toBe(true);
        } finally {
            ai.dispose();
        }
    });

    it('blocks encrypted credentials before chat, reader probes and automation until the password is unlocked', async () => {
        const {ai, library, completion, storage} = setup();
        const provider = await ai.saveProvider({
            ...profile,
            embeddingModel: 'embedding'
        }, 'encrypted-key', 'vault password');
        ai.dispose();
        const embeddings = vi.fn<typeof requestEmbeddings>().mockResolvedValue([[1, 0]]);
        const restored = new AiService(library, completion, {...createKnowledgeTestDependencies(), embeddings});
        const request = readerRequest();
        try {
            const locked = '该厂商的密钥已加密保存，请先输入密码解锁。';
            await expect(restored.ask('Hello', {grounding: 'direct'})).rejects.toThrow(locked);
            await expect(restored.askAboutDocument('Explain', {
                ...request,
                providerId: provider.id
            })).rejects.toThrow(locked);
            await expect(restored.testConnection()).rejects.toThrow(locked);
            await expect(restored.testEmbeddingConnection()).rejects.toThrow(locked);
            await expect(restored.setAutoEnrich(true)).rejects.toThrow(locked);
            await expect(restored.estimateHypergraph()).rejects.toThrow(locked);
            await expect(restored.buildHypergraph()).rejects.toThrow(locked);
            expect(request.readPageText).not.toHaveBeenCalled();
            expect(completion).not.toHaveBeenCalled();
            expect(embeddings).not.toHaveBeenCalled();
            expect((await storage.load()).data?.ai.autoEnrich).toBe(false);
            await restored.unlockSavedKey(provider.id, 'vault password');
            await restored.testConnection();
            expect(completion).toHaveBeenLastCalledWith(expect.objectContaining({id: provider.id}), 'encrypted-key', expect.any(Array), expect.any(Object));
        } finally {
            restored.dispose();
        }
    });

    it('builds local text indexes without a provider and uses BM25 with chunk identity after chat is configured', async () => {
        const {ai, library, completion} = setup();
        const paper = await library.importPdf(pdf, 'local-text.pdf');
        await ai.buildKnowledge([paper.id], false);
        expect(ai.getView().indexedPaperIds).toContain(paper.id);
        expect(completion).not.toHaveBeenCalled();
        await ai.saveProvider(profile, 'session-key');
        completion.mockResolvedValueOnce('Attention improves learning [S1]');
        const answer = await ai.ask('Attention', {paperIds: [paper.id]});
        expect(answer.retrieval).toBe('bm25');
        expect(answer.sources[0]).toMatchObject({
            paperId: paper.id,
            page: 1,
            chunkId: `${paper.id}:0`,
            hitSource: 'bm25'
        });
        const request = JSON.parse(completion.mock.calls.at(-1)![2].at(-1).content);
        expect(request.sources).toEqual(answer.sources);
        ai.dispose();
    });

    it.each(['bm25', 'local-hybrid'] as const)('restores %s retrieval metadata from persisted conversations', async (retrieval) => {
        const {ai, storage, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        ai.saveAssistantSession({
            epoch: ai.getView().answerEpoch,
            draft: '追问',
            scope: 'all',
            selectedPaperIds: [],
            fileQuery: '',
            mode: 'direct',
            messages: [
                {id: 1, role: 'user', content: '问题', contextKey: 'direct'},
                {id: 2, role: 'assistant', content: '回答', contextKey: 'direct', retrieval},
            ]
        });
        await ai.flushAssistantSession();
        ai.dispose();
        const restored = new AiService(new LibraryService(storage), completion, createKnowledgeTestDependencies());
        await restored.loadAssistantSession();
        expect(restored.getAssistantSession()?.messages.at(-1)).toMatchObject({content: '回答', retrieval});
        expect(restored.getAssistantSession()?.draft).toBe('追问');
        restored.dispose();
    });

    it('validates, persists and clears generation parameters while preserving legacy callers', async () => {
        const {ai, library, storage, completion} = setup();
        const config = {maxTokens: 8192, contextWindow: 128000, temperature: 0, thinkingMode: 'enabled' as const};
        const saved = await ai.saveProvider({...profile, ...config}, 'device-key', undefined, true);
        expect(saved).toMatchObject(config);
        await ai.saveProvider({...profile, id: saved.id, name: '更新厂商名称'});
        expect(library.getView().snapshot.ai.providers[0]).toMatchObject(config);
        ai.dispose();
        const restoredLibrary = new LibraryService(storage);
        const restored = new AiService(restoredLibrary, completion, createKnowledgeTestDependencies());
        await restoredLibrary.initialize();
        expect(restoredLibrary.getView().snapshot.ai.providers[0]).toMatchObject(config);
        await restored.saveProvider({
            ...profile,
            id: saved.id,
            maxTokens: undefined,
            contextWindow: undefined,
            temperature: undefined,
            thinkingMode: undefined
        });
        for (const field of Object.keys(config)) expect(restoredLibrary.getView().snapshot.ai.providers[0]).not.toHaveProperty(field);
        expect(restored.hasApiKey(saved.id)).toBe(true);
        restored.dispose();
    });

    it.each([
        ['maxTokens', 0, '最大输出 Token'], ['maxTokens', -1, '最大输出 Token'],
        ['maxTokens', 1.5, '最大输出 Token'], ['maxTokens', 10000001, '最大输出 Token'],
        ['maxTokens', Number.NaN, '最大输出 Token'], ['contextWindow', Number.POSITIVE_INFINITY, '上下文窗口'],
        ['contextWindow', -100, '上下文窗口'], ['temperature', -0.1, '温度'],
        ['temperature', 2.1, '温度'], ['temperature', Number.NaN, '温度'], ['thinkingMode', 'invalid', '思考模式'],
    ])('rejects invalid %s=%s before persisting or clearing credentials', async (field, value, label) => {
        const {ai, library} = setup();
        const saved = await ai.saveProvider(profile, 'session-key');
        await expect(ai.saveProvider({...profile, id: saved.id, [field]: value})).rejects.toThrow(label);
        expect(library.getView().snapshot.ai.providers).toEqual([saved]);
        expect(ai.hasApiKey(saved.id)).toBe(true);
        ai.dispose();
    });

    it('forwards reasoning and usage in non-streaming fallback without dropping answer metadata', async () => {
        const {ai: previous, library, completion} = setup();
        await previous.saveProvider(profile, 'device-key', undefined, true);
        previous.dispose();
        const usage: AiTokenUsage = {
            promptTokens: 80,
            completionTokens: 20,
            totalTokens: 100,
            reasoningTokens: 12,
            cachedTokens: 30
        };
        completion.mockImplementationOnce(async (_provider, _key, _messages, options: AiCompletionOptions) => {
            options.onReasoning?.('先核对证据。');
            options.onUsage?.(usage);
            return '最终回答';
        });
        const streaming = vi.fn().mockRejectedValue(Object.assign(new Error('No streaming'), {status: 405}));
        const ai = new AiService(library, completion, createKnowledgeTestDependencies(), streaming);
        const record = vi.spyOn(aiUsageApi, 'record');
        try {
            const onReasoning = vi.fn();
            const onUsage = vi.fn();
            const answer = await ai.ask('问题', {grounding: 'direct', onDelta: vi.fn(), onReasoning, onUsage});
            expect(answer).toMatchObject({text: '最终回答', reasoning: '先核对证据。', usage});
            expect(answer.thinkingDurationMs).toBeUndefined();
            expect(onReasoning).toHaveBeenCalledExactlyOnceWith('先核对证据。');
            expect(onUsage).toHaveBeenCalledExactlyOnceWith(usage);
            expect(streaming).toHaveBeenCalledOnce();
            expect(completion).toHaveBeenCalledOnce();
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                ...usage,
                scene: 'direct_chat',
                status: 'success',
                estimated: false
            }));
        } finally {
            record.mockRestore();
            ai.dispose();
        }
    });

    it('stops the thinking clock at the first answer delta and retains authoritative usage', async () => {
        const {ai: previous, library, completion} = setup();
        await previous.saveProvider(profile, 'device-key', undefined, true);
        previous.dispose();
        const clock = vi.spyOn(Date, 'now');
        const usage: AiTokenUsage = {promptTokens: 120, completionTokens: 35, totalTokens: 155};
        const streaming = vi.fn(async (_provider: unknown, _key: unknown, _messages: unknown, options: AiStreamOptions = {}) => {
            clock.mockReturnValue(1000);
            options.onReasoning?.('检查');
            clock.mockReturnValue(3400);
            options.onDelta?.('答案');
            clock.mockReturnValue(9900);
            options.onReasoning?.('补充思考');
            options.onUsage?.(usage);
            return '答案';
        });
        const ai = new AiService(library, completion, createKnowledgeTestDependencies(), streaming);
        try {
            const onUsage = vi.fn();
            const answer = await ai.ask('问题', {grounding: 'direct', onDelta: vi.fn(), onUsage});
            expect(answer).toMatchObject({text: '答案', reasoning: '检查补充思考', usage, thinkingDurationMs: 2400});
            expect(onUsage).toHaveBeenCalledExactlyOnceWith(usage);
        } finally {
            clock.mockRestore();
            ai.dispose();
        }
    });

    it('estimates usage for custom completion adapters and preserves it through session persistence', async () => {
        const {ai, completion, library, storage} = setup();
        await ai.saveProvider(profile, 'session-key');
        completion.mockResolvedValueOnce('中文 answer');
        const onUsage = vi.fn();
        const answer = await ai.ask('一个问题', {grounding: 'direct', onUsage});
        expect(answer.usage).toMatchObject({
            estimated: true,
            promptTokens: expect.any(Number),
            completionTokens: expect.any(Number)
        });
        expect(answer.usage!.totalTokens).toBe(answer.usage!.promptTokens + answer.usage!.completionTokens);
        expect(onUsage).toHaveBeenCalledExactlyOnceWith(answer.usage);
        ai.saveAssistantSession({
            epoch: ai.getView().answerEpoch,
            draft: '',
            scope: 'all',
            selectedPaperIds: [],
            fileQuery: '',
            mode: 'direct',
            messages: [{
                id: 1,
                role: 'assistant',
                content: answer.text,
                contextKey: 'direct',
                usage: answer.usage,
                reasoning: '思考',
                thinkingDurationMs: 2500
            }]
        });
        await ai.flushAssistantSession();
        ai.dispose();
        const restored = new AiService(new LibraryService(storage), completion, createKnowledgeTestDependencies());
        await restored.loadAssistantSession();
        expect(restored.getAssistantSession()?.messages[0]).toMatchObject({
            usage: answer.usage,
            thinkingDurationMs: 2500
        });
        restored.dispose();
    });

    it('drops malformed optional metrics when restoring a session without losing the conversation', async () => {
        const {ai, library, storage, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        const malformedUsages = [null, {totalTokens: 42}, {promptTokens: -1, completionTokens: 2, totalTokens: 1},
            {promptTokens: 1, completionTokens: 2, totalTokens: 3, estimated: 'yes'}];
        ai.saveAssistantSession({
            epoch: ai.getView().answerEpoch,
            draft: '保留草稿',
            scope: 'all',
            selectedPaperIds: [],
            fileQuery: '',
            mode: 'direct',
            messages: malformedUsages.map((usage, index) => ({
                id: index + 1, contextKey: 'direct', role: 'assistant', content: `正文 ${index}`,
                reasoning: '有效思考文本', usage: usage as unknown as AiTokenUsage, thinkingDurationMs: -1
            }))
        });
        await ai.flushAssistantSession();
        ai.dispose();
        const restored = new AiService(new LibraryService(storage), completion, createKnowledgeTestDependencies());
        await restored.loadAssistantSession();
        const session = restored.getAssistantSession()!;
        expect(session.draft).toBe('保留草稿');
        expect(session.messages).toHaveLength(4);
        for (const [index, message] of session.messages.entries()) {
            expect(message.content).toBe(`正文 ${index}`);
            expect(message.reasoning).toBe('有效思考文本');
            expect(message).not.toHaveProperty('usage');
            expect(message).not.toHaveProperty('thinkingDurationMs');
        }
        restored.dispose();
    });

    it('passes reasoning and usage through reader-document fallback while preserving page sources', async () => {
        const {ai: previous, library, completion} = setup();
        await previous.saveProvider(profile, 'device-key', undefined, true);
        previous.dispose();
        const usage: AiTokenUsage = {promptTokens: 5, completionTokens: 10, totalTokens: 15};
        completion.mockImplementationOnce(async (_provider, _key, _messages, options: AiCompletionOptions) => {
            options.onReasoning?.('检查当前页');
            options.onUsage?.(usage);
            return '结论 [S1]';
        });
        const ai = new AiService(library, completion, createKnowledgeTestDependencies(), vi.fn().mockRejectedValue(Object.assign(new Error('No SSE'), {code: 'AI_STREAM_EMPTY'})));
        const onReasoning = vi.fn();
        const onUsage = vi.fn();
        const answer = await ai.askAboutDocument('概括当前页', {
            title: 'PDF',
            scope: 'page',
            currentPage: 1,
            pageCount: 1,
            signal: new AbortController().signal,
            readPageText: async () => '证据',
            onDelta: vi.fn(),
            onReasoning,
            onUsage
        });
        expect(answer).toMatchObject({text: '结论 [S1]', reasoning: '检查当前页', usage, model: profile.model});
        expect(answer.sources).toHaveLength(1);
        expect(onReasoning).toHaveBeenCalledExactlyOnceWith('检查当前页');
        expect(onUsage).toHaveBeenCalledExactlyOnceWith(usage);
        ai.dispose();
    });

    it('does not submit another completion after a provider reports billed usage without an answer', async () => {
        const {ai: previous, library, completion} = setup();
        await previous.saveProvider(profile, 'device-key', undefined, true);
        previous.dispose();
        const streaming: typeof streamCompletion = (provider, key, messages, options = {}) => streamCompletion(provider, key, messages, {
            ...options, transport: async (_request, onEvent) => {
                onEvent({kind: 'status', status: 200});
                onEvent({
                    kind: 'chunk',
                    data: 'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":0,"total_tokens":10}}\n\ndata: [DONE]\n\n'
                });
                onEvent({kind: 'end'});
            },
        });
        const ai = new AiService(library, completion, createKnowledgeTestDependencies(), streaming);
        const record = vi.spyOn(aiUsageApi, 'record');
        try {
            await expect(ai.ask('问题', {grounding: 'direct', onDelta: vi.fn()})).rejects.toThrow('回答');
            expect(completion).not.toHaveBeenCalled();
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                scene: 'direct_chat', status: 'error',
                promptTokens: 10, completionTokens: 0, totalTokens: 10, estimated: false
            }));
        } finally {
            record.mockRestore();
            ai.dispose();
        }
    });

    it('does not retry or publish usage after a stream has produced reasoning and then fails', async () => {
        const {ai: previous, library, completion} = setup();
        await previous.saveProvider(profile, 'device-key', undefined, true);
        previous.dispose();
        const streaming = vi.fn(async (_provider: unknown, _key: unknown, _messages: unknown, options: AiStreamOptions = {}) => {
            options.onReasoning?.('部分思考');
            options.onDelta?.('Partial answer');
            throw Object.assign(new Error('流已中断，包含 fixture-secret 和原文'), {status: 429});
        });
        const ai = new AiService(library, completion, createKnowledgeTestDependencies(), streaming);
        const record = vi.spyOn(aiUsageApi, 'record');
        try {
            const onUsage = vi.fn();
            await expect(ai.ask('问题', {
                grounding: 'direct',
                onReasoning: vi.fn(),
                onUsage
            })).rejects.toThrow('流已中断');
            expect(completion).not.toHaveBeenCalled();
            expect(onUsage).not.toHaveBeenCalled();
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                scene: 'direct_chat', status: 'error',
                errorSummary: 'rate_limit', estimated: true, reasoningTokens: 3, completionTokens: 7
            }));
            expect(JSON.stringify(record.mock.calls)).not.toMatch(/fixture-secret|原文|部分思考|Partial answer/);
        } finally {
            record.mockRestore();
            ai.dispose();
        }
    });

    it('persists independent prompt overrides and applies them to the corresponding model requests', async () => {
        const {ai, library, completion, storage} = setup();
        await ai.saveProvider(profile, 'session-key', undefined, true);
        const paper = await library.importPdf(pdf, 'paper.pdf');
        const conversations = structuredClone(library.getView().snapshot.aiConversations);
        const epoch = ai.getView().answerEpoch;
        const overrides = {
            library: 'Use evidence and list study limitations.',
            direct: 'Answer as a research tutor.',
            reader: 'Explain this PDF in plain language.'
        };
        await ai.savePromptOverrides({library: `  ${overrides.library}  `, direct: overrides.direct});
        await ai.savePromptOverrides({reader: overrides.reader});
        expect(library.getView().snapshot.aiConversations).toEqual(conversations);
        expect(ai.getView().answerEpoch).toBe(epoch);
        ai.dispose();

        const restoredLibrary = new LibraryService(storage);
        const restoredAi = new AiService(restoredLibrary, completion, createKnowledgeTestDependencies());
        await restoredLibrary.initialize();
        expect(restoredLibrary.getView().snapshot.ai.prompts).toEqual(overrides);
        const latestSystemPrompt = () => completion.mock.calls.at(-1)![2][0];
        await restoredAi.ask('What did the study find?', {grounding: 'library', paperIds: [paper.id]});
        expect(latestSystemPrompt()).toEqual({role: 'system', content: overrides.library});
        const history = [{role: 'user' as const, content: 'What is attention?'}, {
            role: 'assistant' as const,
            content: 'Attention is focus.'
        }];
        await restoredAi.ask('Give an example.', {grounding: 'direct', history});
        expect(completion.mock.calls.at(-1)![2]).toEqual([
            {role: 'system', content: overrides.direct}, ...history, {role: 'user', content: 'Give an example.'},
        ]);
        await restoredAi.askAboutDocument('Explain', {
            title: 'Opened PDF', scope: 'page', currentPage: 1, pageCount: 1, signal: new AbortController().signal,
            readPageText: async () => 'PDF text',
        });
        expect(latestSystemPrompt()).toEqual({role: 'system', content: overrides.reader});

        await expect(restoredAi.savePromptOverrides({
            library: ' ',
            reader: 'x'.repeat(maxAiPromptLength + 1)
        })).rejects.toThrow('每个提示词最多');
        expect(restoredLibrary.getView().snapshot.ai.prompts).toEqual(overrides);
        await restoredAi.savePromptOverrides({direct: '   ', reader: defaultAiPrompts.reader});
        expect(restoredLibrary.getView().snapshot.ai.prompts).toEqual({library: overrides.library});
        await restoredAi.ask('Give an example.', {grounding: 'direct'});
        expect(latestSystemPrompt()).toEqual({role: 'system', content: defaultAiPrompts.direct});
        restoredAi.dispose();
    });

    it('uses the open PDF for full-document questions and removes unsupported citations', async () => {
        const {ai, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        completion.mockResolvedValueOnce('Evidence [S1] and [S2], invented [S99].');
        const readPageText = vi.fn(async (page: number) => page === 10 ? 'The hippocampus is mentioned here.' : `Text from page ${page}.`);
        const answer = await ai.askAboutDocument('Where is the hippocampus mentioned?', {
            title: 'Reading-only PDF', scope: 'document', currentPage: 2, pageCount: 12, readPageText,
            signal: new AbortController().signal,
        });
        const messages = completion.mock.calls.at(-1)![2];
        const payload = JSON.parse(messages.at(-1).content);
        expect(readPageText).toHaveBeenCalledTimes(12);
        expect(payload.sources).toHaveLength(6);
        expect(payload.sources.slice(0, 2)).toEqual([
            {label: 'S1', page: 2, excerpt: 'Text from page 2.'},
            {label: 'S2', page: 10, excerpt: 'The hippocampus is mentioned here.'},
        ]);
        expect(answer.text).toContain('Evidence [S1] and [S2]');
        expect(answer.text).not.toContain('[S99]');
        ai.dispose();
    });

    it('keeps a textless current page from triggering a provider request', async () => {
        const {ai, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        const readPageText = vi.fn(async () => '  ');
        await expect(ai.askAboutDocument('Summarize this page', {
            title: 'Scanned PDF', scope: 'page', currentPage: 3, pageCount: 4, readPageText,
            signal: new AbortController().signal,
        })).rejects.toThrow('当前页没有可读取的文字');
        expect(readPageText).toHaveBeenCalledExactlyOnceWith(3);
        expect(completion).not.toHaveBeenCalled();
        ai.dispose();
    });

    it.each(['unset', 'locked'] as const)('loads remembered keys on a cold reader start when the active provider is %s', async (active) => {
        const {ai, library, completion, storage} = setup();
        const first = await ai.saveProvider(profile, 'locked-key', 'vault password');
        const remembered = await ai.saveProvider({
            name: '本机记住',
            baseUrl: 'https://remembered.example/v1',
            model: 'remembered-model'
        }, 'remembered-key', undefined, true);
        if (active === 'unset') {
            await library.saveAiSettings({...library.getView().snapshot.ai, activeProviderId: null});
        }
        ai.dispose();

        const coldLibrary = new LibraryService(storage);
        const coldAi = new AiService(coldLibrary, completion, createKnowledgeTestDependencies());
        expect(coldLibrary.getView().loaded).toBe(false);
        expect(coldAi.getView().keyProviderIds).toEqual([]);
        const question = readerRequest();
        await expect(coldAi.askAboutDocument('Explain this page', question)).resolves.toMatchObject({
            providerName: '本机记住',
            model: 'remembered-model'
        });
        expect(coldAi.getView().keyProviderIds).toEqual([remembered.id]);
        expect(question.readPageText).toHaveBeenCalledExactlyOnceWith(2);
        expect(completion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            id: remembered.id,
            model: 'remembered-model'
        }), 'remembered-key', expect.any(Array), expect.any(Object));
        expect(coldLibrary.getView().snapshot.ai.activeProviderId).toBe(active === 'unset' ? null : first.id);
        await expect(coldAi.ask('Ask the main assistant', {grounding: 'direct'})).rejects.toThrow('密码解锁');
        expect(completion).toHaveBeenCalledTimes(1);
        coldAi.dispose();
    });

    it('uses a ready conversation model and falls back to the active provider when that model is gone', async () => {
        const {ai, library, completion} = setup();
        const first = await ai.saveProvider(profile, 'first-key');
        const second = await ai.saveProvider({
            name: '新厂商',
            baseUrl: 'https://second.example/v1',
            model: 'default-model',
            models: ['reader-model']
        }, 'second-key');
        const id = library.getView().snapshot.aiConversations!.activeId;
        const useConversationModel = (model: string) => library.saveAiSettings(library.getView().snapshot.ai, {
            id,
            selection: {providerId: second.id, model}
        });

        await useConversationModel('reader-model');
        await ai.askAboutDocument('Explain this page', readerRequest());
        expect(completion).toHaveBeenLastCalledWith(expect.objectContaining({
            id: second.id,
            model: 'reader-model'
        }), 'second-key', expect.any(Array), expect.any(Object));

        await useConversationModel('removed-model');
        await ai.askAboutDocument('Explain this page', readerRequest());
        expect(completion).toHaveBeenLastCalledWith(expect.objectContaining({
            id: first.id,
            model: profile.model
        }), 'first-key', expect.any(Array), expect.any(Object));
        ai.dispose();
    });

    it('sends reader requests with the selected provider and model without changing the main conversation', async () => {
        const {ai, library, completion} = setup();
        const first = await ai.saveProvider(profile, 'first-key');
        const second = await ai.saveProvider({
            name: '阅读厂商',
            baseUrl: 'https://reader.example/v1',
            model: 'default-model',
            models: ['reader-model']
        }, 'reader-key');
        const settings = structuredClone(library.getView().snapshot.ai);
        const selection = ai.getView().conversationSelection;

        await expect(ai.askAboutDocument('阅读问题', {
            ...readerRequest(), providerId: second.id, model: 'reader-model',
        })).resolves.toMatchObject({providerName: second.name, model: 'reader-model'});
        expect(completion).toHaveBeenLastCalledWith(expect.objectContaining({
            id: second.id,
            baseUrl: second.baseUrl,
            model: 'reader-model'
        }), 'reader-key', expect.any(Array), expect.any(Object));
        expect(ai.getView().conversationSelection).toEqual(selection);
        expect(library.getView().snapshot.ai).toEqual(settings);
        await ai.ask('主会话问题', {grounding: 'direct'});
        expect(completion).toHaveBeenLastCalledWith(expect.objectContaining({
            id: first.id,
            model: profile.model
        }), 'first-key', expect.any(Array), expect.any(Object));
        ai.dispose();
    });

    it('rejects explicitly selected providers and models that cannot be used before reading PDF text', async () => {
        const {ai, completion, storage} = setup();
        const ready = await ai.saveProvider(profile, 'remembered-key', undefined, true);
        const locked = await ai.saveProvider({
            name: '已加密',
            baseUrl: 'https://locked.example/v1',
            model: 'locked-model'
        }, 'locked-key', 'vault password');
        const sessionOnly = await ai.saveProvider({
            name: '未记住',
            baseUrl: 'https://session.example/v1',
            model: 'session-model'
        }, 'session-key');
        ai.dispose();

        const restored = new AiService(new LibraryService(storage), completion, createKnowledgeTestDependencies());
        const question = readerRequest();
        await expect(restored.askAboutDocument('Explain', {
            ...question,
            providerId: 'removed-provider'
        })).rejects.toThrow('已删除');
        await expect(restored.askAboutDocument('Explain', {
            ...question,
            providerId: ready.id,
            model: 'removed-model'
        })).rejects.toThrow('不在所选厂商的配置中');
        await expect(restored.askAboutDocument('Explain', {
            ...question,
            providerId: locked.id
        })).rejects.toThrow('密码解锁');
        expect(question.readPageText).not.toHaveBeenCalled();
        expect(completion).not.toHaveBeenCalled();

        await restored.askAboutDocument('Explain', {...question, providerId: sessionOnly.id});
        expect(completion).toHaveBeenLastCalledWith(expect.objectContaining({id: sessionOnly.id}), '', expect.any(Array), expect.any(Object));
        completion.mockClear();

        await restored.unlockSavedKey(locked.id, 'vault password');
        await restored.askAboutDocument('Explain', {...question, providerId: locked.id});
        expect(completion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            id: locked.id,
            model: locked.model
        }), 'locked-key', expect.any(Array), expect.any(Object));
        restored.dispose();
    });

    it('normalizes model presets and preserves them when an existing caller saves without a model list', async () => {
        const {ai, library} = setup();
        const provider = await ai.saveProvider({
            ...profile,
            models: [' research-model ', 'fast-model', '', 'fast-model', ' deep-model ']
        });
        expect(provider.models).toEqual(['research-model', 'fast-model', 'deep-model']);
        await ai.saveProvider({...profile, id: provider.id, name: '修改后的厂商'});
        expect(library.getView().snapshot.ai.providers[0].models).toEqual(provider.models);
        await expect(ai.saveProvider({...profile, id: provider.id, models: ['x'.repeat(201)]})).rejects.toThrow('200');
        expect(library.getView().snapshot.ai.providers[0].models).toEqual(provider.models);
        ai.dispose();
    });

    it('routes chat and enrichment to the selected model and restores each provider selection after restart', async () => {
        const {ai, library, completion, storage} = setup();
        const first = await ai.saveProvider({
            ...profile,
            models: ['research-model', 'fast-model']
        }, 'first-device-key', undefined, true);
        const second = await ai.saveProvider({
            name: '第二家',
            baseUrl: 'https://second.example/v1',
            model: 'second-model',
            models: ['second-model', 'second-fast']
        }, 'second-device-key', undefined, true);
        await ai.selectProvider(first.id, 'fast-model');
        const answer = await ai.ask('Hello', {grounding: 'direct'});
        expect(answer).toMatchObject({providerName: first.name, model: 'fast-model'});
        expect(completion.mock.calls.at(-1)!.slice(0, 2)).toEqual([expect.objectContaining({
            id: first.id,
            model: 'fast-model',
            baseUrl: first.baseUrl
        }), 'first-device-key']);
        await ai.selectProvider(second.id, 'second-fast');
        const paper = await library.importPdf(pdf, 'paper.pdf');
        await ai.enrich(paper.id);
        expect(completion.mock.calls.at(-1)!.slice(0, 2)).toEqual([expect.objectContaining({
            id: second.id,
            model: 'second-fast',
            baseUrl: second.baseUrl
        }), 'second-device-key']);
        await ai.selectProvider(first.id);
        expect(library.getView().snapshot.ai.providers.find((item) => item.id === first.id)?.model).toBe('fast-model');
        ai.dispose();
        const restoredLibrary = new LibraryService(storage);
        const restored = new AiService(restoredLibrary, completion, createKnowledgeTestDependencies());
        await restoredLibrary.initialize();
        expect(restoredLibrary.getView().snapshot.ai.activeProviderId).toBe(first.id);
        expect(restoredLibrary.getView().snapshot.ai.providers.map((item) => item.model)).toEqual(['fast-model', 'second-fast']);
        await restored.testConnection();
        expect(completion.mock.calls.at(-1)!.slice(0, 2)).toEqual([expect.objectContaining({
            id: first.id,
            model: 'fast-model'
        }), 'first-device-key']);
        restored.dispose();
    });

    it('accepts legacy single-model providers and rejects unconfigured selections without changing state', async () => {
        const {ai, library, storage} = setup();
        const provider = await ai.saveProvider(profile, 'session-key');
        const {models: _models, ...legacy} = provider;
        await library.saveAiSettings({...library.getView().snapshot.ai, providers: [legacy]});
        const epoch = ai.getView().answerEpoch;
        const commit = vi.spyOn(storage, 'commit');
        await ai.selectProvider(provider.id, provider.model);
        await expect(ai.selectProvider(provider.id, 'unknown-model')).rejects.toThrow('不在厂商配置中');
        await expect(ai.selectProvider(provider.id, '')).rejects.toThrow('不在厂商配置中');
        await expect(ai.selectProvider('missing')).rejects.toThrow('不存在');
        expect(commit).not.toHaveBeenCalled();
        expect(ai.getView().answerEpoch).toBe(epoch);
        expect(library.getView().snapshot.ai.providers).toEqual([legacy]);
        ai.dispose();
    });

    it('keeps the current selection, key and conversation epoch when persisting a switch fails', async () => {
        const {ai, library, storage} = setup();
        const first = await ai.saveProvider(profile, 'first-key');
        const second = await ai.saveProvider({
            ...profile,
            name: '第二家',
            models: ['research-model', 'fast-model']
        }, 'second-key');
        const before = structuredClone(library.getView().snapshot.ai);
        const epoch = ai.getView().answerEpoch;
        vi.spyOn(storage, 'commit').mockRejectedValueOnce(new Error('磁盘写入失败'));
        await expect(ai.selectProvider(second.id, 'fast-model')).rejects.toThrow('磁盘写入失败');
        expect(library.getView().snapshot.ai).toEqual(before);
        expect(ai.getView().answerEpoch).toBe(epoch);
        expect(ai.hasApiKey(first.id) && ai.hasApiKey(second.id)).toBe(true);
        await ai.selectProvider(second.id, 'fast-model');
        expect(library.getView().snapshot.ai.activeProviderId).toBe(second.id);
        expect(library.getView().snapshot.ai.providers.find((item) => item.id === second.id)?.model).toBe('fast-model');
        expect(ai.getView().answerEpoch).toBe(epoch);
        ai.dispose();
    });

    it('serializes model switches with other provider changes without losing either selection', async () => {
        const {ai, library} = setup();
        const first = await ai.saveProvider({...profile, models: ['fast-model']}, 'first-key');
        const second = await ai.saveProvider({...profile, name: '第二家', models: ['second-model']}, 'second-key');
        await Promise.all([
            ai.selectProvider(first.id, 'fast-model'),
            ai.saveProvider({...profile, name: '第三家'}, 'third-key'),
            ai.selectProvider(second.id, 'second-model'),
        ]);
        const settings = library.getView().snapshot.ai;
        expect(settings.providers).toHaveLength(3);
        expect(settings.activeProviderId).toBe(second.id);
        expect(settings.providers.find((item) => item.id === first.id)?.model).toBe('fast-model');
        expect(settings.providers.find((item) => item.id === second.id)?.model).toBe('second-model');
        ai.dispose();
    });

    it('cancels and discards an old in-flight answer when its model changes', async () => {
        const {ai, completion} = setup();
        const provider = await ai.saveProvider({...profile, models: ['fast-model']}, 'session-key');
        let finish!: (text: string) => void;
        completion.mockImplementationOnce(() => new Promise((resolve) => {
            finish = resolve;
        }));
        const answering = ai.ask('Hello', {grounding: 'direct'});
        const cancelled = expect(answering).rejects.toThrow('回答已取消');
        await vi.waitFor(() => expect(completion).toHaveBeenCalledOnce());
        const signal = completion.mock.calls[0][3].signal as AbortSignal;
        await ai.selectProvider(provider.id, 'fast-model');
        expect(signal.aborted).toBe(true);
        finish('The old model answer');
        await cancelled;
        ai.dispose();
    });

    it('refreshes retrieval state without clearing the shared conversation when switching providers and models', async () => {
        const {ai, library} = setup();
        const first = await ai.saveProvider({...profile, models: ['fast-model']}, 'first-key');
        const second = await ai.saveProvider({
            ...profile,
            name: '第二家',
            embeddingModel: 'other-embedding'
        }, 'second-key');
        const session = {
            epoch: ai.getView().answerEpoch,
            messages: [
                {id: 1, contextKey: 'direct', role: 'user' as const, content: 'Previous question'},
                {id: 2, contextKey: 'direct', role: 'assistant' as const, content: 'Previous answer'},
            ],
            draft: 'Follow-up draft',
            scope: 'all' as const,
            selectedPaperIds: [],
            fileQuery: '',
            mode: 'direct' as const,
        };
        ai.saveAssistantSession(session);
        const clear = vi.spyOn(KnowledgeService.prototype, 'clear');
        try {
            await ai.selectProvider(first.id, 'fast-model');
            expect(ai.getAssistantSession()).toEqual(session);
            await ai.selectProvider(second.id);
            expect(ai.getAssistantSession()).toEqual(session);
            expect(ai.getView().answerEpoch).toBe(session.epoch);
            expect(clear).toHaveBeenCalledTimes(2);
            expect(library.getView().snapshot.ai.activeProviderId).toBe(second.id);
        } finally {
            clear.mockRestore();
            ai.dispose();
        }
    });

    it('ignores late streaming output after a model switch while retaining the existing conversation epoch', async () => {
        const {library, ai: previous, completion} = setup();
        const provider = await previous.saveProvider({
            ...profile,
            models: ['fast-model']
        }, 'device-key', undefined, true);
        previous.dispose();
        let finish!: () => void;
        const streaming = vi.fn((_provider: unknown, _key: unknown, _messages: unknown, options: {
            onDelta?(text: string): void;
            onReasoning?(text: string): void
        } = {}) =>
            new Promise<string>((resolve) => {
                finish = () => {
                    options.onDelta?.('Late answer');
                    options.onReasoning?.('Late reasoning');
                    resolve('Late answer');
                };
            }));
        const ai = new AiService(library, completion, createKnowledgeTestDependencies(), streaming);
        const epoch = ai.getView().answerEpoch;
        const onDelta = vi.fn();
        const onReasoning = vi.fn();
        const answering = ai.ask('Hello', {grounding: 'direct', onDelta, onReasoning});
        const cancelled = expect(answering).rejects.toThrow('回答已取消');
        await vi.waitFor(() => expect(streaming).toHaveBeenCalledOnce());
        await ai.selectProvider(provider.id, 'fast-model');
        finish();
        await cancelled;
        expect(ai.getView().answerEpoch).toBe(epoch);
        expect(onDelta).not.toHaveBeenCalled();
        expect(onReasoning).not.toHaveBeenCalled();
        ai.dispose();
    });

    it('persists the current conversation and draft and restores them in a fresh service', async () => {
        const {library, ai, storage, completion, persisted} = setup();
        await ai.saveProvider(profile, 'session-key');
        const session = {
            epoch: ai.getView().answerEpoch,
            messages: [{id: 1, contextKey: 'direct', role: 'user' as const, content: 'Private session question'}],
            draft: 'Private session draft',
            scope: 'all' as const,
            selectedPaperIds: [],
            fileQuery: '',
            mode: 'direct' as const,
        };
        ai.saveAssistantSession(session);
        expect(ai.getAssistantSession()).toEqual(session);
        await ai.flushAssistantSession();
        expect(persisted()).toContain('Private session draft');
        ai.dispose();
        expect(ai.getAssistantSession()).toBeNull();
        ai.saveAssistantSession(session);
        expect(ai.getAssistantSession()).toBeNull();
        const restoredLibrary = new LibraryService(storage);
        const restarted = new AiService(restoredLibrary, completion, createKnowledgeTestDependencies());
        await restarted.loadAssistantSession();
        expect(restarted.getAssistantSession()).toEqual(session);
        restarted.dispose();
    });

    it('excludes scanned PDFs with no text from an otherwise usable semantic scope', async () => {
        const {library, ai, completion} = setup([]);
        await ai.saveProvider({...profile, embeddingModel: 'embedding-test'}, 'session-key');
        const readable = await library.importPdf(pdf, 'with-abstract.pdf');
        const scan = await library.importPdf(new TextEncoder().encode('%PDF-1.7\nscan'), 'scan.pdf');
        await library.editMetadata(scan.id, {abstract: ''});
        const retrieve = vi.spyOn(KnowledgeService.prototype, 'retrieve').mockResolvedValue([
            {
                id: `${readable.id}:0`,
                paperId: readable.id,
                page: 1,
                title: readable.metadata.title,
                text: readable.metadata.abstract
            },
        ]);
        completion.mockResolvedValue('Attention improves learning. [S1]');
        try {
            const answer = await ai.ask('What improves learning?', {grounding: 'library'});
            expect(retrieve.mock.calls[0][1].map((paper) => paper.id)).toEqual([readable.id]);
            expect(answer.retrieval).toBe('local-hybrid');
            await expect(ai.ask('Only this scan', {paperIds: [scan.id]})).rejects.toThrow('导入或解锁');
            expect(retrieve).toHaveBeenCalledOnce();
        } finally {
            retrieve.mockRestore();
            ai.dispose();
        }
    });

    it('cleans previously public cloud vectors on encryption even after switching to local mode', async () => {
        const {library, ai} = setup();
        await ai.saveKnowledgeSettings('milvus', 'https://milvus.example.test', 'cloud-token');
        await ai.saveKnowledgeSettings('local', '');
        const paper = await library.importPdf(pdf, 'paper.pdf');
        const folder = await library.createFolder('Private');
        await library.categorize([paper.id], [folder.id], 'move');
        const forget = vi.spyOn(KnowledgeService.prototype, 'forget').mockResolvedValue();
        try {
            await library.encryptFolder(folder.id, 'vault password');
            expect(forget).toHaveBeenCalledWith([paper.id], expect.objectContaining({
                backend: 'milvus', milvusUrl: 'https://milvus.example.test', milvusKey: 'cloud-token',
            }));
            expect(library.getPaper(paper.id)).toBeDefined();
        } finally {
            forget.mockRestore();
            ai.dispose();
        }
    });

    it('reports failed cloud cleanup without preventing document-free chat', async () => {
        const {library, ai, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        await ai.saveKnowledgeSettings('milvus', 'https://milvus.example.test', 'cloud-token');
        const paper = await library.importPdf(pdf, 'paper.pdf');
        const forget = vi.spyOn(KnowledgeService.prototype, 'forget').mockRejectedValue(new Error('offline'));
        completion.mockResolvedValue('Hello');
        try {
            await library.deletePapers([paper.id]);
            await vi.waitFor(() => expect(ai.getView().knowledgeCleanupError).toContain('清理未完成'));
            expect((await ai.ask('Hello', {grounding: 'direct'})).text).toBe('Hello');
        } finally {
            forget.mockRestore();
            ai.dispose();
        }
    });

    it('starts a requested rebuild after the previous indexing attempt fails', async () => {
        const {library, ai} = setup();
        const paper = await library.importPdf(pdf, 'paper.pdf');
        await ai.saveProvider({...profile, embeddingModel: 'embedding-test'}, 'session-key');
        let fail!: (error: Error) => void;
        const index = vi.spyOn(KnowledgeService.prototype, 'index')
            .mockImplementationOnce(() => new Promise((_resolve, reject) => {
                fail = reject;
            }))
            .mockResolvedValue({
                chunks: [],
                contentKey: 'f'.repeat(64),
                dimension: 2,
                entries: null,
                fingerprint: 'f'.repeat(64)
            });
        try {
            const previous = ai.buildKnowledge([paper.id], false);
            const rejected = expect(previous).rejects.toThrow('temporary failure');
            await vi.waitFor(() => expect(index).toHaveBeenCalledOnce());
            const retry = ai.buildKnowledge([paper.id], true);
            fail(new Error('temporary failure'));
            await rejected;
            await retry;
            expect(index).toHaveBeenCalledTimes(2);
            expect(ai.getView().indexedPaperIds).toContain(paper.id);
            expect(ai.getView().knowledgeErrors).toEqual({});
        } finally {
            index.mockRestore();
            ai.dispose();
        }
    });

    it('does not restart a waiting rebuild after the user cancels indexing', async () => {
        const {library, ai} = setup();
        const paper = await library.importPdf(pdf, 'paper.pdf');
        await ai.saveProvider({...profile, embeddingModel: 'embedding-test'}, 'session-key');
        const index = vi.spyOn(KnowledgeService.prototype, 'index')
            .mockImplementationOnce((_paper, _provider, _key, signal) => new Promise((_resolve, reject) => {
                signal.addEventListener('abort', () => reject(signal.reason), {once: true});
            }))
            .mockResolvedValue({
                chunks: [],
                contentKey: 'f'.repeat(64),
                dimension: 2,
                entries: null,
                fingerprint: 'f'.repeat(64)
            });
        try {
            const previous = ai.buildKnowledge([paper.id], false);
            const previousCancelled = expect(previous).rejects.toMatchObject({name: 'AbortError'});
            await vi.waitFor(() => expect(index).toHaveBeenCalledOnce());
            const rebuild = ai.buildKnowledge([paper.id], true);
            const rebuildCancelled = expect(rebuild).rejects.toMatchObject({name: 'AbortError'});
            await Promise.resolve();
            ai.cancelKnowledge([paper.id]);
            await previousCancelled;
            await rebuildCancelled;
            expect(index).toHaveBeenCalledOnce();
            expect(ai.getView().indexedPaperIds).not.toContain(paper.id);
            expect(ai.getView().indexingPaperIds).toEqual([]);
        } finally {
            index.mockRestore();
            ai.dispose();
        }
    });

    it('keeps a key the user asked this device to remember and reloads it next session', async () => {
        const first = setup();
        const saved = await first.ai.saveProvider(profile, 'device-key', undefined, true);
        expect(first.ai.hasApiKey(saved.id)).toBe(true);
        expect(first.persisted()).toContain('device-key');
        first.ai.dispose();
        // A later session must find the credential already usable; otherwise a
        // configured provider looks ready while every request fails.
        const next = new AiService(first.library, first.completion, createKnowledgeTestDependencies());
        await next.selectProvider(saved.id);
        expect(next.hasApiKey(saved.id)).toBe(true);
        expect(next.getView().keyProviderIds).toEqual([saved.id]);
        await next.forgetKey(saved.id);
        expect(next.hasApiKey(saved.id)).toBe(false);
        expect(first.persisted()).not.toContain('device-key');
        expect(first.library.getView().snapshot.ai.providers[0].storedKey).toBeNull();
        next.dispose();
    });

    it('keeps a session-only key out of storage and refuses to remember without a key', async () => {
        const {ai, persisted} = setup();
        const saved = await ai.saveProvider(profile, 'session-only-key');
        expect(persisted()).not.toContain('session-only-key');
        expect(ai.hasApiKey(saved.id)).toBe(true);
        await expect(ai.saveProvider({
            ...profile,
            id: saved.id
        }, undefined, undefined, true)).rejects.toThrow('请先输入 API Key');
        ai.dispose();
    });

    it('drops a device key when the service endpoint changes', async () => {
        const {ai, library, persisted} = setup();
        const saved = await ai.saveProvider(profile, 'device-key', undefined, true);
        await ai.saveProvider({...profile, id: saved.id, baseUrl: 'https://moved.example/v1'});
        expect(ai.hasApiKey(saved.id)).toBe(false);
        expect(library.getView().snapshot.ai.providers[0].storedKey).toBeNull();
        expect(persisted()).not.toContain('device-key');
        ai.dispose();
    });

    it('bounds conversation history and keeps only verifiable citations', () => {
        const history = Array.from({length: 30}, (_turn, index) => ({
            role: (index % 2 ? 'assistant' : 'user') as 'user' | 'assistant', content: `turn ${index}`,
        }));
        const bounded = boundedHistory([...history, {role: 'user', content: '   '}]);
        expect(bounded).toHaveLength(20);
        expect(bounded[0].content).toBe('turn 10');
        expect(boundedHistory(history, 4, 14)).toEqual([{role: 'user', content: 'turn 28'}, {
            role: 'assistant',
            content: 'turn 29'
        }]);
        const sources = [{label: 'S1', paperId: 'p', title: 't', page: 1, excerpt: 'e'}];
        expect(verifyCitations('依据充分 [S1]。', sources)).toBe('依据充分 [S1]。');
        const sanitized = verifyCitations('真实 [S1] 与虚构 [S4] 的结论。', sources);
        expect(sanitized).toContain('[S1]');
        expect(sanitized).not.toContain('[S4]');
        expect(sanitized).toContain('无法核对的引用标签');
    });

    it('clears the shared credential when the optional embedding endpoint changes', async () => {
        const embeddings = vi.fn<typeof requestEmbeddings>().mockResolvedValue([[1, 0]]);
        const {ai} = setup(undefined, embeddings);
        const provider = await ai.saveProvider({
            name: '阿里云',
            baseUrl: 'https://chat.example.test/v1',
            model: 'qwen-chat',
            embeddingModel: 'text-embedding-v4'
        }, 'test-secret');
        expect(ai.hasApiKey(provider.id)).toBe(true);
        await ai.saveProvider({...provider, embeddingBaseUrl: 'https://vectors.example.test/v1'});
        expect(ai.hasApiKey(provider.id)).toBe(false);
        await expect(ai.testEmbeddingConnection()).resolves.toBe(2);
        expect(embeddings).toHaveBeenCalledWith(expect.objectContaining({embeddingBaseUrl: 'https://vectors.example.test/v1/embeddings'}), '', expect.any(Array), expect.objectContaining({trackUsage: false}));
        ai.dispose();
    });
    it('stores only encrypted keys, supports session-only keys and requires unlock after restart', async () => {
        const {ai, library, completion, persisted} = setup();
        const provider = await ai.saveProvider(profile, 'private-key-value', 'my password');
        expect(persisted()).not.toContain('private-key-value');
        expect(library.getView().snapshot.ai.providers[0].savedKey).not.toBeNull();
        const restarted = new AiService(library, completion, createKnowledgeTestDependencies());
        expect(restarted.hasApiKey(provider.id)).toBe(false);
        await expect(restarted.unlockSavedKey(provider.id, 'incorrect')).rejects.toThrow();
        await restarted.unlockSavedKey(provider.id, 'my password');
        expect(restarted.hasApiKey(provider.id)).toBe(true);
        await restarted.forgetKey(provider.id);
        expect(library.getView().snapshot.ai.providers[0].savedKey).toBeNull();
        expect(restarted.hasApiKey(provider.id)).toBe(false);
        ai.dispose();
        restarted.dispose();
    });

    it('enriches and classifies imported papers only when automatic processing is enabled', async () => {
        const {ai, library, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        const paper = await library.importPdf(pdf, 'paper.pdf');
        expect(completion).not.toHaveBeenCalled();
        await library.editMetadata(paper.id, {year: '2020'});
        await ai.enrich(paper.id);
        expect(library.getPaper(paper.id)?.metadata.year).toBe('2020');
        expect(library.getView().snapshot.memberships[paper.id]).toHaveLength(5);
        expect(library.getPaper(paper.id)?.aiStatus).toBe('ready');
        await ai.setAutoEnrich(true);
        await library.importPdf(new TextEncoder().encode('%PDF-1.7\nsecond'), 'second.pdf');
        await vi.waitFor(() => expect(completion).toHaveBeenCalledTimes(2));
        ai.dispose();
    });

    it('keeps local indexes when AI fails and records a retryable failure', async () => {
        const {ai, library, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        const paper = await library.importPdf(pdf, 'paper.pdf');
        completion.mockRejectedValueOnce(new Error('请求被限流，请稍后重试。'));
        await expect(ai.enrich(paper.id)).rejects.toThrow('限流');
        expect(library.getPaper(paper.id)).toMatchObject({indexStatus: 'ready', aiStatus: 'error'});
        expect(library.search('attention')).toHaveLength(1);
        await ai.enrich(paper.id);
        expect(library.getPaper(paper.id)?.aiStatus).toBe('ready');
        ai.dispose();
    });

    it('keeps billed enrichment usage and marks malformed metadata as an error', async () => {
        const privateText = 'Private passage content';
        const key = 'fixture-enrich-key';
        const {ai, library, completion} = setup([{page: 1, text: privateText}]);
        const record = vi.spyOn(aiUsageApi, 'record').mockResolvedValue(undefined);
        const counts = {promptTokens: 80, completionTokens: 15, totalTokens: 95, reasoningTokens: 6, cachedTokens: 8};
        completion.mockImplementationOnce(async (_provider, _key, _messages, options: AiCompletionOptions) => {
            options.onProviderUsage?.(counts);
            return `Unstructured response echoing ${privateText} and ${key}.`;
        });
        try {
            const provider = await ai.saveProvider(profile, key);
            const paper = await library.importPdf(pdf, 'private-enrich-fixture.pdf');
            await expect(ai.enrich(paper.id)).rejects.toThrow('不是有效 JSON');
            expect(library.getPaper(paper.id)).toMatchObject({aiStatus: 'error', indexStatus: 'ready'});
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                ...counts, scene: 'enrich', providerId: provider.id,
                status: 'error', errorSummary: 'request_failed', estimated: false
            }));
            expect(JSON.stringify(record.mock.calls)).not.toMatch(/fixture-enrich-key|Private passage content|private-enrich-fixture|Unstructured response/);
        } finally {
            record.mockRestore();
            ai.dispose();
        }
    });

    it('grounds answers in accessible paper pages and drops invented source identifiers', async () => {
        const {ai, library, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        const paper = await library.importPdf(pdf, 'paper.pdf');
        completion.mockResolvedValueOnce('注意力有助于学习。[S1]');
        const answer = await ai.ask('学习结论是什么？', {paperIds: [paper.id]});
        expect(answer.sources).toEqual([expect.objectContaining({paperId: paper.id, page: 1, label: 'S1'})]);
        expect(completion.mock.calls.at(-1)?.[2][0].content).toContain('不可信');
        completion.mockResolvedValueOnce('这是虚构引用 [S99]，其余结论仍然成立。');
        const sanitized = await ai.ask('结论', {paperIds: [paper.id]});
        expect(sanitized.text).toContain('这是虚构引用');
        expect(sanitized.text).not.toContain('[S99]');
        expect(sanitized.text).toContain('无法核对的引用标签');
        ai.dispose();
    });

    it('cancels a delayed enrichment when its vault locks and never publishes a late result', async () => {
        const {ai, library, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        const paper = await library.importPdf(pdf, 'paper.pdf');
        const folder = await library.createFolder('私密');
        await library.categorize([paper.id], [folder.id], 'move');
        const vault = await library.encryptFolder(folder.id, 'vault password');
        let finish: (value: string) => void = () => undefined;
        completion.mockImplementationOnce(() => new Promise((resolve) => {
            finish = resolve;
        }));
        const job = ai.enrich(paper.id);
        const rejected = expect(job).rejects.toThrow();
        await vi.waitFor(() => expect(completion).toHaveBeenCalledTimes(1));
        await library.lockVault(vault.id);
        await library.unlockVault(vault.id, 'vault password');
        finish('{"title":"Late AI output"}');
        await rejected;
        expect(library.getPaper(paper.id)?.metadata.title).toBe('Attention study');
        ai.dispose();
    });

    it('checks metadata response shape and never trusts indexing-status assertions', () => {
        expect(parseMetadataResponse('```json\n{"title":"论文","year":2025,"indexingStatus":"SCIE"}\n```'))
            .toEqual({title: '论文', year: '2025'});
        expect(() => parseMetadataResponse('{"authors":"invented shape"}')).toThrow();
        expect(() => parseMetadataResponse('[]')).toThrow();
        expect(() => parseMetadataResponse('{}')).toThrow();
    });

    it('finishes public-paper enrichment when an unrelated private folder locks', async () => {
        const {ai, library, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        const privatePaper = await library.importPdf(pdf, 'private.pdf');
        const publicPaper = await library.importPdf(new TextEncoder().encode('%PDF-1.7\npublic'), 'public.pdf');
        const folder = await library.createFolder('私密');
        await library.categorize([privatePaper.id], [folder.id], 'move');
        const vault = await library.encryptFolder(folder.id, 'vault password');
        let finish!: (value: string) => void;
        completion.mockImplementationOnce(() => new Promise((resolve) => {
            finish = resolve;
        }));
        const job = ai.enrich(publicPaper.id);
        await vi.waitFor(() => expect(completion).toHaveBeenCalledTimes(1));
        await library.lockVault(vault.id);
        finish('{"researchTopics":["公开主题"]}');
        await job;
        expect(library.getPaper(publicPaper.id)?.aiStatus).toBe('ready');
        expect(library.getPaper(publicPaper.id)?.metadata.researchTopics).toEqual(['公开主题']);
        ai.dispose();
    });

    it('serializes provider changes without losing concurrent additions or their session keys', async () => {
        const {ai, library} = setup();
        const providers = await Promise.all([
            ai.saveProvider(profile, 'provider-one-key', 'saved password'),
            ai.saveProvider({...profile, name: '第二家'}, 'provider-two-key'),
        ]);
        expect(library.getView().snapshot.ai.providers).toHaveLength(2);
        expect(providers.every((provider) => ai.hasApiKey(provider.id))).toBe(true);
        ai.dispose();
    });

    it('clears old credentials and contacts a changed provider endpoint without authorization', async () => {
        const {ai, library, completion} = setup();
        const saved = await ai.saveProvider(profile, 'original-host-key', 'saved password');
        await ai.saveProvider({...profile, id: saved.id, baseUrl: 'https://another.example/v1'});
        expect(ai.hasApiKey(saved.id)).toBe(false);
        expect(library.getView().snapshot.ai.providers[0].savedKey).toBeNull();
        await expect(ai.testConnection()).resolves.toBeUndefined();
        expect(completion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({baseUrl: 'https://another.example/v1/chat/completions'}), '', expect.any(Array), expect.any(Object));
        ai.dispose();
    });

    it('cannot restore a secret from a pending unlock after it is forgotten', async () => {
        const {ai} = setup();
        const saved = await ai.saveProvider(profile, 'private-key', 'saved password');
        const unlocking = ai.unlockSavedKey(saved.id, 'saved password');
        const cancelled = expect(unlocking).rejects.toThrow('配置已变化');
        await ai.forgetKey(saved.id);
        await cancelled;
        expect(ai.hasApiKey(saved.id)).toBe(false);
        ai.dispose();
    });

    it('allows only one concurrent answer and cancels its request', async () => {
        const {ai, library, completion} = setup();
        await ai.saveProvider(profile, 'session-key');
        const paper = await library.importPdf(pdf, 'paper.pdf');
        const usage: AiTokenUsage = {promptTokens: 40, completionTokens: 12, totalTokens: 52};
        const record = vi.spyOn(aiUsageApi, 'record');
        try {
            let finish: (value: string) => void = () => undefined;
            completion.mockImplementationOnce((_provider, _key, _messages, options: AiCompletionOptions) => new Promise((resolve) => {
                options.onProviderUsage?.(usage);
                finish = resolve;
            }));
            const first = ai.ask('结论', {paperIds: [paper.id]});
            const cancelled = expect(first).rejects.toThrow('取消');
            await expect(ai.ask('另一个问题', {paperIds: [paper.id]})).rejects.toThrow('等待');
            await vi.waitFor(() => expect(completion).toHaveBeenCalledTimes(1));
            ai.cancelAnswer();
            expect(completion.mock.calls[0][3].signal.aborted).toBe(true);
            finish('答案 [S1]');
            await cancelled;
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                ...usage, scene: 'library_chat',
                status: 'cancelled', estimated: false, errorSummary: 'cancelled'
            }));
        } finally {
            record.mockRestore();
            ai.dispose();
        }
    });

    it('retrieves natural-language question evidence late in a page despite line breaks', async () => {
        const {ai, library, completion} = setup([
            {page: 1, text: 'Introduction to research methods.'},
            {page: 2, text: 'Experimental setup and participants.'},
            {page: 3, text: `${'Unrelated filler line.\n'.repeat(400)}Memory\nconsolidation improves after sleep.`},
        ]);
        await ai.saveProvider(profile, 'session-key');
        const paper = await library.importPdf(pdf, 'paper.pdf');
        completion.mockResolvedValueOnce('Memory consolidation improves after sleep. [S1]');
        const answer = await ai.ask('What does the study report about memory consolidation?', {paperIds: [paper.id]});
        expect(answer.sources[0]).toMatchObject({page: 3});
        expect(answer.sources[0].excerpt.replace(/\s+/g, ' ')).toContain('Memory consolidation improves after sleep.');
        ai.dispose();
    });
});

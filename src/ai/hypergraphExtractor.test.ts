import {webcrypto} from 'node:crypto';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {type AiProviderProfile, emptyMetadata, type Paper} from '../library/libraryModels';
import {chunkPaper, knowledgeContentKey} from './knowledgeChunks';
import {
    extractHypergraphBatch,
    hypergraphEmbeddingKey,
    hypergraphModelKey,
    mergeHypergraphExtractions,
    parseHypergraphResponse,
    planHypergraphExtraction,
} from './hypergraphExtractor';
import {aiUsageApi} from './aiUsageTracker';
import {requestCompletion} from './openAiClient';

const paperId = 'a'.repeat(64);
const otherPaperId = 'b'.repeat(64);
const provider: AiProviderProfile = {
    id: 'fixture', name: 'Fixture provider', baseUrl: 'https://model.example/v1',
    model: 'chat', embeddingModel: 'embedding', savedKey: null,
};
const entity = (name: string, entityType: string) => ({name, entityType, description: 'From the quoted paper'});
const members = [{entity: 'Method A', role: 'method'}, {entity: 'Dataset A', role: 'benchmark'}, {
    entity: 'F1',
    role: 'metric'
}];
const sources = [{page: 10, chunkIds: [`${paperId}:0`], text: 'Method A scored 0.88 F1 on Dataset A.'}];
const edge = {
    page: 10,
    chunkId: `${paperId}:0`,
    summary: 'Method A scored 0.88 F1 on Dataset A.',
    edgeKind: 'hyper',
    weight: 0.9,
    members
};
const entities = [entity('Method A', 'method'), entity('Dataset A', 'dataset'), entity('F1', 'metric')];

function paper(pages: Paper['pages']): Paper {
    return {
        id: paperId,
        fileName: 'paper.pdf',
        fileSize: 20,
        addedAt: '',
        updatedAt: '',
        metadata: emptyMetadata('Benchmark paper'),
        pages,
        manualFields: [],
        pageCount: pages.length,
        indexStatus: 'ready',
        indexError: null,
        aiStatus: 'idle',
        aiError: null,
        favorite: false,
        pinned: false,
        readingSeconds: 0,
        lastReadAt: null,
        lastPage: 1,
        zoom: 1,
        recentHidden: false,
        annotations: [],
        bookmarks: [],
        tagIds: [],
    };
}

beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
});

describe('hypergraph extraction planning', () => {
    it('samples high-value sections in at most three calls and retains exact source IDs', () => {
        const pages = Array.from({length: 16}, (_, index) => ({
            page: index + 1,
            text: `Background section ${index}: ${'a '.repeat(350)}`
        }));
        pages[0].text = 'Abstract: a technique for academic retrieval.';
        pages[10].text = 'Methods: we pretrain a faster architecture.';
        pages[13].text = 'Evaluation results: compared to a baseline on the Mock Corpus.';
        pages[15].text = 'References\nThis reference-only excerpt is lengthy.';
        const document = paper(pages);
        const chunks = chunkPaper(document);
        const plan = planHypergraphExtraction(document, 'light', provider, chunks);
        const passages = plan.batches.flatMap(({passages}) => passages);
        expect(plan.estimate.requestCount).toBeGreaterThanOrEqual(1);
        expect(plan.estimate.requestCount).toBeLessThanOrEqual(3);
        expect(passages.map(({page}) => page)).toEqual(expect.arrayContaining([1, 11, 14]));
        expect(passages.map(({page}) => page)).not.toContain(16);
        for (const passage of passages) {
            expect(passage.chunkIds).toEqual(chunks.filter((chunk) => chunk.page === passage.page && chunk.parentText === passage.text).map(({id}) => id));
        }
        expect(plan.estimate).toMatchObject({
            estimatedInputTokens: expect.any(Number),
            estimatedOutputTokens: plan.estimate.requestCount * plan.outputTokenLimit,
            maxEmbeddingCalls: plan.estimate.requestCount * 10
        });
        expect(plan.estimate.estimatedTokens).toBe(plan.estimate.estimatedInputTokens + plan.estimate.estimatedOutputTokens);
    });

    it('uses one bounded request per parent in full mode and rejects scopes beyond the budget', () => {
        const document = paper([{page: 1, text: '甲'.repeat(1000) + '\n' + '乙'.repeat(700)}, {
            page: 2,
            text: 'Appendix.'
        }]);
        const plan = planHypergraphExtraction(document, 'full', {...provider, embeddingModel: undefined});
        expect(plan.estimate.requestCount).toBe(3);
        expect(plan.estimate.maxEmbeddingCalls).toBe(0);
        expect(plan.batches.map(({passages}) => passages[0].page)).toEqual([1, 1, 2]);
        expect(plan.batches.every(({passages}) => passages.length === 1)).toBe(true);
        expect(() => planHypergraphExtraction(document, 'full', {...provider, contextWindow: 1200})).toThrow('上下文');
        const long = paper(Array.from({length: 257}, (_, index) => ({page: index + 1, text: 'One passage.'})));
        expect(() => planHypergraphExtraction(long, 'full', provider)).toThrow('最多支持 256');
    });

    it('binds readiness to source, extraction mode and provider settings without hashing credentials', async () => {
        const document = paper([{page: 1, text: 'Original evidence.'}]);
        const key = await hypergraphModelKey(provider, 'light');
        expect(key).toMatch(/^[0-9a-f]{64}$/);
        expect(await hypergraphModelKey({
            ...provider,
            baseUrl: 'https://model.example/v1/chat/completions',
            storedKey: 'replacement'
        }, 'light')).toBe(key);
        expect(await hypergraphModelKey(provider, 'full')).not.toBe(key);
        expect(await hypergraphModelKey({
            ...provider,
            embeddingBaseUrl: 'https://different.example'
        }, 'light')).not.toBe(key);
        expect(await hypergraphEmbeddingKey({
            ...provider,
            model: 'another-chat'
        })).toBe(await hypergraphEmbeddingKey(provider));
        expect(await knowledgeContentKey(chunkPaper({...document, pages: [{page: 1, text: 'Edited evidence.'}]})))
            .not.toBe(await knowledgeContentKey(chunkPaper(document)));
    });
});

describe('validated graph rows', () => {
    it('retains billed usage when the extraction response has invalid JSON', async () => {
        const record = vi.spyOn(aiUsageApi, 'record').mockResolvedValue(undefined);
        const responseText = 'Unstructured content contains the original paper excerpt and fixture-extraction-key.';
        const document = paper([{page: 10, text: sources[0].text}]);
        const batch = planHypergraphExtraction(document, 'light', provider).batches[0];
        const usage = {promptTokens: 55, completionTokens: 19, totalTokens: 74, reasoningTokens: 6, cachedTokens: 4};
        const completion: typeof requestCompletion = (profile, key, messages, options) => requestCompletion(profile, key, messages, {
            ...options, transport: async () => ({
                status: 200, body: JSON.stringify({
                    choices: [{message: {content: responseText}}],
                    usage: {
                        prompt_tokens: 55, completion_tokens: 19, total_tokens: 74,
                        completion_tokens_details: {reasoning_tokens: 6}, prompt_tokens_details: {cached_tokens: 4}
                    },
                })
            }),
        });
        try {
            await expect(extractHypergraphBatch(provider, 'fixture-extraction-key', batch, new AbortController().signal, completion)).rejects.toThrow('知识图谱 JSON');
            expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                ...usage, scene: 'hypergraph', providerId: provider.id, model: provider.model,
                status: 'error', estimated: false, errorSummary: 'request_failed', latencyMs: expect.any(Number)
            }));
            expect(JSON.stringify(record.mock.calls)).not.toMatch(/fixture-extraction-key|Unstructured content|Method A scored/);
        } finally {
            record.mockRestore();
        }
    });

    it('unwraps fenced JSON and drops fabricated citations, invalid types and bad member sets', () => {
        const data = JSON.stringify({
            entities: [...entities, entity('Ignored entity', 'invalid-type'), entity('Ｍｅｔｈｏｄ A', 'method'), null],
            hyperedges: [
                edge, {...edge, page: 1}, {...edge, chunkId: `${otherPaperId}:0`}, {...edge, weight: 1.1},
                {...edge, edgeKind: 'binary'}, {...edge, members: [members[0], members[0], members[1]]},
                {...edge, members: [...members.slice(0, 2), {entity: 'Hallucinated', role: ''}]},
                {...edge, edgeKind: 'binary', members: [{entity: 'Ｍｅｔｈｏｄ a'}, members[1]]},
            ],
        });
        const parsed = parseHypergraphResponse('以下是结构化结果\n```json\n' + data + '\n```\n完成', sources);
        expect(parsed.entities).toEqual(entities);
        expect(parsed.hyperedges).toEqual([edge, {
            ...edge, edgeKind: 'binary', members: [{entity: 'Method A', role: ''}, members[1]],
        }]);
        expect(() => parseHypergraphResponse('非 JSON 说明', sources)).toThrow('知识图谱 JSON');
    });

    it('merges normalized entities and duplicate claims while keeping their exact source page', () => {
        const first = parseHypergraphResponse(JSON.stringify({entities, hyperedges: [edge, edge]}), sources);
        const secondEdge = {
            ...edge,
            chunkId: `${paperId}:1`,
            page: 11,
            members: [{entity: 'METHOD A'}, ...members.slice(1)]
        };
        const second = parseHypergraphResponse(JSON.stringify({
            entities: [entity('METHOD A', 'method'), ...entities.slice(1), entity('Unused', 'concept')],
            hyperedges: [secondEdge],
        }), [{page: 11, chunkIds: [`${paperId}:1`], text: 'Independent follow-up.'}]);
        const result = mergeHypergraphExtractions([first, second]);
        expect(result.entities).toEqual(entities);
        expect(result.hyperedges).toMatchObject([edge, {
            ...secondEdge,
            members: [{entity: 'Method A', role: ''}, ...members.slice(1)]
        }]);
    });

    it('normalizes model type and kind fields to native row names and rejects invalid canonical values', () => {
        const parsed = parseHypergraphResponse(JSON.stringify({
            entities: [
                ...entities.map(({entityType: type, ...row}) => ({...row, type})),
                {name: 'Bad type', type: 'unsupported', entityType: 'concept'},
            ],
            hyperedges: [
                {...edge, kind: 'hyper', edgeKind: 'binary'},
                {...edge, kind: 'unsupported'},
            ],
        }), sources);
        expect(parsed).toEqual({entities, hyperedges: [edge]});
    });
});

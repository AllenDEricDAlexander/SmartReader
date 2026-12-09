import {webcrypto} from 'node:crypto';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {type AiProviderProfile, emptyMetadata, type Paper} from '../library/libraryModels';
import {hypergraphEmbeddingKey, hypergraphModelKey, planHypergraphExtraction} from './hypergraphExtractor';
import {
    createHypergraphStorage,
    type HypergraphPaperBatch,
    hypergraphQueryTerms,
    type HypergraphSearchResult,
    HypergraphService,
    type HypergraphStats,
    type HypergraphStorage,
} from './knowledgeHypergraph';
import type {requestEmbeddings} from './embeddingsClient';
import type {requestCompletion} from './openAiClient';

const paperId = 'a'.repeat(64);
const otherPaperId = 'b'.repeat(64);
const contentKey = 'c'.repeat(64);
const provider: AiProviderProfile = {
    id: 'fixture', name: 'Fixture', baseUrl: 'https://model.example/v1', model: 'chat', savedKey: null,
};
const paper: Paper = {
    id: paperId, fileName: 'paper.pdf', fileSize: 20, addedAt: '', updatedAt: '', metadata: emptyMetadata('Test paper'),
    pages: [{page: 4, text: 'Method A is benchmarked against Corpus and F1.'}], manualFields: [],
    pageCount: 4, indexStatus: 'ready', indexError: null, aiStatus: 'idle', aiError: null,
    favorite: false, pinned: false, readingSeconds: 0, lastReadAt: null, lastPage: 1, zoom: 1, recentHidden: false,
    annotations: [], bookmarks: [], tagIds: [],
};
const entities = [
    {name: 'Method A', entityType: 'method' as const, description: 'The tested model'},
    {name: 'Corpus', entityType: 'dataset' as const, description: 'A benchmark dataset'},
    {name: 'F1', entityType: 'metric' as const, description: 'A harmonic average'},
];
const members = [{entity: 'Method A', role: 'method'}, {entity: 'Corpus', role: 'benchmark'}, {
    entity: 'F1',
    role: 'metric'
}];
const claim = {
    chunkId: `${paperId}:0`, page: 4, edgeKind: 'hyper' as const, weight: 0.8,
    summary: 'The experiment compared Method A on Corpus using F1.', members,
};
const output = JSON.stringify({entities, hyperedges: [claim]});
const graphResult: HypergraphSearchResult = {
    entities: entities.map((entity, index) => ({
        id: String(index + 1), ...entity,
        normalizedName: entity.name.toLowerCase(),
        paperCount: 1,
        score: 0.4
    })),
    hyperedges: [{
        id: '1',
        paperId,
        page: claim.page,
        chunkId: claim.chunkId,
        summary: claim.summary,
        edgeKind: 'hyper',
        weight: 0.8,
        score: 0.7,
        memberEntities: entities.map(({name, entityType}, index) => ({
            id: String(index + 1),
            name,
            entityType,
            role: members[index].role
        })),
    }],
    chunkIds: [claim.chunkId],
};

function setup(selectedProvider = provider) {
    const controller = new AbortController();
    const stored = new Map<string, HypergraphPaperBatch>();
    const completion = vi.fn<typeof requestCompletion>().mockResolvedValue(output);
    const embeddings = vi.fn<typeof requestEmbeddings>().mockImplementation(async (_provider, _key, texts) => texts.map(() => [1, 0]));
    const store = {
        save: vi.fn<HypergraphStorage['save']>(async (batch) => {
            stored.set(batch.paperId, batch);
        }),
        delete: vi.fn<HypergraphStorage['delete']>(async (paperIds) => {
            for (const id of paperIds) stored.delete(id);
        }),
        stats: vi.fn<HypergraphStorage['stats']>(async (scope) => {
            const papers = [...stored.values()].filter(({paperId}) => !scope || scope.includes(paperId));
            const ready = papers.filter(({status}) => status === 'ready');
            return {
                indexedPaperCount: ready.length,
                entityCount: ready.reduce((total, {entities}) => total + entities.length, 0),
                hyperedgeCount: ready.reduce((total, {hyperedges}) => total + hyperedges.length, 0),
                hyperCount: ready.length,
                binaryCount: 0,
                papers: papers.map(({paperId, contentKey, modelKey, status, entities, hyperedges}) =>
                    ({
                        paperId,
                        contentKey,
                        modelKey,
                        status,
                        entityCount: entities.length,
                        hyperedgeCount: hyperedges.length,
                        updatedAt: ''
                    })),
            };
        }),
        search: vi.fn<HypergraphStorage['search']>().mockResolvedValue(graphResult),
        overview: vi.fn<HypergraphStorage['overview']>().mockResolvedValue({entities: [], hyperedges: [], total: 0}),
    };
    const graph = new HypergraphService({completion, embeddings, storage: store});
    const plan = planHypergraphExtraction(paper, 'light', selectedProvider);
    const assertAccess = vi.fn();
    const options = {signal: controller.signal, assertAccess};
    return {
        graph, plan, completion, embeddings, store, stored, options, controller, assertAccess,
        build: (force = false) => graph.buildPaper({
            plan,
            contentKey,
            provider: selectedProvider,
            key: 'fixture-secret', ...options,
            force
        }),
        search: (scope = [paperId]) => graph.search('Which method improves F1？实验结果', scope, selectedProvider, 'fixture-secret', options),
    };
}

beforeEach(() => {
    vi.stubGlobal('crypto', webcrypto);
});

describe('hypergraph extraction jobs', () => {
    it('persists valid anchored graph rows with the same model and content fingerprints', async () => {
        const configured = {...provider, embeddingModel: 'embedding'};
        const app = setup(configured);
        expect(await app.build()).toBe('ready');
        const [selected, key, messages, options] = app.completion.mock.calls[0];
        expect(selected.maxTokens).toBe(app.plan.outputTokenLimit);
        expect(key).toBe('fixture-secret');
        expect(options?.signal).toBe(app.controller.signal);
        expect(JSON.parse(messages[1].content).passages).toEqual([{
            page: 4,
            chunkIds: [claim.chunkId],
            text: paper.pages[0].text
        }]);
        expect(app.embeddings).toHaveBeenCalledExactlyOnceWith(configured, 'fixture-secret',
            entities.map(({
                              name,
                              entityType,
                              description
                          }) => [name, entityType, description].join('\n')).concat(claim.summary),
            {signal: app.controller.signal});
        expect(app.store.save).toHaveBeenCalledExactlyOnceWith({
            paperId,
            contentKey,
            modelKey: await hypergraphModelKey(configured, 'light'),
            embeddingKey: await hypergraphEmbeddingKey(configured),
            status: 'ready',
            entities: entities.map((entity) => ({...entity, embedding: [1, 0]})),
            hyperedges: [{...claim, embedding: [1, 0]}],
        });
    });

    it('skips completed matching papers and retries a paper whose extraction had no valid claims', async () => {
        const app = setup();
        app.completion.mockResolvedValueOnce(JSON.stringify({entities, hyperedges: [{...claim, page: 5}]}));
        await expect(app.build()).rejects.toThrow('有效论断');
        expect(app.stored.get(paperId)).toMatchObject({status: 'error', entities: [], hyperedges: []});
        await expect(app.build()).resolves.toBe('ready');
        await expect(app.build()).resolves.toBe('skipped');
        expect(app.completion).toHaveBeenCalledTimes(2);
        expect(app.embeddings).not.toHaveBeenCalled();
        expect(app.stored.get(paperId)).not.toHaveProperty('embeddingKey');
        await expect(app.build(true)).resolves.toBe('ready');
        expect(app.completion).toHaveBeenCalledTimes(3);
    });

    it.each(['extraction', 'embedding'] as const)('retains the previous ready graph when forced %s fails on the same content', async (stage) => {
        const originalProvider = {...provider, embeddingModel: 'embedding'};
        const app = setup(originalProvider);
        await expect(app.build()).resolves.toBe('ready');
        const original = app.stored.get(paperId);
        const updatedProvider = {...originalProvider, model: 'replacement-chat'};
        const failure = new Error(`temporary ${stage} failure`);
        if (stage === 'extraction') app.completion.mockRejectedValueOnce(failure);
        else app.embeddings.mockRejectedValueOnce(failure);

        await expect(app.graph.buildPaper({
            ...app.options, plan: planHypergraphExtraction(paper, 'light', updatedProvider),
            contentKey, provider: updatedProvider, key: 'fixture-secret', force: true,
        })).rejects.toBe(failure);
        expect(app.store.stats).toHaveBeenCalledTimes(2);
        expect(app.store.save).toHaveBeenCalledOnce();
        expect(app.stored.get(paperId)).toBe(original);
        expect(original).toMatchObject({
            status: 'ready',
            modelKey: await hypergraphModelKey(originalProvider, 'light')
        });
    });

    it('ignores a late model answer after cancellation and does not mark that paper failed', async () => {
        const app = setup();
        let finish!: (text: string) => void;
        app.completion.mockImplementationOnce(() => new Promise((resolve) => {
            finish = resolve;
        }));
        const building = app.build();
        const rejection = expect(building).rejects.toMatchObject({name: 'AbortError'});
        await vi.waitFor(() => expect(app.completion).toHaveBeenCalledOnce());
        app.controller.abort();
        finish(output);
        await rejection;
        expect(app.store.save).not.toHaveBeenCalled();
    });

    it('checks the live paper boundary between embeddings and save', async () => {
        const app = setup({...provider, embeddingModel: 'embedding'});
        app.embeddings.mockImplementationOnce(async (_provider, _key, texts) => {
            app.assertAccess.mockImplementation(() => {
                throw new Error('paper no longer public');
            });
            return texts.map(() => [1, 0]);
        });
        await expect(app.build()).rejects.toThrow('paper no longer public');
        expect(app.store.save).not.toHaveBeenCalled();
    });
});

describe('hypergraph retrieval and the native adapter', () => {
    it('searches graph terms without a configured embedding model', async () => {
        const app = setup();
        expect(await app.search()).toEqual(graphResult);
        expect(app.embeddings).not.toHaveBeenCalled();
        expect(app.store.search).toHaveBeenCalledExactlyOnceWith({
            paperIds: [paperId], maxHops: 2, entityLimit: 12, hyperedgeLimit: 10,
            queryTerms: expect.arrayContaining(['method', 'f1', '实验结果']),
        });
        expect(hypergraphQueryTerms(' '.repeat(20) + '𠮷'.repeat(4000)).length).toBeLessThanOrEqual(32);
        expect(hypergraphQueryTerms('BERT-v2模型用F1评估')).toEqual(expect.arrayContaining(['bert-v2', '模型用', 'f1', '评估']));
    });

    it('avoids paid query embeddings for missing graphs and falls back to terms on model failure', async () => {
        const app = setup({...provider, embeddingModel: 'embedding'});
        expect(await app.search()).toEqual({entities: [], hyperedges: [], chunkIds: []});
        expect(app.embeddings).not.toHaveBeenCalled();
        expect(app.store.search).not.toHaveBeenCalled();
        await app.build();
        app.embeddings.mockClear().mockRejectedValueOnce(new Error('provider busy'));
        expect(await app.search()).toEqual(graphResult);
        expect(app.store.search.mock.lastCall?.[0]).not.toHaveProperty('queryVector');
        expect(app.store.search.mock.lastCall?.[0]).not.toHaveProperty('embeddingKey');
        await app.search();
        expect(app.store.search.mock.lastCall?.[0]).toMatchObject({
            queryVector: [1, 0],
            embeddingKey: expect.stringMatching(/^[0-9a-f]{64}$/)
        });
    });

    it('builds and searches a scoped graph with a keyless chat and embedding provider', async () => {
        const configured = {...provider, baseUrl: 'http://localhost:11434/v1', embeddingModel: 'local-embedding'};
        const app = setup(configured);
        const question = 'Which method improves F1?';
        const search = (paperIds: string[]) => app.graph.search(question, paperIds, configured, '', app.options);

        await expect(search([paperId])).resolves.toEqual({entities: [], hyperedges: [], chunkIds: []});
        expect(app.embeddings).not.toHaveBeenCalled();
        expect(app.store.search).not.toHaveBeenCalled();

        await expect(app.graph.buildPaper({
            ...app.options,
            plan: app.plan,
            contentKey,
            provider: configured,
            key: ''
        })).resolves.toBe('ready');
        expect(app.completion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({model: configured.model}), '', expect.any(Array),
            expect.objectContaining({signal: app.controller.signal}));
        expect(app.embeddings).toHaveBeenCalledExactlyOnceWith(configured, '', expect.arrayContaining([claim.summary]), {signal: app.controller.signal});
        const embeddingKey = await hypergraphEmbeddingKey(configured);
        expect(app.stored.get(paperId)).toMatchObject({
            status: 'ready',
            embeddingKey,
            hyperedges: [{chunkId: claim.chunkId, embedding: [1, 0]}]
        });

        await expect(search([otherPaperId])).resolves.toEqual({entities: [], hyperedges: [], chunkIds: []});
        expect(app.embeddings).toHaveBeenCalledOnce();
        await expect(search([paperId])).resolves.toEqual(graphResult);
        expect(app.embeddings).toHaveBeenLastCalledWith(configured, '', [question], {signal: app.controller.signal});
        expect(app.store.search).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            paperIds: [paperId], queryVector: [1, 0], embeddingKey, queryTerms: expect.arrayContaining(['f1']),
        }));
    });

    it('does not retry via lexical search when query-vector cancellation invalidates access', async () => {
        const app = setup({...provider, embeddingModel: 'embedding'});
        await app.build();
        app.embeddings.mockImplementationOnce(async () => {
            app.controller.abort();
            throw new Error('cancelled transport');
        });
        await expect(app.search()).rejects.toMatchObject({name: 'AbortError'});
        expect(app.store.search).not.toHaveBeenCalled();
    });

    it('passes explicit scope and pagination to native code and rejects an out-of-scope claim', async () => {
        const invoke = vi.fn().mockResolvedValueOnce(graphResult)
            .mockResolvedValueOnce({entities: graphResult.entities, hyperedges: graphResult.hyperedges, total: 1})
            .mockResolvedValueOnce({
                ...graphResult,
                hyperedges: [{...graphResult.hyperedges[0], paperId: otherPaperId, chunkId: `${otherPaperId}:0`}]
            });
        const storage = createHypergraphStorage(invoke);
        const scope = {
            paperIds: [paperId],
            queryTerms: ['method'],
            maxHops: 1 as const,
            entityLimit: 8,
            hyperedgeLimit: 8
        };
        const page = {paperIds: [paperId], entityId: '1', offset: 0, limit: 20};
        expect(await storage.search(scope)).toEqual(graphResult);
        expect(await storage.overview(page)).toMatchObject({total: 1, hyperedges: graphResult.hyperedges});
        expect(invoke.mock.calls.slice(0, 2)).toEqual([['search_hypergraph_scope', {scope}], ['list_hypergraph_overview', {scope: page}]]);
        await expect(storage.search(scope)).rejects.toThrow('范围以外');
    });

    it('does not read or delete the whole graph for an explicitly empty scope', async () => {
        const stats: HypergraphStats = {
            indexedPaperCount: 0,
            entityCount: 0,
            hyperedgeCount: 0,
            hyperCount: 0,
            binaryCount: 0,
            papers: []
        };
        const invoke = vi.fn().mockResolvedValue(stats);
        const storage = createHypergraphStorage(invoke);
        expect(await storage.stats([])).toEqual(stats);
        expect(await storage.overview({paperIds: [], offset: 0, limit: 20})).toEqual({
            entities: [],
            hyperedges: [],
            total: 0
        });
        await storage.delete([]);
        expect(invoke).not.toHaveBeenCalled();
        expect(await storage.stats()).toEqual(stats);
        expect(invoke).toHaveBeenCalledExactlyOnceWith('get_hypergraph_stats', {});
    });
});

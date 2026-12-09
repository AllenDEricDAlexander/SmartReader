import {webcrypto} from 'node:crypto';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {LibraryService} from '../library/libraryService';
import {type AiProviderProfile, emptyMetadata, type LibrarySnapshot} from '../library/libraryModels';
import {createKnowledgeTestDependencies} from '../test/knowledgeTestSupport';
import {AiService} from './aiService';
import {chunkPaper, knowledgeContentKey} from './knowledgeChunks';
import {fuseHypergraphContext} from './hypergraphContext';
import {hypergraphModelKey} from './hypergraphExtractor';
import type {HypergraphPaperStatus, HypergraphSearchResult, HypergraphStorage} from './knowledgeHypergraph';
import type {requestCompletion, streamCompletion} from './openAiClient';

beforeEach(() => vi.stubGlobal('crypto', webcrypto));

async function setup(streaming?: typeof streamCompletion) {
    let data: LibrarySnapshot | null = null;
    let revision = 0;
    const files = new Map<string, Uint8Array>();
    const persistence = {
        load: async () => ({revision, data: structuredClone(data)}),
        commit: async (_version: number, next: LibrarySnapshot, blobs: { id: string; bytes: Uint8Array | null }[]) => {
            data = structuredClone(next);
            for (const blob of blobs) blob.bytes ? files.set(blob.id, blob.bytes.slice()) : files.delete(blob.id);
            return ++revision;
        },
        readFile: async (id: string) => files.get(id)!.slice(),
    };
    let imported = 0;
    const library = new LibraryService(persistence, async () => {
        imported += 1;
        return {
            metadata: emptyMetadata(`Attention study ${imported}`), pageCount: 4,
            pages: [{
                page: imported === 1 ? 1 : 4,
                text: `Attention method improves Memory dataset accuracy. Study ${imported}.`
            }]
        };
    });
    const first = await library.importPdf(new TextEncoder().encode('%PDF-1.7\nfirst-graph'), 'first.pdf');
    const second = await library.importPdf(new TextEncoder().encode('%PDF-1.7\nsecond-graph'), 'second.pdf');
    const statuses = new Map<string, HypergraphPaperStatus>();
    const graph: HypergraphSearchResult = {
        entities: [
            {
                id: '1',
                name: 'Attention',
                normalizedName: 'attention',
                entityType: 'method',
                description: 'An attention method',
                paperCount: 2,
                score: 1
            },
            {
                id: '2',
                name: 'Memory',
                normalizedName: 'memory',
                entityType: 'dataset',
                description: 'A memory dataset',
                paperCount: 2,
                score: 0.8
            },
            {
                id: '3',
                name: 'Accuracy',
                normalizedName: 'accuracy',
                entityType: 'metric',
                description: 'Evaluation accuracy',
                paperCount: 1,
                score: 0.7
            },
        ],
        hyperedges: [{
            id: '1',
            paperId: second.id,
            page: 4,
            chunkId: `${second.id}:0`,
            summary: 'Attention improves accuracy on Memory.',
            edgeKind: 'hyper',
            weight: 0.8,
            score: 1,
            memberEntities: [
                {id: '1', name: 'Attention', entityType: 'method', role: 'method'},
                {id: '2', name: 'Memory', entityType: 'dataset', role: 'dataset'},
                {id: '3', name: 'Accuracy', entityType: 'metric', role: 'outcome'},
            ]
        }], chunkIds: [`${second.id}:0`],
    };
    const storage: HypergraphStorage = {
        save: vi.fn(async (batch) => {
            statuses.set(batch.paperId, {
                ...batch, entityCount: batch.entities.length,
                hyperedgeCount: batch.hyperedges.length, updatedAt: new Date().toISOString()
            });
        }),
        delete: vi.fn(async (ids) => {
            for (const id of ids) statuses.delete(id);
        }),
        stats: vi.fn(async (ids) => {
            const papers = [...statuses.values()].filter((row) => !ids || ids.includes(row.paperId));
            const ready = papers.filter((row) => row.status === 'ready');
            return {
                papers, indexedPaperCount: ready.length, entityCount: ready.length ? 3 : 0,
                hyperedgeCount: ready.length, hyperCount: ready.length, binaryCount: 0
            };
        }),
        search: vi.fn(async () => structuredClone(graph)),
        overview: vi.fn(async () => ({
            entities: graph.entities,
            hyperedges: graph.hyperedges,
            total: graph.entities.length
        })),
    };
    const completion = vi.fn<typeof requestCompletion>(async () => 'Attention supports memory [S1].');
    const ai = new AiService(library, completion, {
        ...createKnowledgeTestDependencies(),
        hypergraph: {storage}
    }, streaming);
    const provider = await ai.saveProvider({
        name: 'Graph fixture',
        baseUrl: 'https://example.test/v1',
        model: 'graph-model'
    }, 'test-key');
    const markReady = async () => {
        for (const paper of [first, second]) statuses.set(paper.id, {
            paperId: paper.id,
            contentKey: await knowledgeContentKey(chunkPaper(library.getPaper(paper.id)!)),
            modelKey: await hypergraphModelKey(provider, 'light'),
            status: 'ready',
            entityCount: 3,
            hyperedgeCount: 1,
            updatedAt: new Date().toISOString()
        });
    };
    return {ai, library, first, second, storage, completion, graph, statuses, provider, markReady, persistence};
}

describe('HyperGraph and Hybrid conversation integration', () => {
    it('merges parent evidence, provides resolvable graph citations and keeps exact PDF pages', async () => {
        const app = await setup();
        await app.markReady();
        const answer = await app.ai.ask('Attention Memory', {
            ragMode: 'hypergraph',
            paperIds: [app.first.id, app.second.id]
        });
        expect(answer.retrieval).toBe('local-hypergraph');
        expect(answer.sources).toHaveLength(2);
        const edge = answer.graphContext!.hyperedges[0];
        expect(answer.sources.find((source) => source.label === edge.sourceLabel)).toMatchObject({
            paperId: app.second.id,
            page: 4,
            chunkId: `${app.second.id}:0`
        });
        const payload = JSON.parse(app.completion.mock.calls.at(-1)![2].at(-1)!.content);
        expect(payload.graphContext).toEqual(answer.graphContext);
        expect(payload.sources).toEqual(answer.sources);
        expect(app.storage.search).toHaveBeenCalledWith(expect.objectContaining({
            paperIds: [app.first.id, app.second.id],
            maxHops: 2
        }));
        app.ai.dispose();
    });

    it.each(['unbuilt', 'unavailable'] as const)('smoothly falls back when graph is %s', async (state) => {
        const app = await setup();
        if (state === 'unavailable') vi.mocked(app.storage.stats).mockRejectedValue(new Error('native failure'));
        const answer = await app.ai.ask('Attention', {ragMode: 'hypergraph', paperIds: [app.first.id]});
        expect(answer.retrieval).toBe('bm25');
        expect(answer.graphContext).toBeUndefined();
        expect(answer.retrievalNotice).toContain('标准 Hybrid');
        expect(answer.sources[0].paperId).toBe(app.first.id);
        expect(app.storage.search).not.toHaveBeenCalled();
        app.ai.dispose();
    });

    it('ignores stale graph fingerprints before Hybrid refresh and excludes stale overview/counts', async () => {
        const app = await setup();
        await app.markReady();
        await app.library.editMetadata(app.first.id, {title: 'Changed current title'});
        const answer = await app.ai.ask('Attention', {ragMode: 'hypergraph', paperIds: [app.first.id]});
        expect(answer.retrieval).toBe('bm25');
        expect(app.storage.search).not.toHaveBeenCalled();
        const stats = await app.ai.getHypergraphStats([app.first.id]);
        expect(stats.indexedPaperCount).toBe(0);
        expect(stats.papers[0].status).toBe('error');
        await app.ai.listHypergraphOverview({paperIds: [app.first.id], offset: 0, limit: 10});
        expect(app.storage.overview).toHaveBeenCalledWith(expect.objectContaining({paperIds: []}));
        app.ai.dispose();
    });

    it('routes only public papers into graph search while a Milvus all-scope includes unlocked private Hybrid evidence', async () => {
        const app = await setup();
        await app.markReady();
        const folder = await app.library.createFolder('Private');
        await app.library.categorize([app.first.id], [folder.id], 'move');
        await app.library.encryptFolder(folder.id, 'vault-password');
        await app.ai.saveKnowledgeSettings('milvus', 'https://milvus.example.test');
        const answer = await app.ai.ask('Attention', {ragMode: 'hypergraph', grounding: 'library'});
        expect(answer.retrieval).toBe('local-hypergraph');
        expect(app.storage.search).toHaveBeenCalledWith(expect.objectContaining({paperIds: [app.second.id]}));
        expect(answer.sources.map((source) => source.paperId)).toContain(app.first.id);
        expect(answer.graphContext?.hyperedges.every((edge) => edge.paperId === app.second.id)).toBe(true);
        app.ai.dispose();
    });

    it('estimates without model calls, skips completed papers and keeps graph metadata/mode across restarts', async () => {
        const app = await setup();
        await app.markReady();
        const estimate = await app.ai.estimateHypergraph([app.first.id, app.second.id]);
        expect(estimate).toMatchObject({paperCount: 0, skippedPaperCount: 2, extractionCalls: 0, embeddingCalls: 0});
        expect(app.completion).not.toHaveBeenCalled();
        await app.ai.buildHypergraph([app.first.id], 'light', false);
        expect(app.completion).not.toHaveBeenCalled();
        const answer = await app.ai.ask('Attention', {ragMode: 'hypergraph'});
        app.ai.saveAssistantSession({
            epoch: app.ai.getView().answerEpoch,
            draft: 'Follow up',
            scope: 'all',
            selectedPaperIds: [],
            fileQuery: '',
            mode: 'library',
            ragMode: 'hypergraph',
            messages: [{
                id: 1,
                role: 'assistant',
                contextKey: JSON.stringify([app.first.id, app.second.id]),
                content: answer.text,
                sources: answer.sources,
                retrieval: answer.retrieval,
                graphContext: answer.graphContext
            }]
        });
        await app.ai.flushAssistantSession();
        app.ai.dispose();
        const restored = new AiService(new LibraryService(app.persistence));
        await restored.loadAssistantSession();
        expect(restored.getAssistantSession()).toMatchObject({
            ragMode: 'hypergraph',
            draft: 'Follow up',
            messages: [expect.objectContaining({graphContext: answer.graphContext, retrieval: 'local-hypergraph'})]
        });
        restored.dispose();
    });

    it('cancels graph builds before deletion so a late native commit cannot recreate deleted indexes', async () => {
        const app = await setup();
        let release!: (text: string) => void;
        const late = new Promise<string>((resolve) => {
            release = resolve;
        });
        const extraction = vi.fn(async (_profile: AiProviderProfile, _key: string, _messages: unknown, {signal}: {
            signal?: AbortSignal
        } = {}) => {
            signal?.addEventListener('abort', () => release('{}'), {once: true});
            return late;
        });
        const ai = new AiService(app.library, extraction, {
            ...createKnowledgeTestDependencies(),
            hypergraph: {storage: app.storage}
        });
        // A second service needs the explicitly session-only credential as well.
        await ai.saveProvider({...app.provider}, 'test-key');
        const building = ai.buildHypergraph([app.first.id]);
        await vi.waitFor(() => expect(extraction).toHaveBeenCalledOnce());
        const deleting = ai.deleteHypergraph([app.first.id]);
        await expect(building).rejects.toThrow('取消');
        await deleting;
        expect(app.storage.save).not.toHaveBeenCalled();
        expect(app.storage.delete).toHaveBeenCalledWith([app.first.id]);
        ai.dispose();
        app.ai.dispose();
    });

    it('rejects a changed cost estimate before any extraction request', async () => {
        const app = await setup();
        const estimate = await app.ai.estimateHypergraph([app.first.id]);
        expect(estimate.extractionCalls).toBeGreaterThan(0);
        await app.library.editMetadata(app.first.id, {title: 'Changed after preview'});
        await expect(app.ai.buildHypergraph([app.first.id], 'light', false, estimate.planKey)).rejects.toThrow('重新预估');
        expect(app.completion).not.toHaveBeenCalled();
        expect(app.storage.save).not.toHaveBeenCalled();
        expect(app.ai.getView().hypergraphBuilding).toBe(false);
        app.ai.dispose();
    });

    it('keeps a service-wide deletion gate across panel remounts', async () => {
        const app = await setup();
        let release!: () => void;
        vi.mocked(app.storage.delete).mockImplementationOnce(() => new Promise<void>((resolve) => {
            release = resolve;
        }));
        const deleting = app.ai.deleteHypergraph([app.first.id]);
        await vi.waitFor(() => expect(app.storage.delete).toHaveBeenCalledOnce());
        expect(app.ai.getView().hypergraphDeleting).toBe(true);
        await expect(app.ai.buildHypergraph([app.first.id])).rejects.toThrow('正在删除');
        release();
        await deleting;
        expect(app.ai.getView().hypergraphDeleting).toBe(false);
        expect(app.completion).not.toHaveBeenCalled();
        app.ai.dispose();
    });

    it('guards each streamed delivery and discards graph answers after their source changes', async () => {
        let changeSource!: () => Promise<void>;
        const streaming = vi.fn<typeof streamCompletion>(async (_profile, _key, _messages, options = {}) => {
            options.onDelta?.('old partial');
            await changeSource();
            options.onReasoning?.('must not arrive');
            return 'must be discarded';
        });
        const app = await setup(streaming);
        await app.markReady();
        changeSource = () => app.library.editMetadata(app.first.id, {title: 'Edited during generation'});
        const onDelta = vi.fn();
        const onReasoning = vi.fn();
        await expect(app.ai.ask('Attention', {
            paperIds: [app.first.id, app.second.id],
            ragMode: 'hypergraph',
            onDelta,
            onReasoning
        }))
            .rejects.toMatchObject({code: 'KNOWLEDGE_SOURCE_CHANGED'});
        expect(onDelta).toHaveBeenCalledExactlyOnceWith('old partial');
        expect(onReasoning).not.toHaveBeenCalled();
        expect(streaming.mock.calls[0][3]?.signal?.aborted).toBe(true);
        app.ai.dispose();
    });
});

describe('graph citation projection', () => {
    it('deduplicates parents and discards claims with foreign or incorrect page provenance', async () => {
        const app = await setup();
        const chunks = chunkPaper(app.second);
        const bad = structuredClone(app.graph.hyperedges[0]);
        bad.id = '99';
        bad.page = 3;
        const projected = fuseHypergraphContext([app.second], [chunks[0]], {
            ...app.graph,
            hyperedges: [app.graph.hyperedges[0], bad]
        });
        expect(projected.sources).toHaveLength(1);
        expect(projected.graphContext?.hyperedges).toHaveLength(1);
        expect(projected.graphContext?.hyperedges[0].sourceLabel).toBe('S1');
        app.ai.dispose();
    });
});

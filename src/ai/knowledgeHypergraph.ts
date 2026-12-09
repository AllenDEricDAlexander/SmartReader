import {invoke as tauriInvoke} from '@tauri-apps/api/core';
import type {AiProviderProfile} from '../library/libraryModels';
import {normalizeSearchText} from '../library/librarySearch';
import type {Invoke} from '../persistence/persistenceApi';
import {requestEmbeddings, validEmbedding} from './embeddingsClient';
import {
    extractHypergraphBatch,
    HYPERGRAPH_EMBEDDING_BATCH_SIZE,
    type HypergraphEdgeKind,
    hypergraphEmbeddingKey,
    type HypergraphEntityType,
    hypergraphEntityTypes,
    type HypergraphExtraction,
    type HypergraphExtractionPlan,
    hypergraphModelKey,
    mergeHypergraphExtractions,
} from './hypergraphExtractor';
import {requestCompletion} from './openAiClient';

export type HypergraphPaperBatch = HypergraphExtraction & {
    paperId: string;
    contentKey: string;
    modelKey: string;
    embeddingKey?: string;
    status: 'ready' | 'error';
};

export type HypergraphPaperStatus = Pick<HypergraphPaperBatch, 'paperId' | 'contentKey' | 'modelKey' | 'status'> & {
    entityCount: number;
    hyperedgeCount: number;
    updatedAt: string;
};

export type HypergraphStats = {
    indexedPaperCount: number;
    entityCount: number;
    hyperedgeCount: number;
    hyperCount: number;
    binaryCount: number;
    papers: HypergraphPaperStatus[];
};

export type HypergraphEntityHit = {
    id: string; name: string; normalizedName: string; entityType: HypergraphEntityType;
    description: string; paperCount: number; score: number;
};
export type HypergraphEdgeHit = {
    id: string; paperId: string; page: number; chunkId: string; summary: string;
    edgeKind: HypergraphEdgeKind; weight: number; score: number;
    memberEntities: Array<Pick<HypergraphEntityHit, 'id' | 'name' | 'entityType'> & { role: string }>;
};
export type HypergraphSearchResult = {
    entities: HypergraphEntityHit[];
    hyperedges: HypergraphEdgeHit[];
    chunkIds: string[]
};
export type HypergraphScope = {
    queryTerms: string[];
    queryVector?: number[];
    embeddingKey?: string;
    paperIds: string[];
    maxHops: 1 | 2;
    entityLimit: number;
    hyperedgeLimit: number;
};
export type HypergraphOverviewScope = {
    paperIds: string[];
    entityType?: HypergraphEntityType;
    query?: string;
    entityId?: string;
    offset: number;
    limit: number;
};
export type HypergraphOverviewPage = Pick<HypergraphSearchResult, 'entities' | 'hyperedges'> & { total: number };

export type HypergraphStorage = {
    save(batch: HypergraphPaperBatch): Promise<void>;
    delete(paperIds: string[]): Promise<void>;
    stats(paperIds?: string[]): Promise<HypergraphStats>;
    search(scope: HypergraphScope): Promise<HypergraphSearchResult>;
    overview(scope: HypergraphOverviewScope): Promise<HypergraphOverviewPage>;
};

const emptyStats = (): HypergraphStats => ({
    indexedPaperCount: 0, entityCount: 0, hyperedgeCount: 0, hyperCount: 0, binaryCount: 0, papers: [],
});
const emptySearch = (): HypergraphSearchResult => ({entities: [], hyperedges: [], chunkIds: []});
const hexIdentity = /^[0-9a-f]{64}$/u;
const rowIdentity = /^[1-9]\d*$/u;
const chunkIdentity = /^([0-9a-f]{64}):(?:0|[1-9]\d*)$/u;
const types = new Set<string>(hypergraphEntityTypes);
const nonNegativeInteger = (value: unknown) => Number.isSafeInteger(value) && (value as number) >= 0;

function validEntity(row: HypergraphEntityHit) {
    return row && typeof row.id === 'string' && rowIdentity.test(row.id)
        && typeof row.name === 'string' && typeof row.normalizedName === 'string' && types.has(row.entityType)
        && typeof row.description === 'string' && nonNegativeInteger(row.paperCount) && Number.isFinite(row.score);
}

function validEdge(row: HypergraphEdgeHit, allowed: Set<string>) {
    return row && typeof row.id === 'string' && rowIdentity.test(row.id) && allowed.has(row.paperId)
        && typeof row.chunkId === 'string' && chunkIdentity.exec(row.chunkId)?.[1] === row.paperId
        && Number.isSafeInteger(row.page) && row.page > 0 && typeof row.summary === 'string'
        && (row.edgeKind === 'hyper' || row.edgeKind === 'binary') && Number.isFinite(row.weight) && Number.isFinite(row.score)
        && Array.isArray(row.memberEntities)
        && (row.edgeKind === 'binary' ? row.memberEntities.length === 2 : row.memberEntities.length >= 3)
        && row.memberEntities.every((member) => member && typeof member.id === 'string' && rowIdentity.test(member.id)
            && typeof member.name === 'string' && types.has(member.entityType) && typeof member.role === 'string');
}

export function createHypergraphStorage(invoke: Invoke = tauriInvoke): HypergraphStorage {
    return {
        async save(batch) {
            try {
                await invoke('save_paper_hypergraph', {batch});
            } catch {
                throw new Error('知识超图保存失败。请检查本地索引与文献访问状态后重试。');
            }
        },
        async delete(paperIds) {
            if (paperIds.length) await invoke('delete_paper_hypergraph', {paperIds});
        },
        async stats(paperIds) {
            if (paperIds?.length === 0) return emptyStats();
            const result = await invoke<HypergraphStats>('get_hypergraph_stats', paperIds ? {paperIds} : {});
            const allowed = paperIds ? new Set(paperIds) : null;
            if (!result || ![result.indexedPaperCount, result.entityCount, result.hyperedgeCount, result.hyperCount, result.binaryCount].every(nonNegativeInteger)
                || !Array.isArray(result.papers) || result.papers.some((paper) => !paper || !hexIdentity.test(paper.paperId)
                    || (allowed && !allowed.has(paper.paperId)) || !hexIdentity.test(paper.contentKey) || !hexIdentity.test(paper.modelKey)
                    || (paper.status !== 'ready' && paper.status !== 'error') || typeof paper.updatedAt !== 'string'
                    || !nonNegativeInteger(paper.entityCount) || !nonNegativeInteger(paper.hyperedgeCount))) {
                throw new Error('本地知识超图状态格式无效。');
            }
            return result;
        },
        async search(scope) {
            if (!scope.paperIds.length) return emptySearch();
            const result = await invoke<HypergraphSearchResult>('search_hypergraph_scope', {scope});
            const allowed = new Set(scope.paperIds);
            if (!result || !Array.isArray(result.entities) || result.entities.some((row) => !validEntity(row))
                || !Array.isArray(result.hyperedges) || result.hyperedges.some((edge) => !validEdge(edge, allowed))
                || !Array.isArray(result.chunkIds) || result.chunkIds.some((id) => typeof id !== 'string'
                    || !allowed.has(chunkIdentity.exec(id)?.[1] ?? ''))) {
                throw new Error('知识超图检索返回了范围以外或格式无效的来源。');
            }
            return result;
        },
        async overview(scope) {
            if (!scope.paperIds.length) return {entities: [], hyperedges: [], total: 0};
            const result = await invoke<HypergraphOverviewPage>('list_hypergraph_overview', {scope});
            const allowed = new Set(scope.paperIds);
            if (!result || !nonNegativeInteger(result.total) || !Array.isArray(result.entities) || result.entities.some((row) => !validEntity(row))
                || !Array.isArray(result.hyperedges) || result.hyperedges.some((edge) => !validEdge(edge, allowed))) {
                throw new Error('知识超图概览返回了范围以外或格式无效的论断。');
            }
            return result;
        },
    };
}

export type HypergraphDependencies = {
    completion?: typeof requestCompletion;
    embeddings?: typeof requestEmbeddings;
    storage?: HypergraphStorage;
};

type AccessGuard = { signal: AbortSignal; assertAccess(): void };
type BuildPaperOptions = AccessGuard & {
    plan: HypergraphExtractionPlan;
    contentKey: string;
    provider: AiProviderProfile;
    key: string;
    force?: boolean;
    onPhase?(phase: 'extracting' | 'embedding' | 'saving'): void;
};
type SearchOptions = AccessGuard & Pick<Partial<HypergraphScope>, 'maxHops' | 'entityLimit' | 'hyperedgeLimit'>;

function guard({signal, assertAccess}: AccessGuard) {
    signal.throwIfAborted();
    assertAccess();
}

const stopWords = new Set(['the', 'and', 'for', 'how', 'what', 'which', 'are', 'does', 'this', 'that', 'were', 'where', 'with',
    '请问', '什么', '哪些', '如何', '是否', '根据', '请说', '请解']);
const hanRun = /^\p{Script=Han}+$/u;
const wordRuns = /\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+(?:[._-](?:(?!\p{Script=Han})[\p{L}\p{N}])+)*/gu;

/** Keep exact words and enough CJK fragments to match names without a tokenizer dependency. */
export function hypergraphQueryTerms(question: string): string[] {
    const runs = normalizeSearchText(question.slice(0, 4000)).toLowerCase().match(wordRuns) ?? [];
    const terms = new Set<string>();
    const add = (term: string) => {
        if (term && !stopWords.has(term) && terms.size < 32) terms.add(term);
    };
    const hanRuns: string[][] = [];
    for (const run of runs) {
        const units = [...run];
        if (hanRun.test(run)) {
            hanRuns.push(units);
            if (units.length <= 16) add(run);
        } else add(units.slice(0, 40).join(''));
    }
    for (const size of [3, 2]) {
        for (let start = 0; terms.size < 32 && hanRuns.some((run) => start + size <= run.length); start++) {
            for (const run of hanRuns) if (start + size <= run.length) add(run.slice(start, start + size).join(''));
        }
    }
    return [...terms];
}

export class HypergraphService {
    private readonly completion: typeof requestCompletion;
    private readonly embeddings: typeof requestEmbeddings;
    private readonly storage: HypergraphStorage;

    constructor({
                    completion = requestCompletion,
                    embeddings = requestEmbeddings,
                    storage = createHypergraphStorage()
                }: HypergraphDependencies = {}) {
        this.completion = completion;
        this.embeddings = embeddings;
        this.storage = storage;
    }

    stats(paperIds?: string[]) {
        return this.storage.stats(paperIds);
    }

    delete(paperIds: string[]) {
        return this.storage.delete(paperIds);
    }

    overview(scope: HypergraphOverviewScope) {
        return this.storage.overview(scope);
    }

    /**
     * Calls the model only from an explicitly started build. The library caller
     * owns a stable-access barrier for this paper and supplies its live guard.
     */
    async buildPaper(options: BuildPaperOptions): Promise<'ready' | 'skipped'> {
        const {plan, contentKey, provider, key, signal, force, onPhase} = options;
        guard(options);
        const modelKey = await hypergraphModelKey(provider, plan.mode);
        guard(options);
        const status = await this.storage.stats([plan.paperId]);
        guard(options);
        const previousReady = status.papers.find((row) => row.paperId === plan.paperId && row.contentKey === contentKey
            && row.status === 'ready');
        if (!force && previousReady?.modelKey === modelKey) return 'skipped';
        const identity = {paperId: plan.paperId, contentKey, modelKey};
        try {
            const extracted: HypergraphExtraction[] = [];
            onPhase?.('extracting');
            for (const batch of plan.batches) {
                guard(options);
                const extraction = await extractHypergraphBatch({
                    ...provider,
                    maxTokens: plan.outputTokenLimit
                }, key, batch, signal, this.completion);
                guard(options);
                extracted.push(extraction);
            }
            const graph = mergeHypergraphExtractions(extracted);
            if (!graph.hyperedges.length) throw new Error('模型未返回可追溯到原文的有效论断，可调整模型或抽取模式后重试。');
            const embeddingKey = await hypergraphEmbeddingKey(provider);
            guard(options);
            if (embeddingKey) {
                onPhase?.('embedding');
                await this.embedGraph(graph, provider, key, options);
            }
            onPhase?.('saving');
            guard(options);
            await this.storage.save({...identity, ...graph, status: 'ready', ...(embeddingKey ? {embeddingKey} : {})});
            // The save is atomic. Cancellation that arrives after the native commit
            // should still leave this finished paper reusable when the build resumes.
            guard(options);
            return 'ready';
        } catch (error) {
            guard(options);
            // Replacing the graph is atomic. Keep the last successful graph for the
            // same content if a new model or forced rebuild cannot produce a replacement.
            if (previousReady || (error instanceof Error && error.name === 'AbortError')) throw error;
            try {
                await this.storage.save({...identity, status: 'error', entities: [], hyperedges: []});
            } catch { /* Preserve the actionable extraction or storage failure. */
            }
            guard(options);
            throw error;
        }
    }

    async search(question: string, paperIds: string[], provider: AiProviderProfile | undefined, key: string, options: SearchOptions): Promise<HypergraphSearchResult> {
        guard(options);
        if (!paperIds.length) return emptySearch();
        const queryTerms = hypergraphQueryTerms(question);
        let queryVector: number[] | undefined;
        let embeddingKey: string | undefined;
        if (provider?.embeddingModel?.trim()) {
            // An unbuilt scope falls back to Hybrid without charging for a graph
            // query embedding. The scope remains local even if the provider fails.
            const status = await this.storage.stats(paperIds);
            guard(options);
            if (!status.indexedPaperCount) return emptySearch();
            try {
                embeddingKey = await hypergraphEmbeddingKey(provider);
                guard(options);
                const [vector] = await this.embeddings(provider, key, [question], {signal: options.signal});
                guard(options);
                if (validEmbedding(vector)) queryVector = vector;
            } catch (error) {
                guard(options);
                if (error instanceof Error && error.name === 'AbortError') throw error;
            }
        }
        if (!queryTerms.length && !queryVector) return emptySearch();
        const result = await this.storage.search({
            paperIds, queryTerms, maxHops: options.maxHops ?? 2, entityLimit: options.entityLimit ?? 12,
            hyperedgeLimit: options.hyperedgeLimit ?? 10, ...(queryVector && embeddingKey ? {
                queryVector,
                embeddingKey
            } : {}),
        });
        guard(options);
        return result;
    }

    private async embedGraph(graph: HypergraphExtraction, provider: AiProviderProfile, key: string, options: AccessGuard) {
        const rows = [
            ...graph.entities.map((entity) => ({
                row: entity,
                text: [entity.name, entity.entityType, entity.description].join('\n')
            })),
            ...graph.hyperedges.map((edge) => ({row: edge, text: edge.summary})),
        ];
        let dimension = 0;
        for (let at = 0; at < rows.length; at += HYPERGRAPH_EMBEDDING_BATCH_SIZE) {
            guard(options);
            const batch = rows.slice(at, at + HYPERGRAPH_EMBEDDING_BATCH_SIZE);
            const vectors = await this.embeddings(provider, key, batch.map(({text}) => text), {signal: options.signal});
            guard(options);
            dimension ||= vectors[0]?.length ?? 0;
            if (vectors.length !== batch.length || vectors.some((vector) => !validEmbedding(vector, dimension))) {
                throw new Error('知识超图向量不完整或维度不一致。');
            }
            batch.forEach(({row}, index) => {
                row.embedding = vectors[index];
            });
        }
    }
}

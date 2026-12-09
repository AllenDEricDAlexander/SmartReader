import type {AiProviderProfile, Paper} from '../library/libraryModels';
import type {LibraryService} from '../library/libraryService';
import {normalizeEmbeddingUrl, requestEmbeddings, validEmbedding} from './embeddingsClient';
import {
    CHUNK_GEOMETRY,
    chunkPaper,
    type IndexedKnowledgeChunk,
    type KnowledgeChunk,
    knowledgeContentKey,
    knowledgeDigest,
    paperChunkInput
} from './knowledgeChunks';
import {failureStatus, providerDetail} from './openAiClient';
import {createKnowledgeStorage, type KnowledgeStorage} from './knowledgeStorage';
import {
    createKnowledgeVectorStore,
    type KnowledgeHybridHit,
    type KnowledgeSearchOptions,
    type KnowledgeSessionChunk,
    type KnowledgeVector,
    type KnowledgeVectorStore,
} from './knowledgeVectors';
import {requestRerank} from './rerankClient';

export {CHUNK_GEOMETRY, chunkPaper, type KnowledgeChunk} from './knowledgeChunks';
type Embeddings = typeof requestEmbeddings;
export type KnowledgeDependencies = {
    embeddings?: Embeddings;
    rerank?: typeof requestRerank;
    storage?: KnowledgeStorage;
    store?: KnowledgeVectorStore;
};

/** Retrieval shape: enough candidates to rank, few enough to fit a prompt. */
const CANDIDATES = 40;
const MIN_VECTOR_SCORE = 0.15;
const PER_PAPER = 3;
const SOURCES = 8;

/** Embedding batch sizes, tried in order; a provider that rejects a batch size
 * usually accepts a smaller one, and shrinking beats failing a whole index. */
const BATCHES = [16, 8, 4, 1];

type IndexOptions = { force?: boolean; expectDimension?: number };
type Indexed = {
    chunks: IndexedKnowledgeChunk[];
    contentKey: string;
    dimension: number;
    fingerprint: string;
    entries: KnowledgeVector[] | null;
};

export class KnowledgeService {
    private cache = new Map<string, { contentKey: string; modelKey: string; vectors: number[][] }>();
    private embeddings: Embeddings;
    private rerank: typeof requestRerank;
    private storage: KnowledgeStorage;
    private store: KnowledgeVectorStore;
    private stopLocked: () => void;

    constructor(private library: LibraryService, dependencies: KnowledgeDependencies = {}) {
        this.embeddings = dependencies.embeddings ?? requestEmbeddings;
        this.rerank = dependencies.rerank ?? requestRerank;
        this.storage = dependencies.storage ?? createKnowledgeStorage();
        this.store = dependencies.store ?? createKnowledgeVectorStore();
        this.stopLocked = library.onLocked((ids) => {
            for (const id of ids) this.cache.delete(id);
        });
    }

    async forget(paperIds: string[], options: KnowledgeSearchOptions): Promise<void> {
        for (const id of paperIds) this.cache.delete(id);
        // The native library snapshot transaction owns local cleanup. A later
        // IPC delete here could remove fresh rows after a quick re-inclusion.
        await this.store.forget(paperIds, options);
    }

    /**
     * Public papers persist their text and optional vectors in SQLite. For an
     * unlocked encrypted paper, text and any vectors are scoped to the request.
     */
    async index(
        paper: Paper, provider: AiProviderProfile | undefined, key: string, signal: AbortSignal,
        assertAccess: () => void, options: IndexOptions = {}, search?: KnowledgeSearchOptions,
    ): Promise<Indexed> {
        signal.throwIfAborted();
        assertAccess();
        const chunks = chunkPaper(paper);
        if (!chunks.length) throw new Error('知识库文件没有可用文本，请重新索引或补充摘要。');
        const projection = JSON.stringify(paperChunkInput(paper));
        const assertContent = () => {
            const current = this.library.getPaper(paper.id);
            if (current !== paper && (!current || JSON.stringify(paperChunkInput(current)) !== projection)) {
                throw Object.assign(new Error('文献内容已变化，正在更新知识库索引。'), {code: 'KNOWLEDGE_CONTENT_CHANGED'});
            }
        };
        const contentKey = await knowledgeContentKey(chunks);
        signal.throwIfAborted();
        assertAccess();
        assertContent();
        const publicPaper = this.library.getView().snapshot.papers.find((item) => item.id === paper.id)?.kind === 'plain';
        if (search?.backend === 'milvus' && !publicPaper) {
            throw new Error('加密文献仅支持本地向量检索，请切换本地模式。');
        }
        const embeddingProvider = provider?.embeddingModel?.trim() ? provider : undefined;
        if (search?.backend === 'milvus' && !embeddingProvider) throw new Error('云端向量检索需要先配置 embedding 模型。');
        const force = options.force ?? false;
        if (publicPaper && this.storage.saveChunks) {
            const indexed = !force && (await this.storage.chunkStatus?.([{
                paperId: paper.id,
                contentKey,
                chunkCount: chunks.length
            }]))?.includes(paper.id);
            signal.throwIfAborted();
            assertAccess();
            assertContent();
            if (!indexed) {
                await this.storage.saveChunks({
                    paperId: paper.id, contentKey,
                    chunks: chunks.map(({page, title, chunkId, text, parentText}) => ({
                        chunkId,
                        page,
                        title,
                        childText: text,
                        parentText
                    })),
                });
                signal.throwIfAborted();
                assertAccess();
                assertContent();
            }
        }
        if (!embeddingProvider) {
            return {chunks, contentKey, dimension: 0, fingerprint: contentKey, entries: publicPaper ? null : []};
        }

        const modelKey = await embeddingModelKey(embeddingProvider);
        const cacheKey = {paperId: paper.id, contentKey, modelKey};
        const fingerprint = `${contentKey.slice(0, 32)}${modelKey.slice(0, 32)}`;
        const fresh = (dimension: number) => !options.expectDimension || dimension === options.expectDimension;

        if (!publicPaper) {
            const memory = this.cache.get(paper.id);
            const reusable = !force && memory?.contentKey === contentKey && memory.modelKey === modelKey
                && memory.vectors.length === chunks.length && fresh(memory.vectors[0]?.length ?? 0)
                && memory.vectors.every((vector) => validEmbedding(vector, memory.vectors[0]?.length));
            const vectors = reusable ? memory!.vectors
                : await this.embed(chunks, embeddingProvider, key, signal, assertAccess, assertContent);
            signal.throwIfAborted();
            assertAccess();
            assertContent();
            if (!reusable) this.cache.set(paper.id, {contentKey, modelKey, vectors});
            return {
                chunks,
                contentKey,
                dimension: vectors[0].length,
                fingerprint,
                entries: entriesFor(chunks, vectors)
            };
        }

        // Public papers: the durable fingerprint decides whether anything has to be
        // embedded again, so an already indexed library costs one status read.
        const statuses = force ? [] : await this.storage.status([paper.id]);
        signal.throwIfAborted();
        assertAccess();
        assertContent();
        let dimension = statuses.find((stored) => stored.contentKey === contentKey && stored.modelKey === modelKey
            && stored.chunkCount === chunks.length && fresh(stored.dimension))?.dimension ?? 0;
        let vectors: number[][] | null = null;
        if (!dimension) {
            vectors = await this.embed(chunks, embeddingProvider, key, signal, assertAccess, assertContent);
            signal.throwIfAborted();
            assertAccess();
            assertContent();
            await this.storage.save({key: cacheKey, vectors});
            signal.throwIfAborted();
            assertAccess();
            dimension = vectors[0].length;
        }
        this.cache.delete(paper.id);
        if (search?.backend === 'milvus') {
            await this.library.withStableAccess(async () => {
                const assertPublic = () => {
                    signal.throwIfAborted();
                    assertAccess();
                    assertContent();
                    if (this.library.getView().snapshot.papers.find((item) => item.id === paper.id)?.kind !== 'plain') {
                        throw new Error('加密文献仅支持本地向量检索，请切换本地模式。');
                    }
                };
                const cloud = {...search, assertAccess: assertPublic};
                assertPublic();
                const published = await this.store.fingerprint(paper.id, dimension, fingerprint, chunks.length, cloud);
                assertPublic();
                if (published !== fingerprint) {
                    // Read back only the public paper being published; protection changes
                    // wait for this operation before their cloud cleanup can begin.
                    vectors ??= (await this.storage.read(cacheKey))?.vectors ?? null;
                    if (!vectors?.length) vectors = await this.embed(chunks, embeddingProvider, key, signal, assertPublic, assertContent);
                    assertPublic();
                    await this.store.publish(paper.id, fingerprint, entriesFor(chunks, vectors), cloud);
                }
                assertPublic();
            }, [paper.id]);
        }
        signal.throwIfAborted();
        assertAccess();
        assertContent();
        return {chunks, contentKey, dimension, fingerprint, entries: null};
    }

    async retrieve(
        question: string, papers: Paper[], provider: AiProviderProfile, key: string,
        signal: AbortSignal, assertAccess: () => void, milvusKey?: string, options: { forceLocal?: boolean } = {},
    ): Promise<KnowledgeChunk[]> {
        const settings = options.forceLocal ? {backend: 'local' as const, milvusUrl: ''}
            : this.library.getView().snapshot.ai.knowledge ?? {backend: 'local' as const, milvusUrl: ''};
        if (settings.backend === 'milvus' && !milvusKey) throw new Error('请先输入云端 Milvus 的访问令牌。');
        if (!papers.length) return [];
        const records = this.library.getView().snapshot.papers;
        if (settings.backend === 'milvus' && papers.some((paper) => records.find((record) => record.id === paper.id)?.kind === 'encrypted')) {
            throw new Error('加密文献仅支持本地向量检索，请切换本地模式。');
        }
        const usesVector = Boolean(provider.embeddingModel?.trim());
        if (settings.backend === 'milvus' && !usesVector) throw new Error('云端向量检索需要先配置 embedding 模型。');
        const search: KnowledgeSearchOptions = {...settings, milvusKey, signal, assertAccess};
        const hybrid = settings.backend === 'local' && Boolean(this.store.searchHybrid);
        if (!hybrid && !usesVector) throw new Error('当前知识库适配器未提供本地全文检索。');
        signal.throwIfAborted();
        assertAccess();
        const query = usesVector ? (await this.embeddings(provider, key, [question], {signal}))[0] : undefined;
        signal.throwIfAborted();
        assertAccess();
        if (usesVector && !validEmbedding(query)) throw new Error('查询向量无效，请检查模型配置。');
        const modelKey = query ? await embeddingModelKey(provider) : undefined;
        signal.throwIfAborted();
        assertAccess();

        const byId = new Map<string, IndexedKnowledgeChunk>();
        const paperIds: string[] = [];
        const fingerprints: Record<string, string> = {};
        const contentKeys: Record<string, string> = {};
        const projections = new Map<string, { paper: Paper; content: string }>();
        const entries: KnowledgeVector[] = [];
        const sessionChunks: KnowledgeSessionChunk[] = [];
        const currentPaper = (id: string) => {
            signal.throwIfAborted();
            assertAccess();
            const current = this.library.getPaper(id);
            if (!current || current.knowledgeExcluded) throw new Error('文献已锁定或移出知识库，请重新选择来源。');
            return current;
        };
        for (const paper of papers) {
            let document = paper;
            let indexed: Indexed;
            try {
                indexed = await this.index(document, provider, key, signal, assertAccess, {expectDimension: query?.length}, search);
            } catch (error) {
                if (!(error instanceof Error) || !('code' in error) || error.code !== 'KNOWLEDGE_CONTENT_CHANGED') throw error;
                document = currentPaper(paper.id);
                indexed = await this.index(document, provider, key, signal, assertAccess,
                    {force: true, expectDimension: query?.length}, search);
            }
            if (query && indexed.dimension !== query.length) {
                document = currentPaper(paper.id);
                indexed = await this.index(document, provider, key, signal, assertAccess,
                    {force: true, expectDimension: query.length}, search);
                if (indexed.dimension !== query.length) throw new Error('知识库向量维度不一致，请重新建立索引。');
            }
            for (const chunk of indexed.chunks) byId.set(chunk.id, chunk);
            projections.set(paper.id, {paper: document, content: JSON.stringify(paperChunkInput(document))});
            if (indexed.entries) {
                if (hybrid) {
                    for (const [index, {id, page, title, text, parentText}] of indexed.chunks.entries()) {
                        const vector = indexed.entries[index]?.vector;
                        sessionChunks.push({
                            id,
                            paperId: paper.id,
                            page,
                            title,
                            childText: text,
                            parentText, ...(vector ? {vector} : {})
                        });
                    }
                } else {
                    entries.push(...indexed.entries);
                }
            } else {
                paperIds.push(paper.id);
                contentKeys[paper.id] = indexed.contentKey;
                fingerprints[paper.id] = indexed.fingerprint;
            }
        }
        const assertScopeContent = () => {
            signal.throwIfAborted();
            assertAccess();
            for (const [id, {paper, content}] of projections) {
                const current = this.library.getPaper(id);
                if (!current || current.knowledgeExcluded || (current !== paper && JSON.stringify(paperChunkInput(current)) !== content)) {
                    throw new Error('文献内容已变化，请重新提问以更新来源。');
                }
            }
        };
        assertScopeContent();
        const hits: KnowledgeHybridHit[] = hybrid
            ? await this.store.searchHybrid!({
                question, ...(query ? {query, modelKey} : {}),
                limit: CANDIDATES, paperIds, contentKeys, entries: sessionChunks
            }, search)
            : (await this.store.search({
                query: query!,
                limit: CANDIDATES,
                modelKey: modelKey!,
                paperIds,
                fingerprints,
                entries
            }, search))
                .filter(({score}) => score > MIN_VECTOR_SCORE)
                .map((hit) => ({...hit, source: 'vector', vectorScore: hit.score}));
        assertScopeContent();
        const seenParents = new Set<string>();
        const parents: KnowledgeChunk[] = [];
        for (const {id, ...ranking} of hits.sort((left, right) => right.score - left.score)) {
            const chunk = byId.get(id);
            if (!chunk || seenParents.has(chunk.parentId)) continue;
            seenParents.add(chunk.parentId);
            parents.push({...chunk, text: chunk.parentText, ...ranking});
        }
        const ordered = await this.rerankParents(question, parents, provider, key, signal, assertScopeContent);
        assertScopeContent();
        const perPaper = new Map<string, number>();
        return ordered.flatMap((chunk) => {
            if ((perPaper.get(chunk.paperId) ?? 0) >= PER_PAPER) return [];
            perPaper.set(chunk.paperId, (perPaper.get(chunk.paperId) ?? 0) + 1);
            return [chunk];
        }).slice(0, SOURCES);
    }

    clear() {
        this.cache.clear();
    }

    dispose() {
        this.stopLocked();
        this.clear();
    }

    private async rerankParents(
        question: string, parents: KnowledgeChunk[], provider: AiProviderProfile, key: string, signal: AbortSignal,
        assertScopeContent: () => void,
    ): Promise<KnowledgeChunk[]> {
        if (!provider.rerankModel?.trim() || parents.length < 2) return parents;
        const paperIds = new Set(parents.map(({paperId}) => paperId));
        const publicScope = () => {
            const records = this.library.getView().snapshot.papers;
            return [...paperIds].every((id) => records.some((record) => record.id === id && record.kind === 'plain'));
        };
        // A reranker can have a separate endpoint. Keep all private excerpts and
        // mixed public/private ranking in the local retrieval path.
        if (!publicScope()) return parents;
        try {
            return await this.library.withStableAccess(async () => {
                assertScopeContent();
                if (!publicScope()) return parents;
                const hits = await this.rerank(provider, key, question, parents.map(({text}) => text), {signal});
                assertScopeContent();
                if (!hits.length) return parents;
                const scores = new Map(hits.map(({index, score}) => [index, score]));
                const scored = parents.map((parent, index) => scores.has(index) ? {
                    ...parent,
                    rerankScore: scores.get(index)
                } : parent);
                return scored.sort((left, right) => {
                    const leftScore = left.rerankScore ?? -Infinity;
                    const rightScore = right.rerankScore ?? -Infinity;
                    return leftScore === rightScore ? 0 : rightScore - leftScore;
                });
            }, [...paperIds]);
        } catch (error) {
            assertScopeContent();
            if (error instanceof Error && error.name === 'AbortError') throw error;
            return parents;
        }
    }

    /** Embeds every chunk, shrinking the batch when a provider rejects the size. */
    private async embed(
        chunks: KnowledgeChunk[], provider: AiProviderProfile, key: string,
        signal: AbortSignal, assertAccess: () => void, assertContent: () => void,
    ): Promise<number[][]> {
        const vectors: number[][] = [];
        let batch = BATCHES[0];
        for (let at = 0; at < chunks.length;) {
            signal.throwIfAborted();
            assertAccess();
            const texts = chunks.slice(at, at + batch).map((chunk) => chunk.text);
            try {
                vectors.push(...await this.embeddings(provider, key, texts, {signal}));
            } catch (error) {
                const status = failureStatus(error);
                const detail = providerDetail(error) || (error instanceof Error ? error.message : '');
                const batchRejected = status === 413 || ((!status || status === 400 || status === 422)
                    && /\bbatch\b|批量|批次|\btoo many (?:texts|inputs|items)\b|\b(?:input|text|array|list)s?\b.{0,80}\b(?:size|length|count|limit|max(?:imum)?)\b/i.test(detail));
                // Shrink the actual request, including a short final batch. Auth,
                // quota and network failures cannot be repaired by resending its text.
                const smaller = BATCHES.find((size) => size < texts.length);
                if (!smaller || !batchRejected || signal.aborted || (error instanceof Error && error.name === 'AbortError')) throw error;
                batch = smaller;
                continue;
            }
            at += texts.length;
            if (chunks.length * (vectors[0]?.length ?? 0) > 8 * 1024 * 1024) {
                throw new Error('知识库文件超过向量容量，请拆分文件后重试。');
            }
        }
        signal.throwIfAborted();
        assertAccess();
        assertContent();
        if (vectors.length !== chunks.length || vectors.some((vector) => !validEmbedding(vector, vectors[0]?.length))) {
            throw new Error('知识库向量不完整或维度不一致。');
        }
        return vectors;
    }
}

function entriesFor(chunks: KnowledgeChunk[], vectors: number[][]): KnowledgeVector[] {
    return chunks.map((chunk, index) => ({id: chunk.id, vector: vectors[index]}));
}

function embeddingModelKey(provider: AiProviderProfile): Promise<string> {
    return knowledgeDigest(JSON.stringify([provider.id, normalizeEmbeddingUrl(provider.embeddingBaseUrl || provider.baseUrl),
        provider.embeddingModel?.trim(), CHUNK_GEOMETRY]));
}

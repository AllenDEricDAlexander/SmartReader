import type {KnowledgeDependencies} from '../ai/knowledgeService';
import type {KnowledgeCache, KnowledgeCacheKey, KnowledgeChunkBatch} from '../ai/knowledgeStorage';

/**
 * In-memory fixtures for tests of chat, history and workspace behavior that run
 * without Tauri. Ranking quality and genuine BM25 are checked in Rust tests.
 */
export function createKnowledgeTestDependencies(): KnowledgeDependencies {
    const vectors = new Map<string, KnowledgeCache>();
    const texts = new Map<string, KnowledgeChunkBatch>();
    const vectorKey = ({paperId, modelKey, contentKey}: KnowledgeCacheKey) => `${paperId}:${modelKey}:${contentKey}`;
    return {
        storage: {
            async status(paperIds) {
                return [...vectors.values()].filter(({key}) => paperIds.includes(key.paperId))
                    .map(({key, vectors}) => ({...key, dimension: vectors[0].length, chunkCount: vectors.length}));
            },
            async read(key) {
                return structuredClone(vectors.get(vectorKey(key)) ?? null);
            },
            async save(cache) {
                vectors.set(vectorKey(cache.key), structuredClone(cache));
            },
            async chunkStatus(keys) {
                return keys.filter(({paperId, contentKey, chunkCount}) => texts.get(paperId)?.contentKey === contentKey
                    && texts.get(paperId)?.chunks.length === chunkCount).map(({paperId}) => paperId);
            },
            async saveChunks(batch) {
                texts.set(batch.paperId, structuredClone(batch));
            },
            async deleteChunks(paperIds) {
                for (const id of paperIds) texts.delete(id);
            },
        },
        store: {
            async fingerprint() {
                return null;
            },
            async publish() {
            },
            async forget() {
            },
            async search() {
                return [];
            },
            async searchHybrid(scope, {signal, assertAccess}) {
                signal?.throwIfAborted();
                assertAccess();
                const candidates = scope.entries.map(({id, paperId, title, childText}) => ({
                    id,
                    paperId,
                    title,
                    childText
                }));
                for (const paperId of scope.paperIds) {
                    const batch = texts.get(paperId);
                    if (batch?.contentKey !== scope.contentKeys[paperId]) continue;
                    for (const {chunkId, title, childText} of batch.chunks) candidates.push({
                        id: chunkId,
                        paperId,
                        title,
                        childText
                    });
                }
                const words = [...new Set(scope.question.toLocaleLowerCase().match(/[a-z\d]{3,}|\p{Script=Han}{2}/gu) ?? [])];
                const ranked = candidates.map((entry) => ({
                    ...entry,
                    matches: words.filter((word) => `${entry.title}\n${entry.childText}`.toLocaleLowerCase().includes(word)).length,
                })).sort((left, right) => right.matches - left.matches);
                // UI fixtures ask synthetic questions that often do not share the
                // fixture's vocabulary. Include one excerpt per selected paper.
                const firstOfEachPaper = new Set<string>();
                return ranked.filter(({matches, paperId}) => {
                    const first = !firstOfEachPaper.has(paperId);
                    firstOfEachPaper.add(paperId);
                    return first || matches > 0;
                }).slice(0, scope.limit).map(({id}, rank) => ({
                    id, score: 1 / (61 + rank), source: scope.query ? 'hybrid' : 'bm25',
                }));
            },
        },
    };
}

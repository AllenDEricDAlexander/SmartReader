import type {AiGraphContext, AiSource, Paper} from '../library/libraryModels';
import {chunkPaper, type KnowledgeChunk} from './knowledgeChunks';
import type {HypergraphSearchResult} from './knowledgeHypergraph';

/** Every displayed claim must resolve to a current PDF parent and citation. */
export function fuseHypergraphContext(papers: Paper[], chunks: KnowledgeChunk[], graph?: HypergraphSearchResult | null) {
    const sources: AiSource[] = [];
    const labels = new Map<string, string>();
    const current = new Map(papers.flatMap((paper) => chunkPaper(paper)).map((chunk) => [chunk.chunkId, chunk]));
    const add = (chunk: KnowledgeChunk) => {
        const original = current.get(chunk.chunkId ?? chunk.id);
        if (!original || original.paperId !== chunk.paperId || original.page !== chunk.page) return undefined;
        const parent = `${original.paperId}:${original.parentId}`;
        const existing = labels.get(parent);
        if (existing) return existing;
        if (sources.length >= 12) return undefined;
        const label = `S${sources.length + 1}`;
        labels.set(parent, label);
        sources.push({
            label, paperId: original.paperId, title: original.title, page: original.page,
            excerpt: original.parentText, chunkId: original.chunkId,
            ...(chunk.source ? {hitSource: chunk.source} : {})
        });
        return label;
    };
    // Preserve Hybrid's order and reserve four slots for additional graph evidence.
    for (const chunk of chunks.slice(0, 8)) add(chunk);
    const hyperedges: AiGraphContext['hyperedges'] = [];
    for (const edge of graph?.hyperedges.slice(0, 12) ?? []) {
        const chunk = current.get(edge.chunkId);
        if (!chunk || chunk.paperId !== edge.paperId || chunk.page !== edge.page) continue;
        const sourceLabel = add(chunk);
        if (!sourceLabel) continue;
        hyperedges.push({
            id: edge.id, summary: edge.summary, paperId: edge.paperId, page: edge.page,
            chunkId: edge.chunkId, sourceLabel, edgeKind: edge.edgeKind,
            memberEntities: edge.memberEntities.map(({id, name, entityType, role}) => ({id, name, entityType, role}))
        });
    }
    const memberIds = new Set(hyperedges.flatMap((edge) => edge.memberEntities.map((member) => member.id)));
    const entities: AiGraphContext['entities'] = (graph?.entities ?? []).filter((entity) => memberIds.has(entity.id))
        .map(({id, name, entityType, description}) => ({id, name, entityType, description}));
    return {sources, ...(hyperedges.length ? {graphContext: {entities, hyperedges}} : {})};
}

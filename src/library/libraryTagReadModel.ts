import type {Tag, TagDashboard, TagDashboardDocument, TagDashboardTagRow} from '../tags/tagModels';
import {type Paper, paperIdFromDocumentKey} from './libraryModels';
import {paperToPersistedDocument} from './readerSessionPersistence';

type TagUsage = {
    documentCount: number;
    annotationCount: number;
    recentUsedAt: string;
    documents: TagDashboardDocument[];
};

// Traverse the actual relationships once. The lightweight tag picker only
// needs counters, so avoid materializing dashboard document rows there.
function indexUsage(papers: readonly Paper[], includeDetails: boolean) {
    const usage = new Map<number, TagUsage>();
    for (const paper of papers) {
        const relations = new Map<number, number>();
        const account = (ids: number[] | undefined, target: 'documentCount' | 'annotationCount') => {
            if (!ids?.length) return;
            for (const id of new Set(ids)) {
                let entry = usage.get(id);
                if (!entry) {
                    entry = {documentCount: 0, annotationCount: 0, recentUsedAt: '', documents: []};
                    usage.set(id, entry);
                }
                entry[target]++;
                if (includeDetails) relations.set(id, (relations.get(id) ?? 0) + 1);
            }
        };
        account(paper.tagIds, 'documentCount');
        for (const annotation of paper.annotations) account(annotation.tagIds, 'annotationCount');
        for (const [id, relationCount] of relations) {
            const entry = usage.get(id)!;
            if (paper.updatedAt > entry.recentUsedAt) entry.recentUsedAt = paper.updatedAt;
            entry.documents.push({...paperToPersistedDocument(paper), relationCount});
        }
    }
    return usage;
}

function counts(native: Tag, managed?: TagUsage) {
    return {
        documentCount: native.documentCount + (managed?.documentCount ?? 0),
        annotationCount: native.annotationCount + (managed?.annotationCount ?? 0),
    };
}

export function mergeTagUsage(tags: readonly Tag[], papers: readonly Paper[]): Tag[] {
    const usage = indexUsage(papers, false);
    return tags.map(tag => ({...tag, ...counts(tag, usage.get(tag.id))}));
}

export function mergeTagDashboard(base: TagDashboard, nativeTags: Tag[], papers: readonly Paper[]): TagDashboard {
    const usage = indexUsage(papers, true);
    const rowsById = new Map(base.tags.map(row => [row.id, row]));
    const detailsById = new Map(base.details.map(detail => [detail.tag.id, detail]));
    const tags: TagDashboardTagRow[] = nativeTags.map(native => {
        const row = rowsById.get(native.id);
        const managed = usage.get(native.id);
        const totals = counts(native, managed);
        const recent = row?.recentUsedAt ?? '';
        return {
            ...native, ...row, ...totals, usageCount: totals.documentCount + totals.annotationCount,
            recentUsedAt: managed && managed.recentUsedAt > recent ? managed.recentUsedAt : recent || null,
            description: row?.description ?? `${native.name} 相关文献与批注`,
        };
    });
    const details = tags.map(tag => {
        const existing = detailsById.get(tag.id);
        const managedDocuments = usage.get(tag.id)?.documents ?? [];
        const documents = [
            ...(existing?.documents ?? []).filter(item => paperIdFromDocumentKey(item.documentKey) === null),
            ...managedDocuments,
        ];
        const folders = [...(existing?.folderDistribution ?? []), ...(managedDocuments.length
            ? [{folder: '本地文献库', count: managedDocuments.length, percent: 0, color: tag.color}] : [])];
        const total = folders.reduce((count, folder) => count + folder.count, 0);
        return {
            tag, documents, activities: existing?.activities ?? [],
            folderDistribution: folders.map((folder) => ({
                ...folder,
                percent: total ? Math.round(folder.count * 100 / total) : 0
            })),
        };
    });
    const orphans = tags.filter((tag) => tag.usageCount === 0).map((tag) => tag.id);
    const lowUsage = tags.filter((tag) => tag.usageCount > 0 && tag.usageCount <= 2).map((tag) => tag.id);
    return {
        tags, details,
        overview: {
            totalTags: tags.length, activeTags: tags.length - orphans.length, orphanTags: orphans.length,
            totalUsage: tags.reduce((count, tag) => count + tag.usageCount, 0),
        },
        recommendations: [
            ...base.recommendations.filter((item) => !['orphan-tags', 'low-usage-tags'].includes(item.id)),
            ...(orphans.length ? [{
                id: 'orphan-tags',
                title: `发现 ${orphans.length} 个孤立标签`,
                description: '这些标签尚未关联文档或批注，可考虑删除或合并。',
                tagIds: orphans,
                severity: 'warning' as const
            }] : []),
            ...(lowUsage.length ? [{
                id: 'low-usage-tags', title: `发现 ${lowUsage.length} 个低频标签`,
                description: '低频标签可能适合与相近主题合并。', tagIds: lowUsage, severity: 'info' as const
            }] : []),
        ],
    };
}

import type {
    BookmarkDashboard,
    PersistedAnnotation,
    PersistedBookmark,
    PersistedDocument,
    PersistenceApi,
} from '../persistence/persistenceApi';
import {type Paper, paperIdFromDocumentKey} from './libraryModels';
import type {LibraryService} from './libraryService';
import {boundedPage, loadReaderSession, paperToPersistedDocument, saveReaderSession} from './readerSessionPersistence';
import {mergeTagDashboard, mergeTagUsage} from './libraryTagReadModel';

export {paperToPersistedDocument} from './readerSessionPersistence';

/** Keeps library reader data inside its encrypted storage boundary. */
export function createLibraryPersistence(base: PersistenceApi, library: LibraryService): PersistenceApi {
    let writes: Promise<unknown> = Promise.resolve();
    const pendingWrites = new Set<Promise<unknown>>();

    function track<T>(operation: Promise<T>): Promise<T> {
        pendingWrites.add(operation);
        void operation.then(() => pendingWrites.delete(operation), () => pendingWrites.delete(operation));
        return operation;
    }

    function write<T>(operation: () => Promise<T>): Promise<T> {
        const result = writes.then(async () => {
            await library.initialize();
            return operation();
        });
        writes = result.catch(() => undefined);
        return track(result);
    }

    function requirePaper(key: string): Paper {
        const id = paperIdFromDocumentKey(key);
        const paper = id === null ? undefined : library.getPaper(id);
        if (!paper) throw new Error('文献已锁定或不存在，请解锁后重试。');
        return paper;
    }

    function requireAccess(id: string, access: number): void {
        if (!library.canAccess(id, access)) throw new Error('文献已锁定或访问状态已变化，请解锁后重新打开。');
    }

    function visiblePapers(access: number): Paper[] {
        return library.getView().papers.filter((paper) => library.canAccess(paper.id, access));
    }

    function findDecoration(id: number, kind: 'annotations' | 'bookmarks'): Paper {
        const paper = library.getView().papers.find((item) => item[kind].some((record) => record.id === id));
        if (!paper) throw new Error('批注或书签已锁定或不存在，请解锁后重试。');
        return paper;
    }

    async function validTagIds(): Promise<Set<number>> {
        return new Set((await base.listTags()).map((tag) => tag.id));
    }

    async function requireTag(id: number): Promise<void> {
        if (!(await validTagIds()).has(id)) throw new Error('标签不存在或已删除。');
    }

    function document(paper: Paper, tags: Set<number>): PersistedDocument {
        return {...paperToPersistedDocument(paper), tagIds: filterTags(paper.tagIds, tags)};
    }

    function annotation(record: PersistedAnnotation, tags: Set<number>): PersistedAnnotation {
        return {...structuredClone(record), tagIds: filterTags(record.tagIds ?? [], tags)};
    }

    async function rewriteTags<T>(sourceId: number, targetId: number | undefined, finish: () => Promise<T>): Promise<T> {
        return library.withStableAccess(async () => {
            if (library.getView().lockedPaperIds.length) {
                throw new Error('请先解锁所有加密文件夹，再删除或合并标签，以保留文献和批注关联。');
            }
            const originals = library.getView().papers.filter((paper) => paper.tagIds.includes(sourceId)
                || paper.annotations.some((item) => item.tagIds?.includes(sourceId)));
            const changed: Paper[] = [];
            const rewrite = (ids: number[]) => [...new Set(ids.flatMap((id) =>
                id !== sourceId ? [id] : targetId === undefined ? [] : [targetId],
            ))];
            try {
                for (const paper of originals) {
                    await library.updatePaper(paper.id, (current) => ({
                        tagIds: rewrite(current.tagIds),
                        annotations: current.annotations.map((item) => ({...item, tagIds: rewrite(item.tagIds ?? [])})),
                    }));
                    changed.push(paper);
                }
                return await finish();
            } catch (error) {
                let rollbackFailed = false;
                const restore = (current: number[], before: number[]) => [...new Set([
                    ...current.filter((id) => id !== sourceId && id !== targetId),
                    ...before.filter((id) => id === sourceId || id === targetId),
                ])];
                for (const original of changed.reverse()) {
                    try {
                        await library.updatePaper(original.id, (current) => ({
                            tagIds: restore(current.tagIds, original.tagIds),
                            annotations: current.annotations.map((item) => {
                                const previous = original.annotations.find((before) => before.id === item.id);
                                return previous ? {
                                    ...item,
                                    tagIds: restore(item.tagIds ?? [], previous.tagIds ?? [])
                                } : item;
                            }),
                        }));
                    } catch {
                        rollbackFailed = true;
                    }
                }
                if (rollbackFailed) throw new Error('标签操作失败，部分文献关联未能恢复；请解锁文件夹并检查标签关联。', {cause: error});
                throw error;
            }
        });
    }

    async function changeDocumentTag(key: string, tagId: number, attach: boolean): Promise<void> {
        if (!managed(key)) return track(attach ? base.attachDocumentTag(key, tagId) : base.detachDocumentTag(key, tagId));
        return write(async () => {
            if (attach) await requireTag(tagId);
            const paper = requirePaper(key);
            await library.updatePaper(paper.id, (current) => ({
                tagIds: attach ? [...new Set([...current.tagIds, tagId])] : current.tagIds.filter((id) => id !== tagId),
            }));
        });
    }

    async function changeAnnotationTag(id: number, tagId: number, attach: boolean): Promise<void> {
        if (id >= 0) return track(attach ? base.attachAnnotationTag(id, tagId) : base.detachAnnotationTag(id, tagId));
        return write(async () => {
            if (attach) await requireTag(tagId);
            const paper = findDecoration(id, 'annotations');
            await library.updatePaper(paper.id, (current) => ({
                annotations: current.annotations.map((record) => record.id === id ? {
                    ...record, tagIds: attach ? [...new Set([...(record.tagIds ?? []), tagId])]
                        : (record.tagIds ?? []).filter((item) => item !== tagId),
                } : record),
            }));
        });
    }

    return {
        ...base,
        async flushPendingWrites() {
            await Promise.all([...pendingWrites]);
            await library.waitForPendingWrites();
        },
        async getDocument(key) {
            if (!managed(key)) return base.getDocument?.(key) ?? null;
            const access = library.captureAccess();
            const [tags] = await Promise.all([validTagIds(), library.initialize()]);
            const paper = library.getPaper(paperIdFromDocumentKey(key)!);
            return paper && library.canAccess(paper.id, access) ? document(paper, tags) : null;
        },
        saveDocument(record) {
            if (!managed(record.documentKey)) return base.saveDocument(record);
            return write(async () => {
                const paper = requirePaper(record.documentKey);
                const lastPage = boundedPage(record.lastPage, paper.pageCount);
                const lastReadAt = record.lastOpenedAt ?? paper.lastReadAt;
                if (!paper.recentHidden && paper.lastPage === lastPage && paper.lastReadAt === lastReadAt) return;
                await library.updatePaper(paper.id, {lastPage, lastReadAt, recentHidden: false});
            });
        },
        async listRecentDocuments() {
            const access = library.captureAccess();
            const [legacy, tags] = await Promise.all([base.listRecentDocuments(), validTagIds(), library.initialize()]);
            return [...legacy.filter((item) => !managed(item.documentKey)), ...visiblePapers(access)
                .filter((paper) => !paper.recentHidden).map((paper) => document(paper, tags))]
                .sort((left, right) => (right.lastOpenedAt ?? right.modifiedAt ?? '').localeCompare(left.lastOpenedAt ?? left.modifiedAt ?? ''));
        },
        removeRecentDocument(key) {
            if (!managed(key)) return base.removeRecentDocument(key);
            return write(async () => {
                await library.updatePaper(requirePaper(key).id, {recentHidden: true});
            });
        },
        clearRecentDocuments() {
            return write(async () => {
                const visible = library.getView().papers.filter(paper => !paper.recentHidden).map(paper => paper.id);
                if (visible.length) await library.batchUpdate(visible, {recentHidden: true});
                await base.clearRecentDocuments();
            });
        },
        saveReaderSession(session) {
            const access = library.captureAccess();
            return write(() => saveReaderSession(base, library, session, access));
        },
        loadReaderSession() {
            return loadReaderSession(base, library);
        },
        async loadPdfOutlineOverride(key) {
            if (!managed(key)) return base.loadPdfOutlineOverride(key);
            const access = library.captureAccess();
            await writes;
            await library.initialize();
            const paper = requirePaper(key);
            requireAccess(paper.id, access);
            return structuredClone(paper.outlineOverride ?? null);
        },
        async savePdfOutlineOverride(key, items) {
            if (!managed(key)) return track(base.savePdfOutlineOverride(key, items));
            const access = library.captureAccess();
            const outlineOverride = structuredClone(items);
            await write(async () => {
                const paper = requirePaper(key);
                requireAccess(paper.id, access);
                await library.updatePaper(paper.id, {outlineOverride});
            });
            requireAccess(paperIdFromDocumentKey(key)!, access);
        },
        async saveBookmark(record) {
            if (!managed(record.documentKey)) {
                if (record.id !== null && record.id < 0) return Promise.reject(new Error('库内书签不能保存到外部文档。'));
                return track(base.saveBookmark(record));
            }
            const access = library.captureAccess();
            const saved = await write(async () => {
                const paper = requirePaper(record.documentKey);
                requireAccess(paper.id, access);
                verifyDecorationId(record.id, paper.bookmarks);
                return library.saveBookmark(paper.id, record);
            });
            requireAccess(paperIdFromDocumentKey(record.documentKey)!, access);
            return saved;
        },
        async listBookmarks(key) {
            if (!managed(key)) return base.listBookmarks(key);
            const access = library.captureAccess();
            await library.initialize();
            const paper = requirePaper(key);
            requireAccess(paper.id, access);
            return structuredClone(paper.bookmarks);
        },
        async listAllBookmarks() {
            const access = library.captureAccess();
            const [legacy] = await Promise.all([base.listAllBookmarks(), library.initialize()]);
            return [...legacy.filter((item) => !managed(item.documentKey)), ...visiblePapers(access).flatMap((paper) =>
                paper.bookmarks.map((item) => ({...structuredClone(item), ...recordDocument(paper)})),
            )];
        },
        async loadBookmarkDashboard() {
            const access = library.captureAccess();
            const [legacy] = await Promise.all([base.loadBookmarkDashboard(), library.initialize()]);
            const groups = [...legacy.groups.filter((group) => !managed(group.document.documentKey)),
                ...visiblePapers(access).filter((paper) => paper.bookmarks.length > 0).map((paper) => ({
                    document: paperToPersistedDocument(paper), bookmarkCount: paper.bookmarks.length,
                    bookmarks: structuredClone(paper.bookmarks),
                })),
            ];
            return {
                totalBookmarks: groups.reduce((total, group) => total + group.bookmarkCount, 0),
                groups
            } satisfies BookmarkDashboard;
        },
        deleteBookmark(id) {
            if (id >= 0) return track(base.deleteBookmark(id));
            return write(async () => {
                const paper = findDecoration(id, 'bookmarks');
                await library.updatePaper(paper.id, (current) => ({bookmarks: current.bookmarks.filter((item) => item.id !== id)}));
            });
        },
        async saveAnnotation(record) {
            if (!managed(record.documentKey)) {
                if (record.id !== null && record.id < 0) return Promise.reject(new Error('库内批注不能保存到外部文档。'));
                return track(base.saveAnnotation(record));
            }
            const access = library.captureAccess();
            const saved = await write(async () => {
                const tags = await validTagIds();
                const paper = requirePaper(record.documentKey);
                requireAccess(paper.id, access);
                verifyDecorationId(record.id, paper.annotations);
                const previous = paper.annotations.find((item) => item.id === record.id);
                return library.saveAnnotation(paper.id, annotation({
                    ...record,
                    tagIds: record.tagIds ?? previous?.tagIds ?? []
                }, tags));
            });
            requireAccess(paperIdFromDocumentKey(record.documentKey)!, access);
            return saved;
        },
        async listAnnotations(key) {
            if (!managed(key)) return base.listAnnotations(key);
            const access = library.captureAccess();
            const [tags] = await Promise.all([validTagIds(), library.initialize()]);
            const paper = requirePaper(key);
            requireAccess(paper.id, access);
            return paper.annotations.map((item) => annotation(item, tags));
        },
        async listAllAnnotations() {
            const access = library.captureAccess();
            const [legacy, tags] = await Promise.all([base.listAllAnnotations(), validTagIds(), library.initialize()]);
            return [...legacy.filter((item) => !managed(item.documentKey)), ...visiblePapers(access).flatMap((paper) =>
                paper.annotations.map((item) => ({...annotation(item, tags), ...recordDocument(paper)})),
            )];
        },
        deleteAnnotation(id) {
            if (id >= 0) return track(base.deleteAnnotation(id));
            return write(async () => {
                const paper = findDecoration(id, 'annotations');
                await library.updatePaper(paper.id, (current) => ({annotations: current.annotations.filter((item) => item.id !== id)}));
            });
        },
        setDocumentFavorite(key, favorite) {
            if (!managed(key)) return base.setDocumentFavorite(key, favorite);
            const access = library.captureAccess();
            return write(async () => {
                const paper = requirePaper(key);
                requireAccess(paper.id, access);
                await library.updatePaper(paper.id, () => {
                    requireAccess(paper.id, access);
                    return {favorite};
                });
            });
        },
        async listFavoriteDocuments() {
            const access = library.captureAccess();
            const [legacy, tags] = await Promise.all([base.listFavoriteDocuments(), validTagIds(), library.initialize()]);
            return [...legacy.filter((item) => !managed(item.documentKey)), ...visiblePapers(access)
                .filter((paper) => paper.favorite).map((paper) => document(paper, tags))];
        },
        async listTags() {
            const access = library.captureAccess();
            const [tags] = await Promise.all([base.listTags(), library.initialize()]);
            return mergeTagUsage(tags, visiblePapers(access));
        },
        createTag(input) {
            return track(base.createTag(input));
        },
        renameTag(id, name) {
            return track(base.renameTag(id, name));
        },
        deleteTag(id) {
            return write(() => rewriteTags(id, undefined, () => base.deleteTag(id)));
        },
        async mergeTags(input) {
            const access = library.captureAccess();
            const tag = await write(async () => {
                if (input.sourceTagId === input.targetTagId) throw new Error('不能合并同一个标签。');
                await requireTag(input.sourceTagId);
                await requireTag(input.targetTagId);
                return rewriteTags(input.sourceTagId, input.targetTagId, () => base.mergeTags(input));
            });
            return mergeTagUsage([tag], visiblePapers(access))[0];
        },
        async loadTagDashboard() {
            const access = library.captureAccess();
            const [dashboard, tags] = await Promise.all([base.loadTagDashboard(), base.listTags(), library.initialize()]);
            return mergeTagDashboard(dashboard, tags, visiblePapers(access));
        },
        attachDocumentTag: (key, id) => changeDocumentTag(key, id, true),
        detachDocumentTag: (key, id) => changeDocumentTag(key, id, false),
        attachAnnotationTag: (id, tagId) => changeAnnotationTag(id, tagId, true),
        detachAnnotationTag: (id, tagId) => changeAnnotationTag(id, tagId, false),
    };
}

function managed(key: string): boolean {
    return paperIdFromDocumentKey(key) !== null;
}

function filterTags(ids: number[], valid: Set<number>): number[] {
    return [...new Set(ids.filter((id) => valid.has(id)))];
}

function recordDocument(paper: Paper) {
    return {documentDisplayName: paper.fileName || paper.metadata.title, documentPath: null, documentMissing: false};
}

function verifyDecorationId(id: number | null, records: Array<PersistedAnnotation | PersistedBookmark>): void {
    if (id !== null && (id >= 0 || !records.some((item) => item.id === id))) {
        throw new Error('库内批注或书签编号无效，请重新打开文献后重试。');
    }
}

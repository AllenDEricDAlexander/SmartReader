import type {PersistedDocument, PersistedReaderSession, PersistenceApi} from '../persistence/persistenceApi';
import {type Paper, paperDocumentKey, paperIdFromDocumentKey} from './libraryModels';
import type {LibraryService} from './libraryService';

export function paperToPersistedDocument(paper: Paper): PersistedDocument {
    return {
        documentKey: paperDocumentKey(paper.id),
        path: null,
        displayName: paper.fileName || paper.metadata.title,
        fileSize: paper.fileSize,
        modifiedAt: paper.updatedAt,
        pageCount: paper.pageCount || null,
        lastPage: paper.lastPage,
        progress: paper.lastReadAt && paper.pageCount ? Math.min(1, paper.lastPage / paper.pageCount) : 0,
        missing: false,
        lastOpenedAt: paper.lastReadAt,
        tagIds: [...paper.tagIds],
    };
}

export function boundedPage(page: number, count: number): number {
    return Number.isFinite(page) ? Math.max(1, Math.min(Math.floor(page), count || page)) : 1;
}

type Position = {lastPage: number; zoom: number};

/** The legacy database receives only desktop tabs. Private progress always
 * goes through the encrypted paper writer, never the public checkpoint map. */
export async function saveReaderSession(
    base: Pick<PersistenceApi, 'saveReaderSession'>,
    library: LibraryService,
    session: PersistedReaderSession,
    access: number,
): Promise<void> {
    const snapshot = library.getView().snapshot;
    const encrypted = new Set(snapshot.papers.filter(p => p.kind === 'encrypted').map(p => p.id));
    const managed = new Set<string>();
    const positions = new Map<string, Position>();
    const tabs: PersistedReaderSession['tabs'] = [];
    for (const tab of session.tabs) {
        const id = paperIdFromDocumentKey(tab.documentKey);
        if (id === null) {
            tabs.push({...tab, tabOrder: tabs.length});
            continue;
        }
        if (!library.canAccess(id, access)) continue;
        const paper = library.getPaper(id);
        if (!paper) continue;
        managed.add(id);
        const lastPage = boundedPage(tab.page, paper.pageCount);
        const zoom = Number.isFinite(tab.zoom) && tab.zoom > 0 ? tab.zoom : paper.zoom;
        if (!encrypted.has(id)) {
            if (paper.lastPage === lastPage && paper.zoom === zoom) positions.delete(id);
            else positions.set(id, {lastPage, zoom});
        } else if (paper.lastPage !== lastPage || paper.zoom !== zoom) {
            await library.updatePaper(id, () => {
                if (!library.canAccess(id, access)) throw new Error('文献访问状态已变化，请重新打开。');
                return {lastPage, zoom};
            });
        }
    }
    // An awaited encryption may have invalidated a different tab. Revalidate
    // the access token here and inside the serialized library transaction.
    const openPaperIds = [...managed].filter(id => library.canAccess(id, access));
    const active = session.activeDocumentKey ? paperIdFromDocumentKey(session.activeDocumentKey) : null;
    const activePaperId = active && openPaperIds.includes(active) ? active : null;
    const prior = library.getView().snapshot.readerSession;
    if (positions.size || !prior || prior.activePaperId !== activePaperId
        || prior.openPaperIds.length !== openPaperIds.length
        || openPaperIds.some((id, index) => id !== prior.openPaperIds[index])) {
        await library.saveReaderSession({activePaperId, openPaperIds}, {access, positions});
    }
    await base.saveReaderSession({
        ...session, tabs, activeDocumentKey: active === null ? session.activeDocumentKey : null,
    });
}

export async function loadReaderSession(base: Pick<PersistenceApi, 'loadReaderSession'>, library: LibraryService) {
    const access = library.captureAccess();
    const [legacy] = await Promise.all([base.loadReaderSession(), library.initialize()]);
    const session = library.getView().snapshot.readerSession;
    const tabs = (legacy?.tabs ?? []).filter((tab) => paperIdFromDocumentKey(tab.documentKey) === null);
    for (const id of new Set(session?.openPaperIds ?? [])) {
        const paper = library.getPaper(id);
        if (!paper || !library.canAccess(id, access)) continue;
        tabs.push({
            documentKey: paperDocumentKey(id), tabOrder: tabs.length, page: paper.lastPage, zoom: paper.zoom,
            history: {currentPage: paper.lastPage, backStack: [], forwardStack: []},
        });
    }
    if (!legacy && !tabs.length) return null;
    const managedActive = session?.activePaperId ? paperDocumentKey(session.activePaperId) : null;
    const activeDocumentKey = tabs.some((tab) => tab.documentKey === managedActive) ? managedActive
        : tabs.some((tab) => tab.documentKey === legacy?.activeDocumentKey) ? legacy!.activeDocumentKey : tabs[0]?.documentKey ?? null;
    return {
        activeDocumentKey, sidebarOpen: legacy?.sidebarOpen ?? true,
        tabs: tabs.map((tab, tabOrder) => ({...tab, tabOrder})),
    } satisfies PersistedReaderSession;
}

import type {FavoriteDocument} from '../favorites/favoriteModels';
import type {HomeSidebarPage} from '../home/HomeSidebar';
import type {NotesExportSource} from '../library/exportPaperNotes';
import type {Paper} from '../library/libraryModels';
import {paperToPersistedDocument} from '../library/libraryPersistence';
import type {BookmarkDashboard, PersistedAnnotationRecord, PersistedDocument} from '../persistence/persistenceApi';
import type {AppWorkspace} from './appTypes';

export function collectionDemand(workspace: AppWorkspace, sidebar: HomeSidebarPage, searchOpen: boolean) {
    const home = workspace === 'home';
    const notes = home && sidebar === 'notes';
    return {
        files: home || workspace === 'compare' || workspace === 'settings' || searchOpen,
        bookmarks: notes || searchOpen || workspace === 'bookmarks' || (home && sidebar === 'bookmarks'),
        annotations: notes || searchOpen || workspace === 'annotations',
        notes,
    };
}

// Only the current library view is authoritative for managed documents. Native
// history can predate a vault lock or contain an older record for the same key.
export function desktopRecords<T extends {documentKey: string}>(records: T[]): T[] {
    return records.filter(record => !record.documentKey.startsWith('paper:'));
}

export function recentFiles(papers: readonly Paper[] | undefined, recent: PersistedDocument[]) {
    if (!papers) return recent;
    const documents: PersistedDocument[] = [];
    for (const paper of papers) {
        if (!paper.recentHidden) documents.push(paperToPersistedDocument(paper));
    }
    return documents.concat(desktopRecords(recent)).sort((a, b) => (b.lastOpenedAt ?? '').localeCompare(a.lastOpenedAt ?? ''));
}

export function favoriteFiles(papers: readonly Paper[] | undefined, favorites: FavoriteDocument[]) {
    if (!papers) return favorites;
    return [...papers.filter(paper => paper.favorite).map(paperToPersistedDocument), ...desktopRecords(favorites)];
}

export function annotationsForView(papers: readonly Paper[] | undefined, records: PersistedAnnotationRecord[]) {
    if (!papers) return records;
    return [
        ...papers.flatMap(paper => paper.annotations.map(annotation => ({
            ...annotation, documentDisplayName: paper.fileName, documentPath: null, documentMissing: false,
        }))),
        ...records,
    ];
}

export function bookmarksForView(papers: readonly Paper[] | undefined, dashboard: BookmarkDashboard | null) {
    if (!papers) return dashboard;
    const groups = [...(dashboard?.groups ?? [])];
    for (const paper of papers) {
        if (!paper.bookmarks.length) continue;
        groups.push({
            document: paperToPersistedDocument(paper),
            bookmarkCount: paper.bookmarks.length,
            bookmarks: paper.bookmarks,
        });
    }
    return {groups, totalBookmarks: groups.reduce((total, group) => total + group.bookmarkCount, 0)};
}

export function notesExportSources(
    papers: readonly Paper[], annotations: PersistedAnnotationRecord[], bookmarks: BookmarkDashboard | null,
) {
    const sources = new Map<string, NotesExportSource>();
    for (const paper of papers) {
        const documentKey = `paper:${paper.id}`;
        sources.set(documentKey, {
            documentKey,
            displayName: paper.metadata.title || paper.fileName,
            detail: paper.metadata.title ? paper.fileName : null,
        });
    }
    for (const annotation of annotations) {
        if (!sources.has(annotation.documentKey)) sources.set(annotation.documentKey, {
            documentKey: annotation.documentKey,
            displayName: annotation.documentDisplayName || annotation.documentPath || annotation.documentKey,
            detail: annotation.documentPath,
        });
    }
    for (const {document} of bookmarks?.groups ?? []) {
        if (!sources.has(document.documentKey)) sources.set(document.documentKey, {
            documentKey: document.documentKey,
            displayName: document.displayName || document.path || document.documentKey,
            detail: document.path,
        });
    }
    return [...sources.values()];
}

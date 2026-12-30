import type {DocumentSession} from '../documents/documentModels';
import type {PersistedDocument, PersistedSessionTab} from '../persistence/persistenceApi';

export function mapSessionToPersistedDocument(
    session: DocumentSession,
    previousDocument?: PersistedDocument | null,
): PersistedDocument {
    return {
        documentKey: session.documentKey,
        path: session.source.kind === 'desktop-path' ? session.source.path : null,
        displayName: session.title,
        fileSize:
            session.source.kind === 'browser-file'
                ? session.source.file.size
                : previousDocument?.fileSize ?? null,
        modifiedAt:
            session.source.kind === 'browser-file'
                ? new Date(session.source.file.lastModified).toISOString()
                : previousDocument?.modifiedAt ?? null,
        pageCount: session.totalPages,
        lastPage: session.page,
        progress: session.progress,
        missing: false,
        lastOpenedAt: previousDocument?.lastOpenedAt ?? null,
        tagIds: previousDocument?.tagIds ?? [],
    };
}

export function upsertRecentDocument(
    documents: PersistedDocument[],
    document: PersistedDocument,
): PersistedDocument[] {
    const existingIndex = documents.findIndex(
        (candidate) => candidate.documentKey === document.documentKey,
    );

    if (existingIndex === -1) {
        return [document, ...documents];
    }

    return [
        document,
        ...documents.slice(0, existingIndex),
        ...documents.slice(existingIndex + 1),
    ];
}

export function mergeRecentDocuments(
    current: PersistedDocument[],
    restored: PersistedDocument[],
): PersistedDocument[] {
    if (restored.length === 0) return current;
    // A sequence of front insertions puts the last occurrence first. Build
    // that ordering once, then append the untouched part of the current list.
    const replaced = new Set<string>();
    const merged: PersistedDocument[] = [];
    for (let index = restored.length - 1; index >= 0; --index) {
        const document = restored[index];
        if (replaced.has(document.documentKey)) continue;
        replaced.add(document.documentKey);
        merged.push(document);
    }
    for (const document of current) {
        if (!replaced.delete(document.documentKey)) merged.push(document);
    }
    return merged;
}

export function mapSessionsToPersistedTabs(sessions: DocumentSession[]): PersistedSessionTab[] {
    return sessions
        .filter((session) => session.source.kind === 'desktop-path' || session.source.kind === 'library')
        .map((session, tabOrder) => ({
            documentKey: session.documentKey,
            tabOrder,
            page: session.page,
            zoom: session.zoom,
            history: session.history,
        }));
}

export function countRestorablePersistedTabs(tabs: PersistedSessionTab[]): number {
    return tabs.filter((tab) => tab.documentKey.startsWith('desktop:') || tab.documentKey.startsWith('paper:')).length;
}

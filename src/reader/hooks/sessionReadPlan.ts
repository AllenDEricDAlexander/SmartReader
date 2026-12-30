import type {DocumentState} from '../../documents/documentModels';
import {paperIdFromDocumentKey} from '../../library/libraryModels';
import type {LibraryService} from '../../library/libraryService';
import {paperToPersistedDocument} from '../../library/readerSessionPersistence';
import type {PersistedDocument, PersistedReaderSession} from '../../persistence/persistenceApi';

/** Join only the saved tabs. An older native paper row is never a fallback for
 * an unavailable managed paper. Tab order is independent of the recent list. */
export function documentsForRestore(
    recent: readonly PersistedDocument[], session: PersistedReaderSession,
    library?: LibraryService, access = library?.captureAccess(),
) {
    const byKey = new Map(recent.map(document => [document.documentKey, document]));
    const seen = new Set<string>();
    const result: PersistedDocument[] = [];
    for (const {documentKey} of [...session.tabs].sort((a, b) => a.tabOrder - b.tabOrder)) {
        if (seen.has(documentKey)) continue;
        seen.add(documentKey);
        const id = paperIdFromDocumentKey(documentKey);
        if (library && id !== null) {
            if (access === undefined || !library.canAccess(id, access)) continue;
            const paper = library.getPaper(id);
            if (paper && !paper.recentHidden) result.push(paperToPersistedDocument(paper));
        } else {
            const document = byKey.get(documentKey);
            if (document) result.push(document);
        }
    }
    return result;
}

/** Prioritize the visible PDF without changing tab order or reading several large files at once. */
export function sessionReadPlan({sessions, activeSessionId}: DocumentState) {
    const active = sessions.findIndex(session => session.id === activeSessionId);
    if (active <= 0) return sessions;
    return [sessions[active], ...sessions.slice(0, active), ...sessions.slice(active + 1)];
}

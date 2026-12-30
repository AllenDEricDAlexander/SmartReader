import {type Dispatch, type SetStateAction, useCallback, useEffect, useLayoutEffect, useRef} from 'react';
import {BlobUrlCache} from '../../cache/blobUrlCache';
import {publishSessionPdf} from '../../cache/pdfResources';
import {PdfByteCache} from '../../cache/pdfByteCache';
import type {DocumentSession, DocumentState} from '../../documents/documentModels';
import {
    markSessionError,
    restoreDocumentSessions,
} from '../../documents/documentSessionStore';
import type {PersistedDocument, PersistedReaderSession, PersistenceApi} from '../../persistence/persistenceApi';
import type {ReaderPreferences} from '../../preferences/preferencesModels';
import type {TauriBridge} from '../../platform/tauriBridge';
import type {ViewerSource} from '../../viewer/viewerTypes';
import type {LibraryService} from '../../library/libraryService';
import {documentsForRestore, sessionReadPlan} from './sessionReadPlan';

type UseSessionRestoreInput = {
    bridge: TauriBridge;
    blobUrlCache: BlobUrlCache;
    loadDocumentDecorations(documentKey: string): Promise<void>;
    pdfByteCache: PdfByteCache;
    persistence: Pick<PersistenceApi, 'loadReaderSession' | 'listRecentDocuments'>;
    library?: LibraryService;
    preferences: ReaderPreferences;
    preferencesLoaded: boolean;
    openTabs?: readonly DocumentSession[];
    onError?(message: string): void;
    onStoredSession?(session: PersistedReaderSession | null): void;
    setDocuments: Dispatch<SetStateAction<DocumentState>>;
    setRecentDocuments: Dispatch<SetStateAction<PersistedDocument[]>>;
    setSidebarOpen: Dispatch<SetStateAction<boolean>>;
    setViewerSource: Dispatch<SetStateAction<ViewerSource | null>>;
};

export function useSessionRestore({
    bridge, blobUrlCache, loadDocumentDecorations, pdfByteCache, persistence, library,
    preferences, preferencesLoaded, onStoredSession, openTabs, onError,
    setDocuments, setRecentDocuments, setSidebarOpen, setViewerSource,
}: UseSessionRestoreInput) {
    const restoredRef = useRef(false);
    const sequence = useRef(0);
    const openedManually = useRef(false);
    const queued = useRef(new Set<DocumentSession['source']>());

    // Retire work by source identity. Closing and reopening a path yields a
    // different source even though both tabs have the same persistent ID.
    useLayoutEffect(() => {
        if (!openTabs) return;
        openedManually.current ||= openTabs.some(tab => !tab.restored);
        if (!queued.current.size) return;
        const live = new Set(openTabs.map(tab => tab.source));
        for (const source of queued.current) if (!live.has(source)) queued.current.delete(source);
    }, [openTabs]);
    useLayoutEffect(() => () => {
        sequence.current++;
        queued.current.clear();
    }, []);

    const publishRestoredBytes = useCallback((session: DocumentSession, bytes: Uint8Array, canRestore: () => boolean) => {
        setDocuments((current) => {
            if (!canRestore()) return current;
            const live = current.sessions.find((item) => item.id === session.id && item.source === session.source);
            if (!live) return current;

            // State updaters can replay. Reuse the URL, and never replace a newer open's bytes.
            let url = blobUrlCache.getForSession(live.id);
            if (!url) {
                url = publishSessionPdf(live, bytes, blobUrlCache, pdfByteCache);
            }
            if (current.activeSessionId === live.id) {
                const source: ViewerSource = {sessionId: live.id, url, restore: {page: live.page, zoom: live.zoom}};
                setViewerSource((previous) => canRestore() ? source : previous);
            }
            return current;
        });
    }, [blobUrlCache, pdfByteCache, setDocuments, setViewerSource]);
    const restoreSession = useCallback(
        async (cancelled: () => boolean = () => false, force = false) => {
            const request = ++sequence.current;
            const isCancelled = () => request !== sequence.current || cancelled();
            const access = library?.captureAccess();
            const shouldRestore = force || preferences.sessionRestoreEnabled;
            // One session lookup feeds both the sidebar count and the read
            // plan. Resolve errors separately so recent files stay usable.
            const stored = shouldRestore || onStoredSession
                ? persistence.loadReaderSession().then(session => ({session}), () => null)
                : Promise.resolve({session: null});
            const recent = await persistence.listRecentDocuments();
            if (isCancelled()) return;
            setRecentDocuments(recent);

            const result = await stored;
            if (isCancelled()) return;
            if (!result) {
                if (shouldRestore) throw new Error('无法读取上次会话。');
                return;
            }
            const {session} = result;
            onStoredSession?.(session);
            if (!shouldRestore || !session || (!force && openedManually.current)) return;
            const candidates = documentsForRestore(recent, session, library, access);
            const scoped = scopeRestoredSession(candidates, session, preferences.restoreScope);
            const state = restoreDocumentSessions(candidates, scoped);
            if (!state.sessions.length) return;

            queued.current = new Set(state.sessions.map(tab => tab.source));
            setDocuments(state);
            setSidebarOpen(state.sidebarOpen);
            for (const tab of sessionReadPlan(state)) {
                if (isCancelled()) return;
                const {source} = tab;
                if (!queued.current.delete(source) || source.kind === 'browser-file') continue;
                const canRestore = () => !isCancelled() && (source.kind !== 'library'
                    || (access !== undefined && library?.canAccess(source.paperId, access) === true));
                if (!canRestore()) continue;
                void loadDocumentDecorations(tab.documentKey).catch(() => {
                    if (canRestore()) onError?.('书签或批注读取失败，请重新打开文献。');
                });
                try {
                    const bytes = source.kind === 'library'
                        ? await library!.readPdf(source.paperId)
                        : (await bridge.readDesktopPdf(source.path)).bytes;
                    if (canRestore()) publishRestoredBytes(tab, bytes, canRestore);
                } catch (error) {
                    if (!canRestore()) continue;
                    setDocuments(current => canRestore() && current.sessions.some(item => item.source === source)
                        ? markSessionError(current, tab.id, error instanceof Error ? error.message : String(error))
                        : current);
                }
            }
        },
        [
            bridge, library, loadDocumentDecorations, onError, onStoredSession, persistence,
            preferences.restoreScope, preferences.sessionRestoreEnabled, publishRestoredBytes,
            setDocuments, setRecentDocuments, setSidebarOpen,
        ],
    );

    useEffect(() => {
        if (!preferencesLoaded || restoredRef.current) {
            return;
        }

        let cancelled = false;
        let completed = false;
        restoredRef.current = true;

        // Let StrictMode discard the first mount before any persistence request starts.
        void Promise.resolve().then(() => cancelled ? undefined : restoreSession(() => cancelled)).catch(() => {
            if (!cancelled) onError?.('无法读取上次会话，请在会话恢复中重试。');
        }).finally(() => {
            completed = true;
        });

        return () => {
            cancelled = true;
            if (!completed) restoredRef.current = false;
        };
    }, [preferencesLoaded, restoreSession, onError]);

    return {restoreSession};
}

function scopeRestoredSession(
    documents: PersistedDocument[],
    restoredSession: PersistedReaderSession | null,
    restoreScope: ReaderPreferences['restoreScope'],
): PersistedReaderSession | null {
    if (!restoredSession || restoreScope === 'all') {
        return restoredSession;
    }

    const restorableDocumentKeys = new Set(
        documents
            .filter((document) => document.path || document.documentKey.startsWith('paper:'))
            .map((document) => document.documentKey),
    );
    const tabsByDocumentKey = new Map(
        restoredSession.tabs.map((tab) => [tab.documentKey, tab]),
    );
    const activeDocumentKey =
        restoredSession.activeDocumentKey &&
        tabsByDocumentKey.has(restoredSession.activeDocumentKey) &&
        restorableDocumentKeys.has(restoredSession.activeDocumentKey)
            ? restoredSession.activeDocumentKey
            : restoredSession.tabs.find((tab) => restorableDocumentKeys.has(tab.documentKey))
            ?.documentKey ?? null;

    if (!activeDocumentKey) {
        return {
            ...restoredSession,
            activeDocumentKey: null,
            tabs: [],
        };
    }

    return {
        ...restoredSession,
        activeDocumentKey,
        tabs: [tabsByDocumentKey.get(activeDocumentKey)!],
    };
}

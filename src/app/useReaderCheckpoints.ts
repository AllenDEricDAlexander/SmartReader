import {type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {DocumentState} from '../documents/documentModels';
import {errorMessage} from '../library/libraryService';
import {createDebouncedFlush, type DebouncedFlush} from '../persistence/debounce';
import type {PersistedDocument, PersistedReaderSession, PersistenceApi} from '../persistence/persistenceApi';
import {countRestorablePersistedTabs, mapSessionsToPersistedTabs, upsertRecentDocument} from './readerAppMappers';

type CheckpointInput = {
    persistence: Pick<PersistenceApi, 'saveReaderSession' | 'saveDocument'>;
    documents: DocumentState;
    activeDocumentKey?: string;
    sidebarOpen: boolean;
    managed: boolean;
    setRecentDocuments: Dispatch<SetStateAction<PersistedDocument[]>>;
    onError(message: string): void;
};

const writeDelayMs = 250;

/** Own the session writer and the pending per-document writers together so a
 * lock invalidates both queues before any later flush can submit their data. */
export function useReaderCheckpoints({
    persistence, documents, activeDocumentKey, sidebarOpen, managed, setRecentDocuments, onError,
}: CheckpointInput) {
    const [sessionRestoreCount, setSessionRestoreCount] = useState(0);
    const hadSessions = useRef(false);
    const pending = useMemo(() => new Map<string, DebouncedFlush<PersistedDocument>>(), [persistence]);
    const saveDocument = useCallback(async (document: PersistedDocument) => {
        try {
            await persistence.saveDocument(document);
        } catch (error) {
            onError(errorMessage(error));
        }
    }, [onError, persistence]);
    const sessionWriter = useMemo(() => createDebouncedFlush<PersistedReaderSession>(async session => {
        try {
            await persistence.saveReaderSession(session);
        } catch (error) {
            onError(errorMessage(error));
        }
    }, writeDelayMs), [onError, persistence]);

    const onStoredSession = useCallback((session: PersistedReaderSession | null) => {
        if (!hadSessions.current) setSessionRestoreCount(session ? countRestorablePersistedTabs(session.tabs) : 0);
    }, []);

    useEffect(() => {
        if (!documents.sessions.length && !hadSessions.current) return;
        hadSessions.current = true;
        const tabs = mapSessionsToPersistedTabs(documents.sessions);
        setSessionRestoreCount(tabs.length);
        sessionWriter.schedule({activeDocumentKey: activeDocumentKey ?? null, sidebarOpen, tabs});
    }, [documents.sessions, activeDocumentKey, sidebarOpen, sessionWriter]);

    useEffect(() => {
        const flush = () => {
            void sessionWriter.flushNow();
            for (const writer of pending.values()) void writer.flushNow();
        };
        window.addEventListener('beforeunload', flush);
        return () => {
            window.removeEventListener('beforeunload', flush);
            sessionWriter.cancel();
            for (const writer of pending.values()) writer.cancel();
            pending.clear();
        };
    }, [pending, sessionWriter]);

    const discardLocked = useCallback((keys: ReadonlySet<string>) => {
        sessionWriter.cancel();
        for (const key of keys) {
            pending.get(key)?.cancel();
            pending.delete(key);
        }
    }, [pending, sessionWriter]);

    const updateLocalHistory = useCallback((document: PersistedDocument) => {
        if (managed && document.documentKey.startsWith('paper:')) return;
        setRecentDocuments(current => upsertRecentDocument(current, document));
    }, [managed, setRecentDocuments]);
    const handleDocumentOpened = useCallback((document: PersistedDocument) => {
        updateLocalHistory(document);
        void saveDocument(document);
    }, [saveDocument, updateLocalHistory]);
    const scheduleProgress = useCallback((document: PersistedDocument) => {
        updateLocalHistory(document);
        const key = document.documentKey;
        let writer = pending.get(key);
        if (!writer) {
            writer = createDebouncedFlush<PersistedDocument>(record => {
                pending.delete(key);
                return saveDocument(record);
            }, writeDelayMs);
            pending.set(key, writer);
        }
        writer.schedule(document);
    }, [pending, saveDocument, updateLocalHistory]);

    return {sessionRestoreCount, onStoredSession, discardLocked, handleDocumentOpened, scheduleProgress};
}

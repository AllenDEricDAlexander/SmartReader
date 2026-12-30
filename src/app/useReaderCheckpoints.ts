import {type Dispatch, type SetStateAction, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import type {DocumentState} from '../documents/documentModels';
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

/** The newest checkpoint survives a failed write. Unlike the ordinary debounce,
 * flushing a checkpoint also waits for a write already started by its timer. */
function createCheckpointWriter<T>(write: (value: T) => Promise<void>, onError: () => void, onIdle?: () => void) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest: {value: T} | undefined;
    let writing: Promise<void> | undefined;

    function clearTimer() {
        clearTimeout(timer);
        timer = undefined;
    }

    async function flushNow() {
        clearTimer();
        while (latest || writing) {
            if (!writing && latest) {
                const submitted = latest;
                const operation = (async () => {
                    try {
                        await write(submitted.value);
                        if (latest === submitted) latest = undefined;
                    } catch (error) {
                        onError();
                        throw error;
                    }
                })();
                writing = operation;
                const finished = () => { writing = undefined; };
                void operation.then(finished, finished);
            }
            await writing;
        }
        onIdle?.();
    }

    return {
        schedule(value: T) {
            latest = {value};
            clearTimer();
            timer = setTimeout(() => {
                void flushNow().catch(() => undefined); // The workbench receives the write error above.
            }, writeDelayMs);
        },
        flushNow,
        cancel() {
            clearTimer();
            latest = undefined;
        },
    };
}

type DocumentWriter = ReturnType<typeof createCheckpointWriter<PersistedDocument>>;

/** Own the session writer and the pending per-document writers together so a
 * lock invalidates both queues before any later flush can submit their data. */
export function useReaderCheckpoints({
    persistence, documents, activeDocumentKey, sidebarOpen, managed, setRecentDocuments, onError,
}: CheckpointInput) {
    const [sessionRestoreCount, setSessionRestoreCount] = useState(0);
    const hadSessions = useRef(false);
    const pending = useMemo(() => new Map<string, DocumentWriter>(), [persistence]);
    const sessionWriter = useMemo(() => createCheckpointWriter<PersistedReaderSession>(
        session => persistence.saveReaderSession(session), () => onError('阅读会话保存失败，请重试。'),
    ), [onError, persistence]);

    const onStoredSession = useCallback((session: PersistedReaderSession | null) => {
        if (!hadSessions.current) setSessionRestoreCount(session ? countRestorablePersistedTabs(session.tabs) : 0);
    }, []);

    useLayoutEffect(() => {
        if (!documents.sessions.length && !hadSessions.current) return;
        hadSessions.current = true;
        const tabs = mapSessionsToPersistedTabs(documents.sessions);
        setSessionRestoreCount(tabs.length);
        sessionWriter.schedule({activeDocumentKey: activeDocumentKey ?? null, sidebarOpen, tabs});
    }, [documents.sessions, activeDocumentKey, sidebarOpen, sessionWriter]);

    const flushCheckpoints = useCallback(async () => {
        do {
            await Promise.all([...pending.values()].map(writer => writer.flushNow()));
            await sessionWriter.flushNow();
        } while (pending.size);
    }, [pending, sessionWriter]);

    useEffect(() => {
        const flush = () => {
            void sessionWriter.flushNow().catch(() => undefined);
            for (const writer of pending.values()) void writer.flushNow().catch(() => undefined);
        };
        window.addEventListener('beforeunload', flush);
        return () => {
            window.removeEventListener('beforeunload', flush);
            sessionWriter.cancel();
            for (const writer of pending.values()) writer.cancel();
            pending.clear();
        };
    }, [pending, sessionWriter]);

    const discardProgress = useCallback((keys?: ReadonlySet<string>) => {
        for (const [key, writer] of pending) {
            if (!keys || keys.has(key)) {
                writer.cancel();
                pending.delete(key);
            }
        }
    }, [pending]);
    const discardLocked = useCallback((keys: ReadonlySet<string>) => {
        sessionWriter.cancel();
        discardProgress(keys);
    }, [discardProgress, sessionWriter]);

    const updateLocalHistory = useCallback((document: PersistedDocument) => {
        if (managed && document.documentKey.startsWith('paper:')) return;
        setRecentDocuments(current => upsertRecentDocument(current, document));
    }, [managed, setRecentDocuments]);
    const queueDocument = useCallback((document: PersistedDocument) => {
        updateLocalHistory(document);
        const key = document.documentKey;
        let writer = pending.get(key);
        if (!writer) {
            const created = createCheckpointWriter<PersistedDocument>(
                record => persistence.saveDocument(record),
                () => onError('阅读进度保存失败，请重试。'),
                () => { if (pending.get(key) === created) pending.delete(key); },
            );
            pending.set(key, created);
            writer = created;
        }
        writer.schedule(document);
        return writer;
    }, [pending, persistence, onError, updateLocalHistory]);
    const handleDocumentOpened = useCallback((document: PersistedDocument) => {
        void queueDocument(document).flushNow().catch(() => undefined);
    }, [queueDocument]);
    const scheduleProgress = useCallback((document: PersistedDocument) => {
        queueDocument(document);
    }, [queueDocument]);

    return {sessionRestoreCount, onStoredSession, discardProgress, discardLocked, handleDocumentOpened, scheduleProgress, flushCheckpoints};
}

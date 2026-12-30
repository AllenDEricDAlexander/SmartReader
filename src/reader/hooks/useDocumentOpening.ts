import {type Dispatch, type SetStateAction, useCallback, useEffect, useLayoutEffect, useRef} from 'react';
import {BlobUrlCache} from '../../cache/blobUrlCache';
import {publishSessionPdf} from '../../cache/pdfResources';
import {PdfByteCache} from '../../cache/pdfByteCache';
import type {DocumentState} from '../../documents/documentModels';
import {addDocumentSession, createSessionId, markSessionError, updateSessionProgress,} from '../../documents/documentSessionStore';
import {fileToBrowserSource} from '../../platform/browserFilePicker';
import {getPdfFilesFromDrop} from '../../platform/dropZone';
import {type FileSource, getDocumentKey, getFileSourceName} from '../../platform/fileSource';
import {listenForOpenWith} from '../../platform/openWithEvents';
import type {PersistedDocument, PersistenceApi,} from '../../persistence/persistenceApi';
import type {TauriBridge} from '../../platform/tauriBridge';
import type {ViewerSource} from '../../viewer/viewerTypes';
import type {LibraryService} from '../../library/libraryService';
import {errorMessage} from '../../library/libraryService';
import {pushHardNavigation} from '../../documents/readingHistory';

type UseDocumentOpeningInput = {
    blobUrlCache: BlobUrlCache;
    bridge: TauriBridge;
    documents: DocumentState;
    loadDocumentDecorations(documentKey: string): Promise<void>;
    onDocumentOpened(document: PersistedDocument): void;
    onDocumentSessionActivated(documentKey: string): void;
    pdfByteCache: PdfByteCache;
    persistence: PersistenceApi;
    library?: LibraryService;
    onError?(message: string): void;
    setDocuments: Dispatch<SetStateAction<DocumentState>>;
    setRecentDocuments: Dispatch<SetStateAction<PersistedDocument[]>>;
    setViewerSource: Dispatch<SetStateAction<ViewerSource | null>>;
};

type OpenMetadata = {
    fileSize?: number | null;
    modifiedAt?: string | null;
    page?: number;
    zoom?: number;
    pageCount?: number;
    accessToken?: number;
    navigate?: boolean;
    tagIds?: number[];
};

export function useDocumentOpening({
                                       blobUrlCache,
                                       bridge,
                                       documents,
                                       loadDocumentDecorations,
                                       onDocumentOpened,
                                       onDocumentSessionActivated,
                                       pdfByteCache,
                                       persistence,
                                       library,
                                       onError,
                                       setDocuments,
                                       setRecentDocuments,
                                       setViewerSource,
                                   }: UseDocumentOpeningInput) {
    const documentsRef = useRef(documents);
    const mounted = useRef(false);
    useLayoutEffect(() => {
        mounted.current = true;
        documentsRef.current = documents;
        return () => { mounted.current = false; };
    }, [documents]);
    const activateBytes = useCallback(
        (source: FileSource, bytes: Uint8Array, metadata: OpenMetadata = {}) => {
            const accessible = () => source.kind !== 'library' || library?.canAccess(source.paperId, metadata.accessToken ?? -1);
            if (!mounted.current || !accessible()) return;
            const documentKey = getDocumentKey(source);
            const existing = documentsRef.current.sessions.find(session => session.documentKey === documentKey);
            const sessionId = existing?.id ?? createSessionId(documentKey);
            // React may replay state updaters. Own the Blob, byte snapshot and
            // decorations once per successful open, outside the state transition.
            const url = publishSessionPdf({id: sessionId, documentKey}, bytes, blobUrlCache, pdfByteCache);
            const progress = metadata.page && metadata.pageCount
                ? Math.min(1, Math.max(0, metadata.page / metadata.pageCount)) : 0;
            if (source.kind === 'desktop-path' || source.kind === 'library') {
                onDocumentOpened({
                    documentKey,
                    path: source.kind === 'desktop-path' ? source.path : null,
                    displayName: getFileSourceName(source),
                    fileSize: metadata.fileSize ?? null,
                    modifiedAt: metadata.modifiedAt ?? null,
                    pageCount: metadata.pageCount ?? null,
                    lastPage: metadata.page ?? 1,
                    progress,
                    missing: false,
                    lastOpenedAt: source.kind === 'desktop-path' && metadata.page ? new Date().toISOString() : null,
                    tagIds: metadata.tagIds ?? [],
                });
            }

            setDocuments(current => {
                if (!accessible() || blobUrlCache.getForSession(sessionId) !== url) return current;
                const next = addDocumentSession(current, source);
                const page = metadata.page;
                if (page === undefined) return next;
                return {
                    ...next,
                    sessions: next.sessions.map(session => session.id !== sessionId ? session : {
                        ...session, page, progress, zoom: metadata.zoom ?? session.zoom,
                        totalPages: metadata.pageCount ?? session.totalPages,
                        history: metadata.navigate && existing ? pushHardNavigation(session.history, page)
                            : {...session.history, currentPage: page},
                    }),
                };
            });
            const restore = {page: metadata.page ?? existing?.page ?? 1, zoom: metadata.zoom ?? existing?.zoom ?? 1};
            setViewerSource(previous => accessible() && blobUrlCache.getForSession(sessionId) === url
                ? {sessionId, url, restore} : previous);
            void loadDocumentDecorations(documentKey).catch(error => onError?.(errorMessage(error)));
            onDocumentSessionActivated(documentKey);
        },
        [
            blobUrlCache,
            library,
            onError,
            loadDocumentDecorations,
            onDocumentOpened,
            onDocumentSessionActivated,
            pdfByteCache,
            setDocuments,
            setViewerSource,
        ],
    );

    const openLibraryPaper = useCallback(async (id: string, page?: number) => {
        if (!library) throw new Error('文献库仅在桌面客户端可用。');
        await library.initialize();
        const paper = library.getPaper(id);
        if (!paper) throw new Error('请先解锁文献所在的文件夹。');
        const token = library.captureAccess();
        const bytes = await library.readPdf(id);
        if (!library.canAccess(id, token)) throw new Error('文献已锁定，请重新打开。');
        const existing = documentsRef.current.sessions.find((session) => session.documentKey === `paper:${id}`);
        const targetPage = Math.max(1, Math.min(page ?? existing?.page ?? paper.lastPage, paper.pageCount || Infinity));
        await library.recordReading(id, 0, targetPage, existing?.zoom ?? paper.zoom);
        if (!library.canAccess(id, token)) throw new Error('文献已锁定，请重新打开。');
        activateBytes({kind: 'library', paperId: id, name: paper.fileName}, bytes, {
            fileSize: paper.fileSize, page: targetPage, zoom: existing?.zoom ?? paper.zoom,
            pageCount: paper.pageCount, accessToken: token, navigate: page !== undefined,
        });
    }, [activateBytes, library]);

    const openBytes = useCallback(async (source: FileSource, bytes: Uint8Array, metadata: OpenMetadata = {}) => {
        if (library && source.kind !== 'library') {
            if (source.kind === 'desktop-path') {
                const key = getDocumentKey(source);
                const existing = persistence.getDocument ? await persistence.getDocument(key)
                    : (await persistence.listRecentDocuments()).find((document) => document.documentKey === key);
                if (existing) {
                    activateBytes(source, bytes, {
                        ...metadata,
                        page: existing.lastPage,
                        pageCount: existing.pageCount ?? undefined,
                        tagIds: existing.tagIds
                    });
                    return;
                }
            }
            const paper = await library.importPdf(bytes, getFileSourceName(source),
                source.kind === 'desktop-path' ? {sourcePath: source.path} : undefined);
            await openLibraryPaper(paper.id);
        } else {
            activateBytes(source, bytes, metadata);
        }
    }, [activateBytes, library, openLibraryPaper, persistence]);

    const openDesktopPath = useCallback(
        async (path: string, previous?: PersistedDocument) => {
            const opened = await bridge.readDesktopPdf(path);
            const resume = previous?.documentKey === getDocumentKey(opened.source) ? previous : undefined;
            await openBytes(opened.source, opened.bytes, {
                fileSize: opened.fileSize,
                modifiedAt: opened.modifiedAt,
                page: resume?.lastPage,
                pageCount: resume?.pageCount ?? undefined,
                tagIds: resume?.tagIds,
            });
        },
        [bridge, openBytes],
    );

    const openPdf = useCallback(async () => {
        try {
            const opened = await bridge.openNativePdf();

            if (!opened) {
                return false;
            }

            await openBytes(opened.source, opened.bytes, {
                fileSize: opened.fileSize,
                modifiedAt: opened.modifiedAt,
            });
            return true;
        } catch (error) {
            if (!library) throw error;
            onError?.(errorMessage(error));
            return false;
        }
    }, [bridge, openBytes, onError, library]);

    // Retrying is a refresh of an existing tab. Never create a tab, select
    // another tab, or overwrite a newer open after the read has started.
    const reopenDesktopSession = useCallback(
        async (sessionId: string) => {
            const session = documentsRef.current.sessions.find(candidate => candidate.id === sessionId);
            if (!session || session.source.kind === 'browser-file') return;
            const {source} = session;
            const access = library?.captureAccess();
            const stillAccessible = () => mounted.current && (source.kind !== 'library'
                || (access !== undefined && library?.canAccess(source.paperId, access)));
            if (!stillAccessible()) return;
            try {
                const bytes = source.kind === 'library'
                    ? await library!.readPdf(source.paperId)
                    : (await bridge.readDesktopPdf(source.path)).bytes;
                const latest = documentsRef.current;
                const live = latest.sessions.find(item => item.source === source);
                if (!stillAccessible() || !live) return;
                const url = publishSessionPdf(live, bytes, blobUrlCache, pdfByteCache);
                if (latest.activeSessionId === live.id) {
                    setViewerSource({sessionId: live.id, url, restore: {page: live.page, zoom: live.zoom}});
                }
                setDocuments(current => {
                    const target = current.sessions.find(item => item.source === source);
                    return stillAccessible() && target && blobUrlCache.getForSession(target.id) === url
                        ? updateSessionProgress(current, target.id, {
                            page: target.page, totalPages: target.totalPages, zoom: target.zoom,
                        }) : current;
                });
            } catch (error) {
                if (!stillAccessible()) return;
                setDocuments(current => stillAccessible() && current.sessions.some(item => item.source === source)
                    ? markSessionError(current, session.id, errorMessage(error)) : current);
            }
        },
        [blobUrlCache, bridge, library, pdfByteCache, setDocuments, setViewerSource],
    );

    const reopenRecentDocument = useCallback(
        async (document: PersistedDocument) => {
            if (document.documentKey.startsWith('paper:')) {
                try {
                    await openLibraryPaper(document.documentKey.slice('paper:'.length));
                    return true;
                } catch (error) {
                    onError?.(errorMessage(error));
                    return false;
                }
            }
            if (!document.path) {
                return false;
            }

            try {
                await openDesktopPath(document.path, document);
                return true;
            } catch {
                setRecentDocuments((current) =>
                    current.map((item) =>
                        item.documentKey === document.documentKey ? {...item, missing: true} : item,
                    ),
                );
                return false;
            }
        },
        [openDesktopPath, openLibraryPaper, onError, setRecentDocuments],
    );

    useEffect(() => {
        let disposed = false;
        let disposeListener: (() => void) | null = null;

        listenForOpenWith((paths) => {
            void (async () => {
                for (const path of paths) {
                    try {
                        await openDesktopPath(path);
                    } catch (error) {
                        onError?.(errorMessage(error));
                    }
                }
            })();
        }).then((dispose) => {
            if (disposed) {
                dispose();
            } else {
                disposeListener = dispose;
            }
        });

        return () => {
            disposed = true;
            disposeListener?.();
        };
    }, [openDesktopPath, onError]);

    const handleDrop = useCallback(
        async (event: React.DragEvent<HTMLElement>) => {
            event.preventDefault();
            for (const file of getPdfFilesFromDrop(event.dataTransfer.files)) {
                try {
                    await openBytes(fileToBrowserSource(file), new Uint8Array(await file.arrayBuffer()), {
                        fileSize: file.size, modifiedAt: new Date(file.lastModified).toISOString(),
                    });
                } catch (error) {
                    onError?.(errorMessage(error));
                }
            }
        },
        [openBytes, onError],
    );

    const handleBrowserFileChange = useCallback(
        async (event: React.ChangeEvent<HTMLInputElement>) => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = '';
            for (const file of files) {
                try {
                    await openBytes(fileToBrowserSource(file), new Uint8Array(await file.arrayBuffer()), {
                        fileSize: file.size, modifiedAt: new Date(file.lastModified).toISOString(),
                    });
                } catch (error) {
                    onError?.(errorMessage(error));
                }
            }
        },
        [openBytes, onError],
    );

    return {
        handleBrowserFileChange,
        handleDrop,
        openBytes,
        openLibraryPaper,
        openDesktopPath,
        openPdf,
        reopenDesktopSession,
        reopenRecentDocument,
    };
}

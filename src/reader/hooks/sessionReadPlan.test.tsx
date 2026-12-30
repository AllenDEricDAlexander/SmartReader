import {act, renderHook, waitFor} from '@testing-library/react';
import {type PropsWithChildren, StrictMode, useState} from 'react';
import {afterEach, expect, it, vi} from 'vitest';
import {BlobUrlCache} from '../../cache/blobUrlCache';
import {PdfByteCache} from '../../cache/pdfByteCache';
import {createEmptyDocumentState} from '../../documents/documentSessionStore';
import {libraryUiFixture, paperFixture} from '../../library/libraryUiTestUtils';
import {paperToPersistedDocument} from '../../library/readerSessionPersistence';
import type {PersistedReaderSession} from '../../persistence/persistenceApi';
import {defaultReaderPreferences} from '../../preferences/preferencesStore';
import type {ViewerSource} from '../../viewer/viewerTypes';
import {documentsForRestore} from './sessionReadPlan';
import {useSessionRestore} from './useSessionRestore';

afterEach(() => vi.restoreAllMocks());

function sessionFor(keys: string[]): PersistedReaderSession {
    return {
        activeDocumentKey: keys.at(-1)!, sidebarOpen: true,
        tabs: keys.map((documentKey, tabOrder) => ({
            documentKey, tabOrder, page: tabOrder + 1, zoom: 1.5,
            history: {currentPage: tabOrder + 1, backStack: [], forwardStack: []},
        })),
    };
}

it('uses the saved order even when native history is sorted differently, excluding stale or hidden managed records', async () => {
    const {library} = await libraryUiFixture([paperFixture('a'), {...paperFixture('b'), recentHidden: true}]);
    const old = paperToPersistedDocument(paperFixture('removed'));
    const d = {...old, documentKey: 'desktop:/tmp/d', path: '/tmp/d'};
    const session = sessionFor(['paper:a', d.documentKey, 'paper:b', 'paper:removed', 'paper:a']);
    session.tabs.reverse();
    const result = documentsForRestore([d, old], session, library);
    expect(result.map(document => document.documentKey)).toEqual(['paper:a', d.documentKey]);
    expect(session.tabs[0].tabOrder).toBe(4);
});

it('restores the visible PDF first, shares the session lookup and stops before another read after unmount', async () => {
    const documents = ['a', 'b', 'c'].map(id => ({
        ...paperToPersistedDocument(paperFixture(id)), documentKey: 'desktop:/' + id, path: '/' + id, pageCount: 20,
    }));
    const session = sessionFor(documents.map(document => document.documentKey));
    const persistence = {
        loadReaderSession: vi.fn(async () => session), listRecentDocuments: vi.fn(async () => [...documents].reverse()),
    };
    const waiting: Array<() => void> = [];
    const bridge = {
        openNativePdf: vi.fn(async () => null),
        readDesktopPdf: vi.fn(async (path: string) => {
            await new Promise<void>(resolve => { waiting.push(resolve); });
            return {
                source: {kind: 'desktop-path' as const, path, name: path}, bytes: Uint8Array.of(1),
                fileSize: 1, modifiedAt: null,
            };
        }),
    };
    const onStoredSession = vi.fn();
    const shared = {
        blobUrlCache: new BlobUrlCache(), pdfByteCache: new PdfByteCache(), bridge, persistence,
        loadDocumentDecorations: vi.fn(async () => undefined), preferences: defaultReaderPreferences,
        preferencesLoaded: true, setRecentDocuments: vi.fn(), setSidebarOpen: vi.fn(), onStoredSession,
    };
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:visible');
    const {result, unmount} = renderHook(() => {
        const [state, setDocuments] = useState(createEmptyDocumentState);
        const [source, setViewerSource] = useState<ViewerSource | null>(null);
        useSessionRestore({...shared, setDocuments, setViewerSource});
        return {state, source};
    }, {wrapper: ({children}: PropsWithChildren) => <StrictMode>{children}</StrictMode>});
    await waitFor(() => expect(bridge.readDesktopPdf).toHaveBeenCalledExactlyOnceWith('/c'));
    expect(persistence.loadReaderSession).toHaveBeenCalledOnce();
    expect(persistence.listRecentDocuments).toHaveBeenCalledOnce();
    expect(onStoredSession).toHaveBeenCalledExactlyOnceWith(session);
    expect(result.current.state.sessions.map(item => item.documentKey)).toEqual(documents.map(item => item.documentKey));
    await act(async () => waiting.shift()!());
    expect(bridge.readDesktopPdf.mock.calls).toEqual([['/c'], ['/a']]);
    expect(result.current.source).toMatchObject({restore: {page: 3, zoom: 1.5}, url: 'blob:visible'});
    unmount();
    await act(async () => waiting.shift()!());
    expect(bridge.readDesktopPdf).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledOnce();
    expect(shared.pdfByteCache.get(documents[0].documentKey)).toBeNull();
});

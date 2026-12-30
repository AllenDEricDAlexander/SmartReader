import {describe, expect, it, vi} from 'vitest';
import {createPersistenceApi, type PersistedReaderSession} from '../persistence/persistenceApi';
import {emptyLibrary} from './libraryModels';
import {createLibraryPersistence, paperToPersistedDocument} from './libraryPersistence';
import {LibraryService} from './libraryService';
import type {LibraryStorage} from './libraryStorage';
import {paperFixture} from './libraryUiTestUtils';

function sessionFor(keys: string[]): PersistedReaderSession {
    return {
        activeDocumentKey: keys[0], sidebarOpen: false,
        tabs: keys.map((documentKey, tabOrder) => ({
            documentKey, tabOrder, page: 3 + tabOrder, zoom: 1.2,
            history: {currentPage: 3 + tabOrder, backStack: [], forwardStack: []},
        })),
    };
}

async function setup(size = 2) {
    let data = emptyLibrary();
    const papers = Array.from({length: size}, (_, i) => ({...paperFixture(String(i)), pageCount: 50}));
    data.papers = papers.map(paper => ({kind: 'plain', id: paper.id, paper}));
    let revision = 10;
    const commit = vi.fn<LibraryStorage['commit']>(async (expected, next, blobs) => {
        expect(blobs).toEqual([]);
        expect(expected).toBe(revision);
        data = structuredClone(next);
        return ++revision;
    });
    const library = new LibraryService({
        load: async () => ({revision, data: structuredClone(data)}), commit,
        readFile: async () => { throw new Error('unexpected read'); },
    });
    await library.initialize();
    let legacy: PersistedReaderSession | null = null;
    const base = {
        ...createPersistenceApi(async () => { throw new Error('unexpected IPC'); }),
        loadReaderSession: async () => legacy,
        saveReaderSession: vi.fn(async (session: PersistedReaderSession) => { legacy = structuredClone(session); }),
        clearRecentDocuments: vi.fn(async () => undefined),
    };
    return {
        library, commit, base, api: createLibraryPersistence(base, library),
        papers, keys: papers.map(paper => 'paper:' + paper.id),
    };
}

describe('managed reader checkpoints', () => {
    it('commits all changed public positions and the open tab list once, keeping legacy tabs separate', async () => {
        const {keys, api, library, commit, base} = await setup(32);
        const desktop = 'desktop:/tmp/session.pdf';
        const session = sessionFor([...keys, desktop]);
        await api.saveReaderSession(session);
        expect(commit).toHaveBeenCalledOnce();
        expect(library.getView().snapshot.readerSession).toEqual({
            openPaperIds: keys.map(key => key.substring(6)), activePaperId: '0',
        });
        expect(library.getView().papers.map(paper => [paper.lastPage, paper.zoom]))
            .toEqual(keys.map((_, index) => [3 + index, 1.2]));
        expect(base.saveReaderSession).toHaveBeenCalledWith({
            activeDocumentKey: null, sidebarOpen: false, tabs: [{...session.tabs[32], tabOrder: 0}],
        });
        await api.saveReaderSession(session);
        expect(commit).toHaveBeenCalledOnce();
        const restored = await api.loadReaderSession();
        expect(restored?.activeDocumentKey).toBe(keys[0]);
        expect(restored?.tabs.map(tab => tab.documentKey)).toEqual([desktop, ...keys]);
        const last = library.getPaper('31')!;
        await api.saveDocument(paperToPersistedDocument(last));
        expect(commit).toHaveBeenCalledOnce();
    });

    it('publishes no partial position or tab layout after a failed revision check and accepts a retry', async () => {
        const {keys, api, library, commit, base} = await setup();
        const session = sessionFor(keys);
        const prior = library.getView().snapshot.readerSession;
        commit.mockRejectedValueOnce(new Error('LIBRARY_CONFLICT'));
        await expect(api.saveReaderSession(session)).rejects.toThrow();
        expect(library.getView().snapshot.readerSession).toEqual(prior);
        expect(library.getPaper('0')?.lastPage).toBe(1);
        expect(base.saveReaderSession).not.toHaveBeenCalled();
        await api.saveReaderSession(session);
        expect(library.getPaper('0')?.lastPage).toBe(3);
        expect(commit).toHaveBeenCalledTimes(2);
    });

    it('ignores missing IDs, bounds progress, and takes the final position for duplicated tab keys', async () => {
        const {keys, api, library} = await setup();
        const session = sessionFor(['paper:missing', ...keys, keys[0]]);
        session.tabs[2].page = -3;
        session.tabs[2].zoom = Number.NaN;
        session.tabs[3].page = 300;
        await api.saveReaderSession(session);
        expect(library.getView().snapshot.readerSession).toEqual({openPaperIds: ['0', '1'], activePaperId: null});
        expect(library.getPaper('0')).toMatchObject({lastPage: 50, zoom: 1.2});
        expect(library.getPaper('1')).toMatchObject({lastPage: 1, zoom: 1});
    });

    it('hides all recent managed records in one revision without file writes or needless repeats', async () => {
        const {api, commit, library, base} = await setup(32);
        await api.clearRecentDocuments();
        await api.clearRecentDocuments();
        expect(commit).toHaveBeenCalledOnce();
        expect(base.clearRecentDocuments).toHaveBeenCalledTimes(2);
        expect(library.getView().papers).toHaveLength(32);
        expect(library.getView().papers.every(paper => paper.recentHidden)).toBe(true);
    });
});

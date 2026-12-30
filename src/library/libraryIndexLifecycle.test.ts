import {webcrypto} from 'node:crypto';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {emptyLibrary, emptyMetadata, type LibrarySnapshot, type Paper} from './libraryModels';
import {LibrarySearchIndex} from './librarySearch';
import {LibraryService} from './libraryService';
import type {LibraryStorage} from './libraryStorage';

function paper(id: string, title = 'Confidential cognition'): Paper {
    return {
        id, fileName: `${id}.pdf`, fileSize: 20, addedAt: '', updatedAt: '', metadata: emptyMetadata(title),
        manualFields: [], pages: [{page: 1, text: `${title} evidence.`}, {page: 2, text: 'Memory evidence on another page.'}],
        pageCount: 2, indexStatus: 'ready', indexError: null, aiStatus: 'idle', aiError: null,
        favorite: false, pinned: false, readingSeconds: 0, lastReadAt: null, lastPage: 1, zoom: 1,
        recentHidden: false, annotations: [], bookmarks: [], tagIds: [],
    };
}

function backend() {
    let data: LibrarySnapshot = emptyLibrary();
    const papers = [paper('a'), paper('b', 'Public attention')];
    data.papers = papers.map((value) => ({id: value.id, kind: 'plain', paper: value}));
    let revision = 1;
    const files = new Map(papers.map((value) => [value.id, new TextEncoder().encode(`%PDF-1.7\nsynthetic ${value.id}`)]));
    const storage: LibraryStorage = {
        load: vi.fn(async () => ({revision, data: structuredClone(data)})),
        commit: vi.fn(async (expected, next, writes) => {
            if (expected !== revision) throw new Error('LIBRARY_CONFLICT');
            for (const write of writes) {
                if (write.bytes) files.set(write.id, write.bytes.slice());
                else files.delete(write.id);
            }
            data = structuredClone(next);
            return ++revision;
        }),
        readFile: vi.fn(async (id) => {
            const bytes = files.get(id);
            if (!bytes) throw new Error('LIBRARY_FILE_MISSING');
            return bytes.slice();
        }),
    };
    return {storage, persisted: () => structuredClone(data)};
}

beforeEach(() => vi.stubGlobal('crypto', webcrypto));
afterEach(() => vi.restoreAllMocks());

describe('library read/search index publication lifecycle', () => {
    it('publishes current paper objects while skipping search work for ordinary progress and non-search metadata', async () => {
        const store = backend();
        const library = new LibraryService(store.storage);
        await library.initialize();
        const update = vi.spyOn(LibrarySearchIndex.prototype, 'update');
        const rebuild = vi.spyOn(LibrarySearchIndex.prototype, 'rebuild');
        const before = library.search('cognition');
        await library.recordReading('a', 5, 2, 1.5);
        await library.updatePaper('a', {favorite: true, pinned: true, recentHidden: true, tagIds: [4]});
        await library.savePreferences({previewMode: 'off'});
        const folder = await library.createFolder('Synthetic project');
        await library.renameFolder(folder.id, 'Updated project');
        await library.saveReaderSession({openPaperIds: ['a'], activePaperId: 'a'});
        await library.editMetadata('a', {indexingStatus: 'SCIE'});
        expect(update).not.toHaveBeenCalled();
        expect(rebuild).not.toHaveBeenCalled();
        expect(library.search('cognition')).toEqual(before);
        expect(library.getPaper('a')).toBe(library.getView().papers.find((value) => value.id === 'a'));
        expect(library.getPaper('a')).toMatchObject({lastPage: 2, zoom: 1.5, favorite: true});

        await library.editMetadata('a', {title: 'Updated cognition title'});
        expect(update).toHaveBeenCalledTimes(1);
        expect(update).toHaveBeenLastCalledWith({upsert: [{paper: library.getPaper('a'), bodyChanged: false}], remove: []});
        expect(rebuild).not.toHaveBeenCalled();
        expect(library.search('updated')[0]).toMatchObject({paperId: 'a', page: 1});
    });

    it('does not publish a rejected commit and keeps both indices on the previous version until a delayed commit succeeds', async () => {
        const store = backend();
        const library = new LibraryService(store.storage);
        await library.initialize();
        const original = library.getPaper('a');
        const hits = library.search('confidential');
        const update = vi.spyOn(LibrarySearchIndex.prototype, 'update');
        vi.mocked(store.storage.commit).mockRejectedValueOnce(new Error('synthetic commit rejection'));
        await expect(library.editMetadata('a', {title: 'Uncommitted title'})).rejects.toThrow('synthetic commit rejection');
        expect(library.getPaper('a')).toBe(original);
        expect(library.search('confidential')).toEqual(hits);
        expect(library.search('uncommitted')).toEqual([]);
        expect(update).not.toHaveBeenCalled();

        let release: () => void = () => undefined;
        const barrier = new Promise<void>((resolve) => { release = resolve; });
        const commit = vi.mocked(store.storage.commit).getMockImplementation()!;
        vi.mocked(store.storage.commit).mockImplementationOnce(async (...args) => {
            await barrier;
            return commit(...args);
        });
        const pending = library.editMetadata('a', {title: 'Committed replacement'});
        await vi.waitFor(() => expect(store.storage.commit).toHaveBeenCalledTimes(2));
        expect(library.getPaper('a')).toBe(original);
        expect(library.search('committed')).toEqual([]);
        release();
        await pending;
        expect(library.getPaper('a')?.metadata.title).toBe('Committed replacement');
        expect(library.search('committed')[0]).toMatchObject({paperId: 'a'});
        expect(update).toHaveBeenCalledTimes(1);
    });

    it('removes deleted entries from both indices and restores only the persisted view on reload', async () => {
        const store = backend();
        const library = new LibraryService(store.storage);
        await library.initialize();
        await library.deletePapers(['a']);
        expect(library.getPaper('a')).toBeUndefined();
        expect(library.search('confidential')).toEqual([]);
        expect(library.search('attention')[0]).toMatchObject({paperId: 'b'});
        await library.reload();
        expect(library.getPaper('a')).toBeUndefined();
        expect(library.getPaper('b')).toBe(library.getView().papers[0]);
        expect(library.search('confidential')).toEqual([]);
    });

    it('synchronously clears private reads and postings before notifying lock observers, even while maintenance delays the lock', async () => {
        const store = backend();
        const library = new LibraryService(store.storage);
        await library.initialize();
        const folder = await library.createFolder('Synthetic protected folder');
        await library.categorize(['a'], [folder.id], 'move');
        const vault = await library.encryptFolder(folder.id, 'synthetic test password');
        expect(library.search('confidential')).toHaveLength(1);
        let release: () => void = () => undefined;
        let maintenanceStarted = false;
        const maintenance = library.withStableAccess(async () => {
            maintenanceStarted = true;
            await new Promise<void>((resolve) => { release = resolve; });
        }, ['a']);
        await vi.waitFor(() => expect(maintenanceStarted).toBe(true));
        const onLocked = vi.fn(() => {
            expect(library.getPaper('a')).toBeUndefined();
            expect(library.getView().papers.some((value) => value.id === 'a')).toBe(false);
            expect(library.search('confidential')).toEqual([]);
        });
        library.onLocked(onLocked);
        const lock = library.lockVault(vault.id);
        expect(onLocked).toHaveBeenCalledOnce();
        expect(library.getPaper('a')).toBeUndefined();
        expect(library.search('confidential')).toEqual([]);
        await expect(library.unlockVault(vault.id, 'synthetic test password')).rejects.toThrow('正在锁定');
        release();
        await maintenance;
        await lock;

        const reopened = new LibraryService(store.storage);
        await reopened.initialize();
        expect(reopened.getPaper('a')).toBeUndefined();
        expect(reopened.search('confidential')).toEqual([]);
        await library.unlockVault(vault.id, 'synthetic test password');
        expect(library.getPaper('a')).toBe(library.getView().papers.find((value) => value.id === 'a'));
        expect(library.search('confidential')).toHaveLength(1);
        await library.decryptFolder(vault.id);
        expect(library.getView().snapshot.vaults).toEqual([]);
        expect(library.getPaper('a')?.metadata.title).toBe('Confidential cognition');
        expect(library.search('confidential')).toHaveLength(1);
    });

    it('does not index a late extractor result after lock/unlock invalidates its request', async () => {
        const store = backend();
        const extraction = {metadata: emptyMetadata('Late inaccessible title'), pages: [{page: 1, text: 'Late inaccessible content'}], pageCount: 1};
        let finish: (value: typeof extraction) => void = () => undefined;
        const extract = vi.fn(() => new Promise<typeof extraction>((resolve) => { finish = resolve; }));
        const library = new LibraryService(store.storage, extract);
        await library.initialize();
        const folder = await library.createFolder('Synthetic protected folder');
        await library.categorize(['a'], [folder.id], 'move');
        const vault = await library.encryptFolder(folder.id, 'synthetic test password');
        const token = library.captureAccess();
        const pending = library.retryIndex('a');
        const rejected = expect(pending).rejects.toThrow('索引已中断');
        await vi.waitFor(() => expect(extract).toHaveBeenCalledOnce());
        await library.lockVault(vault.id);
        await library.unlockVault(vault.id, 'synthetic test password');
        finish(extraction);
        await rejected;
        expect(library.search('late')).toEqual([]);
        expect(library.getPaper('a')?.metadata.title).toBe('Confidential cognition');
        expect(library.canAccess('a', token)).toBe(false);
    });
});

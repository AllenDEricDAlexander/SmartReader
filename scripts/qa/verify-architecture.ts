/** Offline performance checks. Count application operations instead of timing
 * a particular CPU. Uses the actual service and persistence adapter, with only
 * storage and the native boundary replaced by local, synthetic fixtures. */
import assert from 'node:assert/strict';
import {mergeRecentDocuments} from '../../src/app/readerAppMappers';
import {emptyLibrary, emptyMetadata, type Paper} from '../../src/library/libraryModels';
import {createLibraryPersistence, paperToPersistedDocument} from '../../src/library/libraryPersistence';
import {LibraryService} from '../../src/library/libraryService';
import {createPersistenceApi, type PersistedReaderSession} from '../../src/persistence/persistenceApi';

const time = '2026-01-01T00:00:00Z';
const count = 32;
const tagCount = 100;

function sample(index: number): Paper {
    const id = String(index);
    return {
        id, fileName: id + '.pdf', fileSize: 1024, addedAt: time, updatedAt: time,
        metadata: emptyMetadata('Research ' + id), manualFields: [],
        pages: [{page: 1, text: 'Attention and working memory'}], pageCount: 50,
        indexStatus: 'ready', indexError: null, aiStatus: 'idle', aiError: null, favorite: false,
        pinned: false, readingSeconds: 0, lastReadAt: null, lastPage: 1, zoom: 1, recentHidden: false,
        annotations: [{
            id: -index - 1, documentKey: 'paper:' + id, page: 1, type: 'note', color: 'blue',
            text: 'Note', quote: null, areas: [], tagIds: [2], createdAt: time, updatedAt: time,
        }],
        bookmarks: [], tagIds: [1],
    };
}

let snapshot = emptyLibrary();
snapshot.papers = Array.from({length: count}, (_, index) => ({kind: 'plain', id: String(index), paper: sample(index)}));
let revision = 0;
class CountedLibrary extends LibraryService {
    checks = 0;
    override canAccess(id: string, token: number) {
        this.checks++;
        return super.canAccess(id, token);
    }
}

const library = new CountedLibrary({
    load: async () => ({revision, data: structuredClone(snapshot)}),
    commit: async (expected, data, writes) => {
        assert.equal(expected, revision);
        assert.deepEqual(writes, []);
        snapshot = structuredClone(data);
        return ++revision;
    },
    readFile: async () => { throw new Error('Unexpected file access'); },
});
await library.initialize();
let nativeWrites = 0;
const persistence = createLibraryPersistence({
    ...createPersistenceApi(async () => { throw new Error('Unexpected native command'); }),
    listTags: async () => Array.from({length: tagCount}, (_, index) => ({
        id: index + 1, name: String(index + 1), color: 'blue',
        documentCount: 0, annotationCount: 0, createdAt: time, updatedAt: time,
    })),
    saveReaderSession: async session => {
        assert.deepEqual(session.tabs, []);
        assert.equal(session.activeDocumentKey, null);
        nativeWrites++;
    },
    clearRecentDocuments: async () => undefined,
}, library);

library.checks = 0;
const tags = await persistence.listTags();
const tagAccessChecks = library.checks;
assert.equal(tags[0].documentCount, count);
assert.equal(tags[1].annotationCount, count);
assert.equal(tags.reduce((total, tag) => total + tag.documentCount + tag.annotationCount, 0), count * 2);
const session: PersistedReaderSession = {
    activeDocumentKey: 'paper:2', sidebarOpen: true,
    tabs: Array.from({length: count}, (_, tabOrder) => ({
        documentKey: 'paper:' + tabOrder, tabOrder, page: tabOrder + 2, zoom: 1.25,
        history: {currentPage: tabOrder + 2, backStack: [], forwardStack: []},
    })),
};

async function revisionsFor(operation: () => Promise<void>) {
    const before = revision;
    await operation();
    return revision - before;
}
const positionCommits = await revisionsFor(() => persistence.saveReaderSession(session));
assert.equal(snapshot.readerSession?.activePaperId, '2');
assert.equal(snapshot.readerSession?.openPaperIds.length, count);
for (const [index, record] of snapshot.papers.entries()) {
    assert.equal(record.kind, 'plain');
    assert.equal(record.paper.lastPage, index + 2);
    assert.equal(record.paper.zoom, 1.25);
}
const identicalCommits = await revisionsFor(() => persistence.saveReaderSession(session));
assert.equal(nativeWrites, 2);
const clearHistoryCommits = await revisionsFor(() => persistence.clearRecentDocuments());
assert.equal(snapshot.papers.length, count);
assert.ok(snapshot.papers.every(record => record.kind === 'plain' && record.paper.recentHidden));

let keyReads = 0;
const historySize = 1000;
const row = paperToPersistedDocument(sample(0));
const history = Array.from({length: historySize}, (_, i) => ({
    ...row, displayName: String(i), get documentKey() { keyReads++; return 'desktop:/' + i; },
}));
const merged = mergeRecentDocuments(history, history);
assert.deepEqual(merged.map(item => item.displayName), history.map(item => item.displayName).reverse());
console.log(JSON.stringify({
    count, tagCount, tagAccessChecks, positionCommits, identicalCommits, clearHistoryCommits,
    nativeWrites, historySize, keyReads,
}, null, 2));
assert.equal(positionCommits, 1);
assert.equal(identicalCommits, 0);
assert.equal(clearHistoryCommits, 1);
assert.equal(tagAccessChecks, count);
assert.ok(keyReads <= historySize * 3, 'History merge should require only a linear number of key reads');

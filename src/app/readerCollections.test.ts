import {describe, expect, it} from 'vitest';
import {paperToPersistedDocument} from '../library/libraryPersistence';
import {paperFixture} from '../library/libraryUiTestUtils';
import {mergeRecentDocuments, upsertRecentDocument} from './readerAppMappers';
import {collectionDemand, favoriteFiles, recentFiles} from './readerCollections';

const item = paperToPersistedDocument(paperFixture('file'));
const desktop = {...item, documentKey: 'desktop:/a.pdf', path: '/a.pdf', lastOpenedAt: '2026-01-01'};

describe('workspace projections', () => {
    it('does no cross-document work in the reader until requested', () => {
        expect(collectionDemand('reader', 'notes', false))
            .toEqual({files: false, annotations: false, bookmarks: false, notes: false});
        expect(collectionDemand('reader', 'home', true))
            .toEqual({files: true, annotations: true, bookmarks: true, notes: false});
        expect(collectionDemand('home', 'notes', false))
            .toEqual({files: true, annotations: true, bookmarks: true, notes: true});
        expect(collectionDemand('compare', 'home', false).files).toBe(true);
        expect(collectionDemand('bookmarks', 'home', false).annotations).toBe(false);
        expect(collectionDemand('annotations', 'home', false).bookmarks).toBe(false);
    });

    it('displays only the live managed view alongside desktop history and keeps unmanaged mode unchanged', () => {
        const paper = {...paperFixture('a'), favorite: true, lastReadAt: '2026-12-01'};
        const hidden = {...paperFixture('hidden'), recentHidden: true};
        const raw = [desktop, item, {...item, documentKey: 'paper:a'}];
        expect(recentFiles([paper, hidden], raw).map(row => row.documentKey)).toEqual(['paper:a', desktop.documentKey]);
        expect(favoriteFiles([paper, hidden], raw).map(row => row.documentKey)).toEqual(['paper:a', desktop.documentKey]);
        expect(recentFiles([], raw)).toEqual([desktop]);
        expect(favoriteFiles(undefined, raw)).toBe(raw);
        expect(recentFiles(undefined, raw)).toBe(raw);
    });

    it('matches the original ordered upsert for repeated keys and visits a linear number of keys', () => {
        const rows = (count: number, seed: number) => Array.from({length: count}, (_, index) => ({
            ...desktop, documentKey: String((index * 7 + seed) % 19), lastPage: index + seed,
        }));
        for (let index = 0; index < 30; index++) {
            const current = rows(index, 3);
            const incoming = rows(30 - index, 11);
            expect(mergeRecentDocuments(current, incoming)).toEqual(incoming.reduce(upsertRecentDocument, current));
        }
        let reads = 0;
        const items = rows(1000, 1).map((row, index) => ({
            ...row, get documentKey() { reads++; return String(index); },
        }));
        expect(mergeRecentDocuments(items, items)).toHaveLength(1000);
        expect(reads).toBeLessThanOrEqual(3000);
    });
});

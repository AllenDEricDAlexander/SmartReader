import {describe, expect, it} from 'vitest';
import {emptyMetadata, type Paper} from './libraryModels';
import {LibraryReadIndex} from './libraryReadIndex';

function paper(id: string): Paper {
    return {
        id, fileName: `${id}.pdf`, fileSize: 10, addedAt: '', updatedAt: '', metadata: emptyMetadata(id),
        manualFields: [], pages: [], pageCount: 0, indexStatus: 'pending', indexError: null,
        aiStatus: 'idle', aiError: null, favorite: false, pinned: false, readingSeconds: 0,
        lastReadAt: null, lastPage: 1, zoom: 1, recentHidden: false, annotations: [], bookmarks: [], tagIds: [],
    };
}

describe('published library read index', () => {
    it('returns the exact current view objects and discards removed or locked references on replacement', () => {
        const index = new LibraryReadIndex();
        const visible = paper('public');
        const privatePaper = paper('private');
        expect(index.get('public')).toBeUndefined();
        index.replace([visible, privatePaper]);
        expect(index.get('public')).toBe(visible);
        expect(index.get('private')).toBe(privatePaper);

        const updated = {...visible, lastPage: 9};
        index.replace([updated]);
        expect(index.get('public')).toBe(updated);
        expect(index.get('private')).toBeUndefined();
        index.replace([]);
        expect(index.get('public')).toBeUndefined();
    });

    it('does not revisit the source view when repeatedly looking up the final paper', () => {
        const index = new LibraryReadIndex();
        let identityReads = 0;
        const papers = Array.from({length: 1000}, (_, position) => {
            const value = paper(`paper-${position}`);
            Object.defineProperty(value, 'id', {get: () => { identityReads += 1; return `paper-${position}`; }});
            return value;
        });
        index.replace(papers);
        identityReads = 0;
        for (let indexQuery = 0; indexQuery < 1000; indexQuery++) {
            expect(index.get('paper-999')).toBe(papers[999]);
        }
        expect(identityReads).toBe(0);
    });
});

import {describe, expect, it, vi} from 'vitest';
import {emptyMetadata, type Paper} from './libraryModels';
import {LibrarySearchIndex} from './librarySearch';

function paper(id: string, texts: string[] = ['Cognition memory evidence.']): Paper {
    return {
        id, fileName: `${id}.pdf`, fileSize: 10, addedAt: '', updatedAt: '', metadata: emptyMetadata(`Study ${id}`),
        manualFields: [], pages: texts.map((text, index) => ({page: index + 1, text})), pageCount: texts.length,
        indexStatus: texts.length ? 'ready' : 'pending', indexError: null,
        aiStatus: 'idle', aiError: null, favorite: false, pinned: false, readingSeconds: 0,
        lastReadAt: null, lastPage: 1, zoom: 1, recentHidden: false, annotations: [], bookmarks: [], tagIds: [],
    };
}

const queries = ['cognition', 'memory evidence', 'ＮＥＵＲＡＬ network', '神经科学', '忆', 'Ada Bayesian', '10.1234/archive', 'replacement', 'absent', '!?', ''];

function matchesRebuild(index: LibrarySearchIndex, papers: Paper[]) {
    const clean = new LibrarySearchIndex();
    clean.rebuild(papers);
    for (const query of queries) {
        for (const options of [{}, {limit: 1}, {limit: 2.9}, {limit: 0}, {paperIds: []}, {paperIds: ['a', 'scan']}]) {
            expect(index.search(query, options), `${query} ${JSON.stringify(options)}`).toEqual(clean.search(query, options));
        }
    }
}

describe('incremental local library search', () => {
    it('matches a clean rebuild through creation, replacement, metadata updates, deletion and reinsertion', () => {
        const index = new LibrarySearchIndex();
        let papers: Paper[] = [];
        matchesRebuild(index, papers);
        const first = paper('a', ['Cognition memory evidence.', 'Neural NETWORK models. 认 知 神 经 科 学与记忆。']);
        first.metadata.authors = ['Ada Researcher'];
        first.pages.push({page: 3, text: 'Bayesian evidence'});
        const scan = paper('scan', []);
        scan.metadata.doi = '10.1234/archive';
        const second = paper('b', ['Cognition memory evidence.']);
        for (const created of [first, scan, second]) {
            papers.push(created);
            index.update({upsert: [{paper: created}]});
            matchesRebuild(index, papers);
        }

        const replaced = {...first, pages: [{page: 1, text: 'Replacement cognition cognition.'}]};
        papers = papers.map((entry) => entry.id === first.id ? replaced : entry);
        index.update({upsert: [{paper: replaced}]});
        matchesRebuild(index, papers);
        expect(index.search('network')).toEqual([]);

        const metadata = {...replaced, metadata: {...replaced.metadata, title: 'Cognition and attention', keywords: ['memory']}};
        papers = papers.map((entry) => entry.id === first.id ? metadata : entry);
        index.update({upsert: [{paper: metadata, bodyChanged: false}]});
        matchesRebuild(index, papers);

        papers = papers.filter((entry) => entry.id !== 'a' && entry.id !== 'scan');
        index.update({upsert: [], remove: ['a', 'scan', 'already-absent']});
        matchesRebuild(index, papers);
        expect(index.search('10.1234/archive')).toEqual([]);

        papers = [scan, metadata, ...papers];
        index.update({upsert: [{paper: metadata}, {paper: scan, bodyChanged: false}]});
        matchesRebuild(index, papers);
        index.update({upsert: [], remove: papers.map((entry) => entry.id)});
        matchesRebuild(index, []);
    });

    it('retains deterministic paper/page ordering when equal-score documents are replaced in reverse order', () => {
        const papers = [paper('c'), paper('a'), paper('b')];
        for (const value of papers) value.metadata = emptyMetadata('Identical title');
        const index = new LibrarySearchIndex();
        index.rebuild(papers);
        const expected = index.search('cognition');
        expect(expected.map((hit) => hit.paperId)).toEqual(['a', 'b', 'c']);
        for (const value of [...papers].reverse()) index.update({upsert: [{paper: value}]});
        expect(index.search('cognition')).toEqual(expected);
        matchesRebuild(index, papers);
    });

    it('prepares an entire batch before publishing and preserves the previous index if compilation rejects', () => {
        const index = new LibrarySearchIndex();
        const original = paper('a');
        index.rebuild([original]);
        const expected = index.search('cognition');
        const invalid = paper('invalid');
        Object.defineProperty(invalid.pages[0], 'text', {get: () => { throw new Error('synthetic compilation rejection'); }});
        expect(() => index.update({upsert: [{paper: paper('replacement')}, {paper: invalid}], remove: ['a']})).toThrow('synthetic compilation rejection');
        expect(index.search('cognition')).toEqual(expected);
        expect(index.search('replacement')).toEqual([]);
        expect(() => index.rebuild([invalid])).toThrow('synthetic compilation rejection');
        expect(index.search('cognition')).toEqual(expected);
    });

    it('avoids unrelated page work and reuses every compiled page for a metadata-only change', () => {
        const reads = new Map<string, number>();
        let version = 0;
        const papers = Array.from({length: 10}, (_, position) => {
            const value = paper(`paper-${position}`, Array.from({length: 20}, () => ''));
            for (const [pageIndex, page] of value.pages.entries()) {
                Object.defineProperty(page, 'text', {get: () => {
                    reads.set(value.id, (reads.get(value.id) ?? 0) + 1);
                    return `Cognition evidence ${pageIndex} ${value.id === 'paper-0' ? version : 0}`;
                }});
            }
            return value;
        });
        const index = new LibrarySearchIndex();
        index.rebuild(papers);
        reads.clear();
        version = 1;
        index.update({upsert: [{paper: papers[0]}]});
        expect([...reads.entries()]).toEqual([['paper-0', 20]]);
        const incrementalReads = [...reads.values()].reduce((sum, value) => sum + value, 0);

        reads.clear();
        const metadata = {...papers[0], metadata: {...papers[0].metadata, title: 'Replacement memory study'}};
        papers[0] = metadata;
        index.update({upsert: [{paper: metadata, bodyChanged: false}]});
        expect(reads.size).toBe(0);
        const clean = new LibrarySearchIndex();
        clean.rebuild(papers);
        const rebuildReads = [...reads.values()].reduce((sum, value) => sum + value, 0);
        expect(rebuildReads).toBe(200);
        expect(index.search('cognition')).toEqual(clean.search('cognition'));
        console.info(`Synthetic page-read evidence: incremental content=${incrementalReads}, metadata-only=0, clean rebuild=${rebuildReads}.`);
    });

    it('normalizes the joined metadata only once for a many-page paper', () => {
        const value = paper('metadata', Array.from({length: 40}, () => 'Cognition body'));
        value.metadata.authors = ['Ada'];
        const normalize = String.prototype.normalize;
        let metadataNormalizations = 0;
        const spy = vi.spyOn(String.prototype, 'normalize').mockImplementation(function (this: string, form?: string) {
            if (String(this).includes(' · ')) metadataNormalizations += 1;
            return normalize.call(this, form);
        });
        try {
            new LibrarySearchIndex().rebuild([value]);
            expect(metadataNormalizations).toBe(1);
        } finally {
            spy.mockRestore();
        }
    });
});

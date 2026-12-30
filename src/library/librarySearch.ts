import type {Paper} from './libraryModels';
import {LibrarySearchPostings} from './librarySearchPostings';

export type PaperSearchHit = {
    paperId: string;
    page: number;
    snippet: string;
    score: number;
};

type SearchEntry = {
    paperId: string;
    body: CompiledPage;
    metadata: CompiledMetadata;
};

type CompiledPage = {
    page: number;
    text: string;
    counts: ReadonlyMap<string, number>;
};

type CompiledMetadata = {
    text: string;
    title: string;
    weights: ReadonlyMap<string, number>;
};

type IndexedPaper = {
    metadata: CompiledMetadata;
    pages: CompiledPage[];
    entryIds: number[];
};

export type LibrarySearchChanges = {
    upsert: ReadonlyArray<{paper: Paper; bodyChanged?: boolean}>;
    remove?: readonly string[];
};

export class LibrarySearchIndex {
    private entries = new Map<number, SearchEntry>();
    private papers = new Map<string, IndexedPaper>();
    private postings = new LibrarySearchPostings();
    private nextEntryId = 0;

    rebuild(papers: readonly Paper[]): void {
        const next = new LibrarySearchIndex();
        next.update({upsert: papers.map((paper) => ({paper}))});
        this.entries = next.entries;
        this.papers = next.papers;
        this.postings = next.postings;
        this.nextEntryId = next.nextEntryId;
    }

    update(changes: LibrarySearchChanges): void {
        // Complete all fallible compilation before touching the published index.
        const prepared = new Map<string, Omit<IndexedPaper, 'entryIds'>>();
        for (const {paper, bodyChanged = true} of changes.upsert) {
            const existing = this.papers.get(paper.id);
            prepared.set(paper.id, {
                metadata: compileMetadata(paper),
                pages: !bodyChanged && existing ? existing.pages : compilePages(paper),
            });
        }
        for (const id of new Set([...(changes.remove ?? []), ...prepared.keys()])) {
            this.removePaper(id);
        }
        for (const [paperId, document] of prepared) {
            const entryIds: number[] = [];
            for (const body of document.pages) {
                const id = this.nextEntryId++;
                const weights = new Map(document.metadata.weights);
                for (const [token, count] of body.counts) {
                    weights.set(token, (weights.get(token) ?? 0) + 1 + Math.log(count));
                }
                this.entries.set(id, {paperId, body, metadata: document.metadata});
                this.postings.add(id, weights);
                entryIds.push(id);
            }
            this.papers.set(paperId, {...document, entryIds});
        }
    }

    private removePaper(paperId: string): void {
        const document = this.papers.get(paperId);
        if (!document) return;
        for (const id of document.entryIds) {
            const entry = this.entries.get(id)!;
            this.postings.remove(id, document.metadata.weights.keys());
            this.postings.remove(id, entry.body.counts.keys());
            this.entries.delete(id);
        }
        this.papers.delete(paperId);
    }

    search(query: string, options: { limit?: number; paperIds?: string[] } = {}): PaperSearchHit[] {
        const tokens = [...new Set(tokenize(query, true))];
        const limit = Math.max(0, Math.floor(options.limit ?? 40));
        if (tokens.length === 0 || limit === 0) {
            return [];
        }
        const postings = tokens.map((token) => this.postings.get(token));
        if (postings.some((posting) => !posting)) {
            return [];
        }
        const smallest = postings.reduce((left, right) => left!.size <= right!.size ? left : right)!;
        const allowedIds = options.paperIds === undefined ? null : new Set(options.paperIds);
        const phrase = normalize(query);
        const hits: Array<{entry: SearchEntry; score: number; hasBodyMatch: boolean}> = [];
        for (const id of smallest.keys()) {
            const entry = this.entries.get(id)!;
            if ((allowedIds && !allowedIds.has(entry.paperId)) || postings.some((posting) => !posting!.has(id))) {
                continue;
            }
            const hasBodyMatch = tokens.some((token) => entry.body.counts.has(token));
            if (!hasBodyMatch && entry.body.page !== 1) {
                continue;
            }
            let score = postings.reduce((total, posting) =>
                total + posting!.get(id)! * (1 + Math.log((this.entries.size + 1) / (posting!.size + 1))), 0);
            if (entry.metadata.title.includes(phrase)) {
                score += 12;
            }
            if (entry.body.text.toLowerCase().includes(phrase)) {
                score += tokens.length > 1 ? 5 : 1;
            }
            hits.push({entry, score, hasBodyMatch});
        }
        return hits
            .sort((left, right) => right.score - left.score || left.entry.paperId.localeCompare(right.entry.paperId) || left.entry.body.page - right.entry.body.page)
            .slice(0, limit)
            .map(({entry, score, hasBodyMatch}) => ({
                paperId: entry.paperId,
                page: entry.body.page,
                snippet: snippet(hasBodyMatch ? entry.body.text : entry.metadata.text, phrase, tokens),
                score,
            }));
    }
}

function metadataFields(paper: Paper): Array<[string, number]> {
    return [
        [paper.metadata.title, 8], [paper.fileName, 2], [paper.metadata.authors.join(' '), 4],
        [paper.metadata.doi, 8], [paper.metadata.keywords.join(' '), 6],
        [paper.metadata.researchTopics.join(' '), 6], [paper.metadata.researchFields.join(' '), 4],
        [paper.metadata.disciplines.join(' '), 4], [paper.metadata.journal, 2],
        [paper.metadata.journalType, 2], [paper.metadata.year, 2], [paper.metadata.abstract, 2],
    ];
}

export function searchMetadataChanged(previous: Paper, next: Paper): boolean {
    if (previous.fileName === next.fileName && previous.metadata === next.metadata) return false;
    const before = metadataFields(previous);
    return metadataFields(next).some(([value], index) => value !== before[index][0]);
}

function compileMetadata(paper: Paper): CompiledMetadata {
    const fields = metadataFields(paper);
    const weights = new Map<string, number>();
    for (const [value, weight] of fields) {
        for (const token of new Set(tokenize(value))) {
            weights.set(token, (weights.get(token) ?? 0) + weight);
        }
    }
    return {
        text: normalizeSearchText(fields.map(([value]) => value).filter(Boolean).join(' · ')),
        title: normalize(paper.metadata.title), weights,
    };
}

function compilePages(paper: Paper): CompiledPage[] {
    return (paper.pages.length > 0 ? paper.pages : [{page: 1, text: ''}]).map((page) => {
        const text = normalizeSearchText(page.text);
        const counts = new Map<string, number>();
        for (const token of tokenize(text)) counts.set(token, (counts.get(token) ?? 0) + 1);
        return {page: page.page, text, counts};
    });
}

export function normalizeSearchText(text: string): string {
    // PDF.js can insert spaces between glyphs on the same line. Keep Latin
    // word boundaries and avoid joining Han text across separate lines.
    return text.normalize('NFKC')
        .replace(/(\p{Script=Han})[^\S\r\n\u2028\u2029]+(?=\p{Script=Han})/gu, '$1')
        .replace(/\s+/g, ' ').trim();
}

function normalize(text: string): string {
    return normalizeSearchText(text).toLowerCase();
}

function tokenize(text: string, query = false): string[] {
    const tokens: string[] = [];
    for (const word of normalize(text).match(/[\p{L}\p{N}]+/gu) ?? []) {
        for (const part of word.match(/[\p{Script=Han}]+|[^\p{Script=Han}]+/gu) ?? []) {
            if (/\p{Script=Han}/u.test(part)) {
                const characters = Array.from(part);
                if (!query || characters.length === 1) {
                    tokens.push(...characters);
                }
                for (let index = 0; index < characters.length - 1; index += 1) {
                    tokens.push(characters[index] + characters[index + 1]);
                }
            } else {
                tokens.push(part);
            }
        }
    }
    return tokens;
}

function snippet(text: string, phrase: string, tokens: string[]): string {
    const lower = text.toLowerCase();
    const phrasePosition = lower.indexOf(phrase);
    const positions = tokens.map((token) => lower.indexOf(token)).filter((position) => position >= 0);
    const match = phrasePosition >= 0 ? phrasePosition : positions.length > 0 ? Math.min(...positions) : 0;
    const start = Math.max(0, match - 60);
    const end = Math.min(text.length, start + 200);
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

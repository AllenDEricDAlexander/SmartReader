import {normalizeSearchText} from '../library/librarySearch';

export type ReaderAiScope = 'page' | 'document';
export type ReaderAiSource = { label: string; page: number; excerpt: string };

type ReaderPageContext = {
    scope: ReaderAiScope;
    currentPage: number;
    pageCount: number;
    readPageText(page: number): Promise<string>;
    signal: AbortSignal;
};

const maxSources = 6;
const maxExcerptLength = 3200;
const segmenter = new Intl.Segmenter(undefined, {granularity: 'word'});
const stopWords = new Set([
    'about', 'does', 'document', 'from', 'page', 'paper', 'that', 'the', 'this', 'what', 'which', 'with',
    '主要', '什么', '介绍', '全文', '内容', '当前', '总结', '文档', '梳理', '概括', '结论', '观点', '要点', '论文',
]);

export async function collectReaderSources(
    question: string,
    {scope, currentPage, pageCount, readPageText, signal}: ReaderPageContext,
): Promise<ReaderAiSource[]> {
    if (scope === 'page') {
        signal.throwIfAborted();
        const text = (await readPageText(currentPage)).trim();
        signal.throwIfAborted();
        return text ? [{label: 'S1', page: currentPage, excerpt: excerptAt(text, 0, 8000)}] : [];
    }

    const terms = [...new Set(Array.from(segmenter.segment(normalizeSearchText(question).toLowerCase()))
        .filter(({isWordLike, segment}) => isWordLike && segment.length >= 2 && !stopWords.has(segment))
        .map(({segment}) => segment))].slice(0, 16);
    const candidates: Array<{ page: number; excerpt: string; score: number }> = [];
    for (let page = 1; page <= pageCount; page += 1) {
        signal.throwIfAborted();
        const text = normalizeSearchText(await readPageText(page));
        signal.throwIfAborted();
        if (!text) continue;

        const lower = text.toLowerCase();
        const matches = terms.map((term) => lower.indexOf(term)).filter((index) => index >= 0);
        const start = matches.length ? Math.max(0, Math.min(...matches) - 400) : 0;
        candidates.push({page, excerpt: excerptAt(text, start, maxExcerptLength), score: matches.length});
    }

    const selected = new Map(candidates.filter(({page}) => page === currentPage).map((source) => [source.page, source]));
    const relevant = candidates.filter(({score}) => score > 0).sort((left, right) => right.score - left.score);
    for (const source of relevant) {
        if (selected.size === maxSources) break;
        selected.set(source.page, source);
    }

    // For broad questions with few keyword matches, sample across the document.
    const remaining = candidates.filter(({page}) => !selected.has(page));
    const slots = Math.min(remaining.length, maxSources - selected.size);
    for (let index = 0; index < slots; index += 1) {
        const source = remaining[slots === 1 ? 0 : Math.round(index * (remaining.length - 1) / (slots - 1))];
        selected.set(source.page, source);
    }
    return [...selected.values()].map(({page, excerpt}, index) => ({label: `S${index + 1}`, page, excerpt}));
}

function excerptAt(text: string, start: number, length: number): string {
    return `${start > 0 ? '…' : ''}${text.slice(start, start + length)}${start + length < text.length ? '…' : ''}`;
}

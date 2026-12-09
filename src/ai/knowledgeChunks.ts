import type {Paper} from '../library/libraryModels';
import {normalizeSearchText} from '../library/librarySearch';
import type {KnowledgeHitSource} from './knowledgeVectors';

export const CHUNK_GEOMETRY = 'chunks-parent-child-v2';
const MAX_CHUNKS = 20_000;
const PARENT_CHARS = 1400;
const CHILD_CHARS = 450;
const CHILD_OVERLAP = 80;
const sentenceEnd = new Set(['。', '！', '？', '!', '?', '；', ';']);

export type KnowledgeChunk = {
    id: string;
    paperId: string;
    page: number;
    text: string;
    title: string;
    chunkId?: string;
    parentId?: string;
    parentText?: string;
    source?: KnowledgeHitSource;
    score?: number;
    vectorScore?: number;
    bm25Score?: number;
    rerankScore?: number;
};

export type IndexedKnowledgeChunk = KnowledgeChunk & {
    chunkId: string;
    parentId: string;
    parentText: string;
};

/** The selected page text and title are the only inputs to the index geometry. */
export function paperChunkInput(paper: Paper) {
    return {
        title: paper.metadata.title.trim() || paper.fileName,
        pages: paper.pages.some((page) => page.text.trim()) ? paper.pages : [{page: 1, text: paper.metadata.abstract}],
    };
}

/** Versioned content identity shared by text, vector and graph indexes. */
export function knowledgeContentKey(chunks: readonly IndexedKnowledgeChunk[]): Promise<string> {
    return knowledgeDigest(JSON.stringify([CHUNK_GEOMETRY,
        chunks.map(({page, text, title, parentText, parentId}) => [page, title, parentId, parentText, text])]));
}

export async function knowledgeDigest(value: string): Promise<string> {
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Prefer a sentence boundary in the last third of a window, then a word break.
 * The fallback slices Unicode code points, so split PDFs and long unpunctuated
 * CJK passages still make progress without cutting a surrogate pair.
 */
function windowEnd(characters: string[], start: number, size: number) {
    const end = Math.min(start + size, characters.length);
    if (end === characters.length) return end;
    const minimum = start + Math.ceil(size * 2 / 3);
    for (let at = end; at >= minimum; at--) {
        const previous = characters[at - 1];
        if (sentenceEnd.has(previous) || (previous === '.' && /\s/u.test(characters[at]))) return at;
    }
    for (let at = end; at >= minimum; at--) {
        if (/\s/u.test(characters[at - 1])) return at;
    }
    return end;
}

/** Collect complete extraction lines before splitting a line that exceeds the parent budget. */
function* parentsForPage(text: string): Generator<string> {
    let lines: string[] = [];
    let length = 0;
    for (const line of text.split(/[\r\n\u2028\u2029]+/u)) {
        const normalized = normalizeSearchText(line);
        if (!normalized) continue;
        const characters = Array.from(normalized);
        if (lines.length && length + 1 + characters.length > PARENT_CHARS) {
            yield lines.join('\n');
            lines = [];
            length = 0;
        }
        let at = 0;
        while (characters.length - at > PARENT_CHARS) {
            const end = windowEnd(characters, at, PARENT_CHARS);
            yield characters.slice(at, end).join('').trim();
            at = end;
        }
        const tail = characters.slice(at).join('').trim();
        if (tail) {
            length += (lines.length ? 1 : 0) + Array.from(tail).length;
            lines.push(tail);
        }
    }
    if (lines.length) yield lines.join('\n');
}

/** One paper/page per chunk; embeddings consume child text, citations use the parent. */
export function chunkPaper(paper: Paper): IndexedKnowledgeChunk[] {
    const {title, pages} = paperChunkInput(paper);
    const chunks: IndexedKnowledgeChunk[] = [];
    let parentOrdinal = 0;
    for (const {page, text} of pages) {
        for (const parentText of parentsForPage(text)) {
            const parentId = `${paper.id}:parent:${parentOrdinal++}`;
            const characters = Array.from(parentText);
            for (let at = 0; at < characters.length;) {
                const end = windowEnd(characters, at, CHILD_CHARS);
                const childText = characters.slice(at, end).join('').trim();
                if (childText) {
                    if (chunks.length >= MAX_CHUNKS) throw new Error('知识库文件超过分块容量，请拆分文件后重试。');
                    const chunkId = `${paper.id}:${chunks.length}`;
                    chunks.push({
                        id: chunkId,
                        chunkId,
                        parentId,
                        paperId: paper.id,
                        page,
                        title,
                        text: childText,
                        parentText
                    });
                }
                if (end === characters.length) break;
                at = end - CHILD_OVERLAP;
            }
        }
    }
    return chunks;
}

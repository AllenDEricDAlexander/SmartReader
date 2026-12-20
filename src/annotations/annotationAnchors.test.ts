import {describe, expect, it} from 'vitest';
import {annotationAtPoint, sameSelection, selectionAnnotation} from './annotationAnchors';
import type {ReaderAnnotation} from './annotationModels';

const line = {top: 16, left: 10, width: 20, height: 2, pageIndex: 0};
const note: ReaderAnnotation = {
    documentKey: 'paper:first', page: 1, type: 'note', color: '#4ade80',
    quote: '阅读是一场与作者的对话。', areas: [line], createdAt: '2026-06-01', updatedAt: '2026-07-01',
    text: '问题比答案重要', id: -1,
};

describe('annotation selection anchors within a PDF', () => {
    it('tolerates zoom drift, CJK text extraction, line fragments and edge punctuation', () => {
        const other = {...note, quote: '阅读是⼀场\n与作者的对话', areas: [
            {...line, left: 10.03, width: 9.2, top: 16.12}, {...line, left: 19.4, width: 9.5, top: 16.06},
        ]};
        expect(sameSelection(note, other)).toBe(true);
        expect(sameSelection(other, note)).toBe(true);
    });

    it('compares each line and page independently and ignores rectangle order', () => {
        const second = {...line, top: 19};
        const next = {...line, top: 3, pageIndex: 1};
        const multiline = {...note, areas: [line, second, next]};
        expect(sameSelection(multiline, {...note, areas: [next, second, line]})).toBe(true);
        expect(sameSelection(multiline, {...note, areas: [line, second]})).toBe(false);
        expect(sameSelection(multiline, {...note, areas: [line, {...second, left: 35}, next]})).toBe(false);
        expect(annotationAtPoint([multiline], 1, 13, 4)).toEqual({annotation: multiline, area: next});
    });

    it('recognizes a legacy cross-page note only with the same complete quote and first page', () => {
        const legacy = {...note, quote: '开头在这一页，\n后半在下一页。'};
        const today = {...legacy, areas: [line, {...line, pageIndex: 1}]};
        expect(selectionAnnotation([legacy], today)).toBe(legacy);
        expect(selectionAnnotation([legacy], {...today, quote: '开头在这一页，下一段不同。'})).toBeUndefined();
        expect(selectionAnnotation([legacy], {...today, areas: [{...line, top: 4}, today.areas[1]]})).toBeUndefined();
    });

    it('keeps other locations, kinds, overlapping passages and unanchored notes separate', () => {
        for (const change of [
            {page: 2}, {type: 'underline' as const}, {areas: []}, {areas: [{...line, pageIndex: 1}]},
            {areas: [{...line, top: 17.9}]}, {areas: [{...line, left: 21}]}, {areas: [{...line, width: 5}]},
            {quote: '阅读是一场与作者的对话。理解一段文字'}, {quote: null},
        ]) expect(sameSelection(note, {...note, ...change})).toBe(false);
    });

    it('edits any style on a direct hit or matching re-selection and favours the painted line', () => {
        const underline = {...note, id: -2, type: 'underline' as const, text: null};
        const highlight = {...note, id: -3, type: 'highlight' as const};
        const query = {page: 1, areas: [line], quote: note.quote};
        for (const item of [underline, highlight]) {
            expect(annotationAtPoint([item], 0, 15, 17)?.annotation).toBe(item);
            expect(selectionAnnotation([item], query)).toBe(item);
        }
        expect(annotationAtPoint([highlight, underline], 0, 15, 17.9, 0.3)?.annotation).toBe(underline);
        expect(annotationAtPoint([underline], 0, 15, 18.2, 0.3)?.annotation).toBe(underline);
        expect(annotationAtPoint([highlight], 0, 15, 18.2, 0.3)).toBeUndefined();
        expect(annotationAtPoint([underline], 0, 15, 18.4, 0.3)).toBeUndefined();
    });

    it('prefers a written historical note to a newer empty duplicate without changing either', () => {
        const blank = {...note, id: -2, text: null, updatedAt: '2026-08-01'};
        const marks = [blank, note];
        expect(selectionAnnotation(marks, note)).toBe(note);
        expect(annotationAtPoint(marks, 0, 12, 17)?.annotation).toBe(note);
        expect(annotationAtPoint(marks, 1, 12, 17)).toBeUndefined();
        expect(annotationAtPoint(marks, 0, 12, 20)).toBeUndefined();
        expect(marks).toEqual([blank, note]);
    });
});

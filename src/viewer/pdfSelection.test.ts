import {describe, expect, it} from 'vitest';
import {mergeLineRects, readViewerSelection} from './pdfSelection';

describe('pdfSelection', () => {
    it('merges same-line span rects into a single percentage highlight area', () => {
        const pageRect = {left: 100, top: 200, right: 600, bottom: 1000, width: 500, height: 800};
        const areas = mergeLineRects(
            [
                {left: 150, top: 280, right: 250, bottom: 296, width: 100, height: 16},
                {left: 252, top: 280, right: 350, bottom: 296, width: 98, height: 16},
                {left: 150, top: 310, right: 300, bottom: 326, width: 150, height: 16},
            ],
            pageRect,
        );

        expect(areas).toHaveLength(2);
        expect(areas[0].left).toBeCloseTo(10);
        expect(areas[0].width).toBeCloseTo(40);
        expect(areas[0].top).toBeCloseTo(10);
        expect(areas[1].left).toBeCloseTo(10);
        expect(areas[1].width).toBeCloseTo(30);
    });

    it('clips a cross-page selection to each PDF text layer and uses page-relative coordinates', () => {
        const viewer = document.createElement('div');
        viewer.innerHTML = '<div class="page" data-page-number="1"><div class="textLayer">第一段</div></div>'
            + '<div class="page" data-page-number="2"><div class="textLayer">第二段</div></div>';
        document.body.append(viewer);
        const [first, second] = viewer.querySelectorAll('.page');
        first.getBoundingClientRect = () => new DOMRect(0, 0, 500, 800);
        second.getBoundingClientRect = () => new DOMRect(0, 840, 500, 800);
        const range = document.createRange();
        range.setStart(first.querySelector('.textLayer')!.firstChild!, 0);
        range.setEnd(second.querySelector('.textLayer')!.firstChild!, 3);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        try {
            // jsdom supplies DOM ranges but no layout. Simulate the rectangles
            // returned for each clipped text range without mocking its endpoints.
            const original = selection.getRangeAt(0);
            const clone = original.cloneRange.bind(original);
            original.cloneRange = () => {
                const part = clone();
                Object.defineProperty(part, 'getClientRects', {value: () => {
                    if (part.toString() === '第一段') return [new DOMRect(50, 760, 150, 16)];
                    if (part.toString() === '第二段') return [new DOMRect(80, 920, 150, 16)];
                    throw new Error('Range contains content outside a single text layer');
                }});
                return part;
            };
            const result = readViewerSelection(viewer);
            expect(result?.selectedText).toBe('第一段第二段');
            expect(result?.page).toBe(1);
            expect(result?.areas).toEqual([
                {pageIndex: 0, left: 10, top: 95, width: 30, height: 2},
                {pageIndex: 1, left: 16, top: 10, width: 30, height: 2},
            ]);
            expect(readViewerSelection(document.createElement('div'))).toBeNull();
        } finally {
            selection.removeAllRanges();
            viewer.remove();
        }
    });
});

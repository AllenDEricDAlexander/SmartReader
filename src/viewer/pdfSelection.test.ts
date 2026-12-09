import {describe, expect, it} from 'vitest';
import {mergeLineRects} from './pdfSelection';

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
});

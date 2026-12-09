import {describe, expect, it, vi} from 'vitest';
import {
    attachPagePreview,
    computePreviewScale,
    PdfPagePreviewCache,
    previewCacheKey,
    removePagePreview,
} from './pdfPreviewCache';

function makeCanvas(width = 100, height = 100): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
}

describe('PdfPagePreviewCache', () => {
    it('computes a capped preview scale for large pages', () => {
        expect(computePreviewScale(600, 800)).toBeCloseTo(0.35);
        expect(computePreviewScale(2000, 3000)).toBeLessThan(0.35);
    });

    it('evicts least-recently-used entries when pixel budget is exceeded', () => {
        const cache = new PdfPagePreviewCache(20_000);
        const k1 = previewCacheKey('doc-a', 1, 0);
        const k2 = previewCacheKey('doc-a', 2, 0);
        const k3 = previewCacheKey('doc-a', 3, 0);

        cache.set(k1, makeCanvas(100, 100)); // 10,000
        cache.set(k2, makeCanvas(100, 100)); // 20,000
        expect(cache.get(k1)).not.toBeNull(); // promote k1 to MRU
        cache.set(k3, makeCanvas(100, 100)); // evicts k2

        expect(cache.get(k1)).not.toBeNull();
        expect(cache.get(k2)).toBeNull();
        expect(cache.get(k3)).not.toBeNull();
        expect(cache.cachedPixels).toBe(20_000);
    });

    it('clears only the specified document entries', () => {
        const cache = new PdfPagePreviewCache(50_000);
        cache.set(previewCacheKey('doc-a', 1, 0), makeCanvas(50, 50));
        cache.set(previewCacheKey('doc-b', 1, 0), makeCanvas(50, 50));

        cache.clearDoc('doc-a');

        expect(cache.get(previewCacheKey('doc-a', 1, 0))).toBeNull();
        expect(cache.get(previewCacheKey('doc-b', 1, 0))).not.toBeNull();
    });

    it('deduplicates concurrent renderPreview calls for the same page', async () => {
        const cache = new PdfPagePreviewCache();
        const renderSpy = vi.fn().mockReturnValue({promise: Promise.resolve()});
        const cleanupSpy = vi.fn();
        const doc = {
            getPage: vi.fn().mockResolvedValue({
                rotate: 0,
                getViewport: ({scale}: { scale: number }) => ({width: 600 * scale, height: 800 * scale}),
                render: renderSpy,
                cleanup: cleanupSpy,
            }),
        };

        // Mock 2d context in jsdom
        const origGetContext = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = vi.fn().mockReturnValue({drawImage: vi.fn()}) as never;

        try {
            const [a, b] = await Promise.all([
                cache.renderPreview(doc, 'doc-1', 1, 0),
                cache.renderPreview(doc, 'doc-1', 1, 0),
            ]);

            expect(a).not.toBeNull();
            expect(a).toBe(b);
            expect(doc.getPage).toHaveBeenCalledTimes(1);
            expect(renderSpy).toHaveBeenCalledTimes(1);
            expect(cleanupSpy).toHaveBeenCalledTimes(1);
        } finally {
            HTMLCanvasElement.prototype.getContext = origGetContext;
        }
    });

    it('attaches and removes preview canvas overlay on a page element', () => {
        const pageEl = document.createElement('div');
        const preview = makeCanvas(60, 80);

        attachPagePreview(pageEl, preview);
        expect(pageEl.querySelector('.pdf-page-preview')).not.toBeNull();

        removePagePreview(pageEl);
        expect(pageEl.querySelector('.pdf-page-preview')).toBeNull();
    });
});

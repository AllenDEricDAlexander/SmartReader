const PREVIEW_RATIO = 0.35;
const PREVIEW_MAX_PIXELS = 360 * 480;
const DEFAULT_MAX_CACHE_PIXELS = 16_000_000;
const MAX_CONCURRENT_PREVIEWS = 2;

type PreviewEntry = {
    canvas: HTMLCanvasElement;
    pixels: number;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type PreviewablePage<TViewport extends { width: number; height: number } = any> = {
    rotate: number;
    getViewport(params: { scale: number; rotation?: number }): TViewport;
    render(params: {
        canvasContext: CanvasRenderingContext2D;
        viewport: TViewport;
        canvas: HTMLCanvasElement | null;
    }): { promise: Promise<void>; cancel?: () => void };
    cleanup?(): void;
};

export type PreviewableDocument = {
    getPage(pageNumber: number): Promise<PreviewablePage>;
};

export function computePreviewScale(baseWidth: number, baseHeight: number): number {
    if (baseWidth <= 0 || baseHeight <= 0) {
        return PREVIEW_RATIO;
    }
    const area = baseWidth * baseHeight;
    const maxScaleFromPixels = Math.sqrt(PREVIEW_MAX_PIXELS / area);
    return Math.max(0.1, Math.min(PREVIEW_RATIO, maxScaleFromPixels));
}

export function previewCacheKey(docKey: string, pageNumber: number, rotation = 0): string {
    return `${docKey}:${pageNumber}:${rotation}`;
}

/**
 * LRU store of low-resolution page bitmaps.
 * Used by the PDF.js viewer bridge so pages whose full-resolution canvas has
 * been evicted or is still rendering paint an instant preview instead of blank.
 */
export class PdfPagePreviewCache {
    private readonly entries = new Map<string, PreviewEntry>();
    private readonly inflight = new Map<string, Promise<HTMLCanvasElement | null>>();
    private readonly queue: Array<() => void> = [];
    private activeJobs = 0;
    private totalPixels = 0;

    constructor(private readonly maxCachePixels = DEFAULT_MAX_CACHE_PIXELS) {
    }

    get size(): number {
        return this.entries.size;
    }

    get cachedPixels(): number {
        return this.totalPixels;
    }

    get(key: string): HTMLCanvasElement | null {
        const existing = this.entries.get(key);
        if (!existing) {
            return null;
        }
        this.entries.delete(key);
        this.entries.set(key, existing);
        return existing.canvas;
    }

    captureFromCanvas(key: string, sourceCanvas: HTMLCanvasElement): HTMLCanvasElement | null {
        if (sourceCanvas.width <= 0 || sourceCanvas.height <= 0 || typeof document === 'undefined') {
            return null;
        }
        const scale = Math.min(1, Math.sqrt(PREVIEW_MAX_PIXELS / (sourceCanvas.width * sourceCanvas.height)));
        const width = Math.max(1, Math.round(sourceCanvas.width * scale));
        const height = Math.max(1, Math.round(sourceCanvas.height * scale));
        const preview = document.createElement('canvas');
        preview.width = width;
        preview.height = height;
        const ctx = preview.getContext('2d');
        if (!ctx) {
            return null;
        }
        ctx.drawImage(sourceCanvas, 0, 0, width, height);
        this.set(key, preview);
        return preview;
    }

    set(key: string, canvas: HTMLCanvasElement): void {
        const pixels = Math.max(1, canvas.width * canvas.height);
        if (pixels > this.maxCachePixels) {
            return;
        }
        const existing = this.entries.get(key);
        if (existing) {
            this.totalPixels -= existing.pixels;
            this.entries.delete(key);
        }
        this.entries.set(key, {canvas, pixels});
        this.totalPixels += pixels;
        this.evictIfNeeded();
    }

    renderPreview(
        doc: PreviewableDocument,
        docKey: string,
        pageNumber: number,
        rotation = 0,
    ): Promise<HTMLCanvasElement | null> {
        const key = previewCacheKey(docKey, pageNumber, rotation);
        const cached = this.get(key);
        if (cached) {
            return Promise.resolve(cached);
        }
        const pending = this.inflight.get(key);
        if (pending) {
            return pending;
        }

        const job = this.enqueue(async () => {
            try {
                const page = await doc.getPage(pageNumber);
                try {
                    const baseViewport = page.getViewport({scale: 1, rotation});
                    const scale = computePreviewScale(baseViewport.width, baseViewport.height);
                    const viewport = page.getViewport({scale, rotation});
                    if (typeof document === 'undefined') {
                        return null;
                    }
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.max(1, Math.round(viewport.width));
                    canvas.height = Math.max(1, Math.round(viewport.height));
                    const canvasContext = canvas.getContext('2d');
                    if (!canvasContext) {
                        return null;
                    }
                    await page.render({canvasContext, viewport, canvas}).promise;
                    this.set(key, canvas);
                    return canvas;
                } finally {
                    page.cleanup?.();
                }
            } catch {
                return null;
            } finally {
                this.inflight.delete(key);
            }
        });

        this.inflight.set(key, job);
        return job;
    }

    clearDoc(docKey: string): void {
        const prefix = `${docKey}:`;
        for (const [key, entry] of this.entries.entries()) {
            if (key.startsWith(prefix)) {
                this.totalPixels -= entry.pixels;
                this.entries.delete(key);
            }
        }
    }

    clear(): void {
        this.entries.clear();
        this.totalPixels = 0;
    }

    private evictIfNeeded(): void {
        while (this.totalPixels > this.maxCachePixels && this.entries.size > 0) {
            const oldestKey = this.entries.keys().next().value;
            if (oldestKey === undefined) {
                break;
            }
            const entry = this.entries.get(oldestKey);
            if (entry) {
                this.totalPixels -= entry.pixels;
            }
            this.entries.delete(oldestKey);
        }
    }

    private enqueue<T>(task: () => Promise<T>): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const run = () => {
                this.activeJobs += 1;
                task()
                    .then(resolve, reject)
                    .finally(() => {
                        this.activeJobs -= 1;
                        const next = this.queue.shift();
                        next?.();
                    });
            };

            if (this.activeJobs < MAX_CONCURRENT_PREVIEWS) {
                run();
            } else {
                this.queue.push(run);
            }
        });
    }
}

export function attachPagePreview(pageElement: HTMLElement, previewCanvas: HTMLCanvasElement): void {
    if (pageElement.querySelector('.pdf-page-preview')) {
        return;
    }
    const clone = document.createElement('canvas');
    clone.className = 'pdf-page-preview';
    clone.setAttribute('aria-hidden', 'true');
    clone.width = previewCanvas.width;
    clone.height = previewCanvas.height;
    const ctx = clone.getContext('2d');
    if (ctx) {
        ctx.drawImage(previewCanvas, 0, 0);
    }
    pageElement.prepend(clone);
}

export function removePagePreview(pageElement: HTMLElement): void {
    const existing = pageElement.querySelector('.pdf-page-preview');
    existing?.remove();
}

import type {ViewerHighlightArea} from './viewerTypes';

export type PageSelectionSnapshot = {
    selectedText: string;
    page: number;
    areas: ViewerHighlightArea[];
};

type RectLike = {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
};

/**
 * Merges horizontally adjacent or overlapping rects on roughly the same baseline
 * so a single selected line produces one clean highlight box instead of dozens
 * of span fragments.
 */
export function mergeLineRects(rects: readonly RectLike[], pageRect: RectLike): ViewerHighlightArea[] {
    if (pageRect.width <= 0 || pageRect.height <= 0 || rects.length === 0) {
        return [];
    }

    const normalized = rects
        .filter((rect) => rect.width > 0.5 && rect.height > 0.5)
        .map((rect) => {
            const left = Math.max(0, Math.min(100, ((rect.left - pageRect.left) / pageRect.width) * 100));
            const top = Math.max(0, Math.min(100, ((rect.top - pageRect.top) / pageRect.height) * 100));
            const right = Math.max(left, Math.min(100, ((rect.right - pageRect.left) / pageRect.width) * 100));
            const bottom = Math.max(top, Math.min(100, ((rect.bottom - pageRect.top) / pageRect.height) * 100));
            return {left, top, right, bottom};
        })
        .filter((rect) => rect.right - rect.left > 0.05 && rect.bottom - rect.top > 0.05)
        .sort((a, b) => (Math.abs(a.top - b.top) < 0.6 ? a.left - b.left : a.top - b.top));

    const merged: Array<{ left: number; top: number; right: number; bottom: number }> = [];
    for (const rect of normalized) {
        const prev = merged[merged.length - 1];
        if (
            prev &&
            Math.abs(prev.top - rect.top) <= 0.8 &&
            Math.abs(prev.bottom - rect.bottom) <= 0.8 &&
            rect.left <= prev.right + 1.2
        ) {
            prev.left = Math.min(prev.left, rect.left);
            prev.top = Math.min(prev.top, rect.top);
            prev.right = Math.max(prev.right, rect.right);
            prev.bottom = Math.max(prev.bottom, rect.bottom);
        } else {
            merged.push({...rect});
        }
    }

    return merged.map((rect) => ({
        pageIndex: 0,
        left: rect.left,
        top: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
    }));
}

function findPageElement(node: Node | null, viewerRoot: HTMLElement): HTMLElement | null {
    if (!viewerRoot.contains(node)) return null;
    let current: Node | null = node;
    while (current && current !== viewerRoot) {
        if (current instanceof HTMLElement && current.classList.contains('page') && current.dataset.pageNumber) {
            return current;
        }
        current = current.parentNode;
    }
    return null;
}

/**
 * Reads the current browser text selection if it belongs to a rendered PDF.js
 * page inside `viewerRoot`, returning page-relative percentage areas.
 */
export function readViewerSelection(viewerRoot: HTMLElement): PageSelectionSnapshot | null {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        return null;
    }

    const selectedText = selection.toString().trim();
    if (!selectedText) {
        return null;
    }

    const range = selection.getRangeAt(0);
    const startPage = findPageElement(range.startContainer, viewerRoot);
    const endPage = findPageElement(range.endContainer, viewerRoot);
    if (!startPage || !endPage) return null;

    const pages = startPage === endPage ? [startPage]
        : Array.from(viewerRoot.querySelectorAll<HTMLElement>('.page[data-page-number]'))
            .filter(page => range.intersectsNode(page));
    const areas = pages.flatMap(page => {
        const pageNumber = Number(page.dataset.pageNumber);
        if (!Number.isInteger(pageNumber) || pageNumber < 1) return [];
        const pageRange = range.cloneRange();
        // A cross-page DOM range also contains the page containers and canvas.
        // Clip it to each text layer so those boxes never turn into highlights.
        if (pages.length > 1) {
            const layer = page.querySelector('.textLayer');
            if (!layer) return [];
            if (page !== startPage) pageRange.setStart(layer, 0);
            if (page !== endPage) pageRange.setEnd(layer, layer.childNodes.length);
        }
        return mergeLineRects(Array.from(pageRange.getClientRects()), page.getBoundingClientRect())
            .map(area => ({...area, pageIndex: pageNumber - 1}));
    });

    return areas.length ? {selectedText, page: areas[0].pageIndex + 1, areas} : null;
}

import type {HighlightAreaRecord, ReaderAnnotation} from './annotationModels';

type SelectionAnchor = Pick<ReaderAnnotation, 'page' | 'type' | 'quote' | 'areas'>;

function quoteKey(quote: string | null) {
    // PDF text layers can change whitespace, soft hyphens and CJK compatibility
    // characters when re-rendered. Ignore punctuation at the edge of a sentence.
    const text = (quote ?? '').normalize('NFKC').replace(/[\s\u00ad\u200b]/gu, '');
    return text.length > 5 ? text.replace(/^[“‘「『]+|[。.,!?;”’」』]+$/gu, '') : text;
}

function covered(area: HighlightAreaRecord, fragments: HighlightAreaRecord[]) {
    if (area.width <= 0 || area.height <= 0) return false;
    let width = 0;
    for (const other of fragments) {
        if (area.pageIndex !== other.pageIndex) continue;
        const overlap = Math.min(area.top + area.height, other.top + other.height) - Math.max(area.top, other.top);
        if (overlap < Math.max(area.height, other.height) * 0.65) continue;
        width += Math.max(0, Math.min(area.left + area.width, other.left + other.width) - Math.max(area.left, other.left));
    }
    return width >= area.width * 0.8;
}

/** Compare within one document. Requiring coverage in both directions avoids
 * treating a short excerpt inside a longer passage as the same selection. */
export function sameSelection(left: SelectionAnchor, right: SelectionAnchor) {
    if (left.page !== right.page || left.type !== right.type || !left.areas.length || !right.areas.length) return false;
    const quote = quoteKey(left.quote);
    return Boolean(quote) && quote === quoteKey(right.quote)
        && left.areas.every(area => covered(area, right.areas))
        && right.areas.every(area => covered(area, left.areas));
}

// Old versions could leave an empty copy on top of a written note. Keep all
// records accessible in the list, but prefer the one with the reader's text.
function preferred(matches: ReaderAnnotation[]) {
    return matches.reduce<ReaderAnnotation | undefined>((best, item) => {
        if (!best) return item;
        if (Boolean(item.text?.trim()) !== Boolean(best.text?.trim())) return item.text?.trim() ? item : best;
        return item.updatedAt > best.updatedAt ? item : best;
    }, undefined);
}

export function selectionAnnotation(annotations: ReaderAnnotation[], anchor: SelectionAnchor) {
    const match = preferred(annotations.filter(item => sameSelection(item, anchor)));
    if (match || !anchor.areas.some(area => area.pageIndex !== anchor.page - 1)) return match;

    // Older readers kept the whole cross-page quote but only the first page's
    // rectangles. Require the full quote and an exact first-page match.
    const firstPage = {...anchor, areas: anchor.areas.filter(area => area.pageIndex === anchor.page - 1)};
    return preferred(annotations.filter(item => item.id !== null && sameSelection(item, firstPage)));
}

export function noteAtPoint(annotations: ReaderAnnotation[], pageIndex: number, x: number, y: number) {
    return preferred(annotations.filter(item => item.type === 'note' && item.areas.some(area =>
        area.pageIndex === pageIndex && x >= area.left && x <= area.left + area.width
        && y >= area.top && y <= area.top + area.height,
    )));
}

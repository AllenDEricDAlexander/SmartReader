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

// A drag in the viewer has no style yet. A write, on the other hand, has a
// specific kind and must still match that kind for idempotent creation.
type SelectionQuery = Omit<SelectionAnchor, 'type'> & {type?: ReaderAnnotation['type']};

/** Compare within one document. Requiring coverage in both directions avoids
 * treating a short excerpt inside a longer passage as the same selection. */
export function sameSelection(left: SelectionAnchor, right: SelectionQuery) {
    if (left.page !== right.page || (right.type && left.type !== right.type) || !left.areas.length || !right.areas.length) return false;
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

export function selectionAnnotation(annotations: ReaderAnnotation[], anchor: SelectionQuery) {
    const match = preferred(annotations.filter(item => sameSelection(item, anchor)));
    if (match || !anchor.areas.some(area => area.pageIndex !== anchor.page - 1)) return match;

    // Older readers kept the whole cross-page quote but only the first page's
    // rectangles. Require the full quote and an exact first-page match.
    const firstPage = {...anchor, areas: anchor.areas.filter(area => area.pageIndex === anchor.page - 1)};
    return preferred(annotations.filter(item => item.id !== null && sameSelection(item, firstPage)));
}

/** Return the clicked fragment for positioning, but edit the entire record.
 * Give the painted baseline a small hit margin without stealing adjacent text. */
export function annotationAtPoint(
    annotations: ReaderAnnotation[], pageIndex: number, x: number, y: number, margin = 0,
) {
    const hits = new Map<ReaderAnnotation, HighlightAreaRecord>();
    const lines: ReaderAnnotation[] = [];
    for (const item of annotations) {
        for (const area of item.areas) {
            if (area.pageIndex !== pageIndex || x < area.left || x > area.left + area.width || y < area.top) continue;
            const distance = area.top + area.height - y;
            if (item.type === 'underline' && Math.abs(distance) <= margin) lines.push(item);
            else if (distance < 0) continue;
            hits.set(item, area);
            break;
        }
    }
    const annotation = preferred(lines.length ? lines : [...hits.keys()]);
    return annotation && {annotation, area: hits.get(annotation)!};
}

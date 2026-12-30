import type {ViewerOutlineItem} from '../viewer/viewerTypes';

export type OutlineSearchMatch = {
    item: ViewerOutlineItem;
    ancestors: ViewerOutlineItem[];
};

function searchText(value: string): string {
    return value.normalize('NFKC').trim().toLowerCase();
}

/** Search the original tree, including descendants hidden by collapsed branches. */
export function findOutlineMatches(items: ViewerOutlineItem[], query: string): OutlineSearchMatch[] {
    const needle = searchText(query);
    if (!needle) return [];
    const matches: OutlineSearchMatch[] = [];
    function visit(nodes: ViewerOutlineItem[], ancestors: ViewerOutlineItem[]) {
        for (const item of nodes) {
            if (searchText(item.title).includes(needle)) matches.push({item, ancestors});
            visit(item.children, [...ancestors, item]);
        }
    }
    visit(items, []);
    return matches;
}

export function canJumpToOutlineItem(item: ViewerOutlineItem, pageCount?: number | null): boolean {
    return item.page !== null && Number.isSafeInteger(item.page) && item.page > 0 &&
        (pageCount == null || item.page <= pageCount);
}

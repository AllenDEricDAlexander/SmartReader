import type {PersistedPdfOutlineItem} from '../persistence/persistenceApi';
import type {ViewerOutlineItem} from '../viewer/viewerTypes';

type OutlineRow = {title: string; page: string; depth: number};
export type OutlineDraft = {rows: OutlineRow[]; selected: number};
export type OutlineAction = 'add' | 'child' | 'up' | 'down' | 'indent' | 'outdent' | 'remove' | 'removeBranch';

export function outlineTree(items: PersistedPdfOutlineItem[]): ViewerOutlineItem[] {
    const roots: ViewerOutlineItem[] = [];
    const levels = [roots];
    for (const [index, {title, page, depth}] of items.entries()) {
        if (!Number.isSafeInteger(depth) || depth < 0 || depth >= levels.length || !title.trim()
            || (page !== null && (!Number.isSafeInteger(page) || page < 1))) {
            throw new Error('自定义目录格式无效。');
        }
        const item: ViewerOutlineItem = {id: 'custom-' + index, title, page, children: []};
        levels[depth].push(item);
        levels.length = depth + 1;
        levels.push(item.children);
    }
    return roots;
}

export function startOutlineDraft(items: ViewerOutlineItem[], currentPage: number, picked?: ViewerOutlineItem): OutlineDraft {
    const rows: OutlineRow[] = [];
    let selected = 0;
    function visit(nodes: ViewerOutlineItem[], depth: number) {
        for (const node of nodes) {
            if (node === picked) selected = rows.length;
            rows.push({title: node.title, page: node.page === null ? '' : String(node.page), depth});
            visit(node.children, depth + 1);
        }
    }
    visit(items, 0);
    if (!rows.length) rows.push({title: '', page: String(currentPage), depth: 0});
    if (!picked) selected = Math.max(0, rows.findIndex(row => row.page === String(currentPage)));
    return {rows, selected};
}

export function validTarget(value: string, pageCount: number) {
    return /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= pageCount;
}

export function validateOutline(rows: OutlineRow[], pageCount: number) {
    const items: PersistedPdfOutlineItem[] = [];
    for (const [index, row] of rows.entries()) {
        const title = row.title.trim();
        const page = row.page.trim();
        if (!title) return {index, message: '请输入章节标题。'};
        if (page && !validTarget(page, pageCount)) {
            return {index, message: `页码应为 1 到 ${pageCount} 的整数，留空可设为分组。`};
        }
        items.push({title, depth: row.depth, page: page ? Number(page) : null});
    }
    return {items};
}

/** Every chapter and all of its descendants occupy a contiguous range. */
function branchEnd(rows: OutlineRow[], start: number) {
    let end = start + 1;
    while (end < rows.length && rows[end].depth > rows[start].depth) end++;
    return end;
}

export function outlinePosition({rows, selected}: OutlineDraft) {
    const depth = rows[selected]?.depth ?? 0;
    const end = rows.length ? branchEnd(rows, selected) : 0;
    let previous = selected - 1;
    while (previous >= 0 && rows[previous].depth > depth) previous--;
    return {
        depth, previous, end,
        canMoveUp: rows[previous]?.depth === depth,
        canMoveDown: rows[end]?.depth === depth,
        descendants: Math.max(0, end - selected - 1),
    };
}

export function changeOutline(draft: OutlineDraft, action: OutlineAction, currentPage: number): OutlineDraft {
    const {rows, selected} = draft;
    const {depth, previous, end, canMoveUp, canMoveDown} = outlinePosition(draft);
    const next = rows.slice();
    if (action === 'add' || action === 'child') {
        next.splice(end, 0, {title: '', page: String(currentPage), depth: action === 'child' && rows.length ? depth + 1 : depth});
        return {rows: next, selected: end};
    }
    if (!rows.length) return draft;
    const branch = next.splice(selected, end - selected);
    if (action === 'remove' || action === 'removeBranch') {
        if (action === 'remove') {
            next.splice(selected, 0, ...branch.slice(1).map(row => ({...row, depth: row.depth - 1})));
        }
        return {rows: next, selected: Math.max(0, Math.min(selected, next.length - 1))};
    }
    let target = selected;
    let change = 0;
    if (action === 'up' && canMoveUp) target = previous;
    else if (action === 'down' && canMoveDown) target = branchEnd(rows, end) - branch.length;
    else if (action === 'indent' && canMoveUp) change = 1;
    else if (action === 'outdent' && depth > 0) {
        // Put the promoted branch after its parent so later siblings keep their parent.
        while (target < next.length && next[target].depth >= depth) target++;
        change = -1;
    } else return draft;
    next.splice(target, 0, ...branch.map(row => ({...row, depth: row.depth + change})));
    return {rows: next, selected: target};
}

export function shiftOutlinePages(rows: OutlineRow[], from: number, offset: string, pageCount: number) {
    const delta = Number(offset);
    if (!/^[+-]?\d+$/.test(offset.trim()) || !Number.isSafeInteger(delta) || !delta) {
        return {message: '请输入非零整数，例如 +2 或 -1。'};
    }
    const next = rows.slice();
    let changed = 0;
    for (let i = from; i < rows.length; i++) {
        const row = rows[i];
        const page = row.page.trim();
        if (!page) continue;
        const target = Number(page) + delta;
        if (!validTarget(page, Number.MAX_SAFE_INTEGER) || target < 1 || target > pageCount) {
            return {message: `第 ${i + 1} 项页码无效或调整后超出 1 到 ${pageCount} 页，未作更改。`};
        }
        next[i] = {...row, page: String(target)};
        changed++;
    }
    return changed ? {rows: next} : {message: '所选范围内没有可调整的页码。'};
}

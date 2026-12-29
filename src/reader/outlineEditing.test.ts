import {describe, expect, it} from 'vitest';
import {
    changeOutline, type OutlineDraft, outlineTree, shiftOutlinePages, startOutlineDraft, validateOutline,
} from './outlineEditing';

const items = [
    {title: 'A', page: null, depth: 0},
    {title: 'B', page: 2, depth: 1},
    {title: 'C', page: 3, depth: 2},
    {title: 'D', page: 4, depth: 1},
    {title: 'E', page: 7, depth: 0},
    {title: 'F', page: 7, depth: 1},
];

function draft(page = 1) {
    return startOutlineDraft(outlineTree(items), page);
}

function structure({rows}: OutlineDraft) {
    return rows.map(({title, depth}) => title + depth).join(' ');
}

describe('PDF outline editing', () => {
    it('round trips ordered groups and repeated target pages and selects the first matching item', () => {
        const {selected, rows} = draft(7);
        expect(selected).toBe(4);
        expect(validateOutline(rows, 7)).toEqual({items});
        expect(outlineTree(items)[0].children[0].children[0]).toMatchObject({title: 'C', page: 3});
        expect(outlineTree([])).toEqual([]);
        expect(startOutlineDraft([], 4)).toEqual({rows: [{title: '', page: '4', depth: 0}], selected: 0});
        expect(() => outlineTree([items[2]])).toThrow();
        expect(() => outlineTree([items[0], items[2]])).toThrow();
        expect(() => outlineTree([{...items[0], page: 0}])).toThrow();
    });

    it('moves whole branches between siblings without changing children or the embedded outline', () => {
        const original = draft(2);
        const moved = changeOutline(original, 'down', 1);
        expect(structure(moved)).toBe('A0 D1 B1 C2 E0 F1');
        expect(moved.selected).toBe(2);
        expect(changeOutline(moved, 'down', 1)).toBe(moved);
        expect(changeOutline(moved, 'up', 1)).toEqual(original);
        expect(changeOutline(original, 'up', 1)).toBe(original);
        expect(structure(original)).toBe('A0 B1 C2 D1 E0 F1');
        expect(structure(changeOutline(draft(), 'down', 1))).toBe('E0 F1 A0 B1 C2 D1');
    });

    it('reparents a subtree without adopting unrelated siblings, and inserts after descendants', () => {
        const promoted = changeOutline(draft(2), 'outdent', 1);
        expect(structure(promoted)).toBe('A0 D1 B0 C1 E0 F1');
        expect(promoted.selected).toBe(2);
        expect(structure(changeOutline(promoted, 'indent', 1))).toBe('A0 D1 B1 C2 E0 F1');
        expect(structure(changeOutline(draft(7), 'indent', 1))).toBe('A0 B1 C2 D1 E1 F2');
        expect(structure(changeOutline(draft(2), 'add', 1))).toBe('A0 B1 C2 1 D1 E0 F1');
        expect(structure(changeOutline(draft(2), 'child', 1))).toBe('A0 B1 C2 2 D1 E0 F1');
        expect(structure(changeOutline(draft(), 'remove', 1))).toBe('B0 C1 D0 E0 F1');
        expect(structure(changeOutline(draft(), 'removeBranch', 1))).toBe('E0 F1');
        const empty = changeOutline(startOutlineDraft([], 1), 'remove', 1);
        expect(empty).toEqual({rows: [], selected: 0});
        expect(changeOutline(empty, 'add', 6)).toEqual(startOutlineDraft([], 6));
    });

    it('requires nonempty titles and only accepts absolute integer pages in the PDF or an empty group', () => {
        const row = {title: '  Title  ', page: '1', depth: 0};
        expect(validateOutline([row], 7)).toEqual({items: [{title: 'Title', page: 1, depth: 0}]});
        expect(validateOutline([{...row, title: ' '}], 7).index).toBe(0);
        for (const page of ['0', '8', '-1', '2.5', '2e0', 'NaN']) {
            expect(validateOutline([row, {...row, page}], 7).index).toBe(1);
        }
    });

    it('applies a signed offset to all targets or a suffix and rejects out-of-range shifts atomically', () => {
        const {rows} = draft();
        const shifted = shiftOutlinePages(rows, 0, '+2', 9);
        expect(shifted.rows?.map(row => row.page)).toEqual(['', '4', '5', '6', '9', '9']);
        expect(shiftOutlinePages(rows, 3, '-3', 7).rows?.map(row => row.page)).toEqual(['', '2', '3', '1', '4', '4']);
        for (const invalid of ['+1', '-2', '0', '1.5', 'x', '']) {
            expect(shiftOutlinePages(rows, 0, invalid, 7).rows).toBeUndefined();
        }
        expect(rows).toEqual(draft().rows);
    });
});

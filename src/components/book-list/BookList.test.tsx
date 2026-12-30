import {act, fireEvent, render, screen, within} from '@testing-library/react';
import {type ComponentProps, useState} from 'react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {BookList, type BookListColumn, type BookListItem} from './BookList';
import {BookListMenu} from './BookListMenu';
import {bookListColumnsStorageKey} from './bookListColumns';
import {useBookListPagination} from './useBookListPagination';

const columns: BookListColumn[] = ['selection', 'name', 'authors', 'journal', 'path', 'opened', 'progress', 'page', 'tags', 'actions'];
const items: BookListItem<string>[] = Array.from({length: 53}, (_, index) => ({
    key: `book-${index + 1}`, source: `book-${index + 1}`, name: `论文 ${index + 1}.pdf`,
    authors: ['作者甲', '作者乙'], journal: '科研期刊', path: `/papers/book-${index + 1}.pdf`,
    lastOpenedAt: '2026-12-01T00:00:00Z', progress: 0.5, lastPage: 5, pageCount: 10,
}));

type ListProps = ComponentProps<typeof BookList<string>>;
const preferenceValues = new Map<string, string>();
const preferenceStorage: Storage = {
    get length() {return preferenceValues.size;},
    clear: () => preferenceValues.clear(),
    getItem: (key) => preferenceValues.get(key) ?? null,
    key: (index) => [...preferenceValues.keys()][index] ?? null,
    removeItem: (key) => {preferenceValues.delete(key);},
    setItem: (key, value) => {preferenceValues.set(key, value);},
};

function listProps(overrides: Partial<ListProps> = {}): ListProps {
    return {
        items: items.slice(0, 1), columns, label: '最近文件列表',
        pagination: {page: 1, pageSize: 10, total: 1, onPageChange: vi.fn(), onPageSizeChange: vi.fn()},
        ...overrides,
    };
}

function PaginatedList() {
    const [selected, setSelected] = useState(new Set<string>());
    const page = useBookListPagination(items, 'all');
    return <>
        <output aria-label="已选文件">{[...selected].join(',')}</output>
        <BookList {...listProps()} items={page.items} pagination={page.pagination}
            selection={{selectedKeys: selected,
                onChange: (item, checked) => setSelected((current) => {
                    const next = new Set(current);
                    if (checked) next.add(item.key); else next.delete(item.key);
                    return next;
                }),
                onSelectPage: (checked) => setSelected((current) => {
                    const next = new Set(current);
                    for (const item of page.items) checked ? next.add(item.key) : next.delete(item.key);
                    return next;
                }),
            }}/>
    </>;
}

beforeEach(() => {
    // Node can expose an unavailable localStorage; isolate these preference tests with the Storage contract.
    preferenceValues.clear();
    vi.stubGlobal('localStorage', preferenceStorage);
});
afterEach(() => {
    vi.restoreAllMocks();
    preferenceValues.clear();
    vi.unstubAllGlobals();
});

describe('BookList column management', () => {
    it('keeps every default column and exposes only optional columns as menu checkboxes', () => {
        render(<BookList {...listProps()}/>);
        expect(screen.getAllByRole('columnheader')).toHaveLength(10);
        expect(screen.getByRole('columnheader', {name: '文件名'})).toBeInTheDocument();
        expect(screen.getByRole('columnheader', {name: '操作'})).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', {name: '设置显示列'}));
        const menu = screen.getByRole('menu', {name: '显示列'});
        expect(within(menu).getAllByRole('menuitemcheckbox')).toHaveLength(7);
        for (const item of within(menu).getAllByRole('menuitemcheckbox')) expect(item).toHaveAttribute('aria-checked', 'true');
        expect(within(menu).queryByRole('menuitemcheckbox', {name: '文件名'})).not.toBeInTheDocument();
        expect(within(menu).queryByRole('menuitemcheckbox', {name: '选择'})).not.toBeInTheDocument();
        expect(within(menu).queryByRole('menuitemcheckbox', {name: '操作'})).not.toBeInTheDocument();

        fireEvent.click(within(menu).getByRole('menuitemcheckbox', {name: '作者'}));
        expect(screen.queryByRole('columnheader', {name: '作者'})).not.toBeInTheDocument();
        expect(screen.queryByText('作者甲、作者乙')).not.toBeInTheDocument();
        expect(within(menu).getByRole('menuitemcheckbox', {name: '作者'})).toHaveAttribute('aria-checked', 'false');
        expect(window.localStorage.getItem(bookListColumnsStorageKey)).toBe('["authors"]');

        fireEvent.click(within(menu).getByRole('menuitem', {name: '还原默认列'}));
        expect(screen.getAllByRole('columnheader')).toHaveLength(10);
        expect(window.localStorage.getItem(bookListColumnsStorageKey)).toBe('[]');
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: '设置显示列'})).toHaveFocus();
    });

    it('shares column preferences between recent, favorite and library views without applying them to compact lists', () => {
        const {rerender} = render(<>
            <BookList {...listProps()}/>
            <BookList {...listProps({label: '收藏文件列表'})}/>
            <BookList {...listProps({label: '首页最近阅读', compact: true, pagination: undefined})}/>
        </>);
        const recent = screen.getByRole('table', {name: '最近文件列表'});
        const favorite = screen.getByRole('table', {name: '收藏文件列表'});
        const compact = screen.getByRole('table', {name: '首页最近阅读'});
        fireEvent.click(within(recent).getByRole('button', {name: '设置显示列'}));
        fireEvent.click(screen.getByRole('menuitemcheckbox', {name: '本地路径'}));
        expect(within(recent).queryByRole('columnheader', {name: '本地路径'})).not.toBeInTheDocument();
        expect(within(favorite).queryByRole('columnheader', {name: '本地路径'})).not.toBeInTheDocument();
        expect(within(compact).getByRole('columnheader', {name: '本地路径'})).toBeInTheDocument();
        expect(within(compact).queryByRole('button', {name: '设置显示列'})).not.toBeInTheDocument();

        rerender(<BookList key="library" {...listProps({label: '文献列表'})}/>);
        expect(screen.queryByRole('columnheader', {name: '本地路径'})).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '设置显示列'}));
        fireEvent.click(screen.getByRole('menuitem', {name: '还原默认列'}));
        expect(screen.getByRole('columnheader', {name: '本地路径'})).toBeInTheDocument();
    });

    it.each(['{invalid', '{"authors":false}', '[null,23]'])('uses the defaults for invalid stored preferences: %s', (preference) => {
        window.localStorage.setItem(bookListColumnsStorageKey, preference);
        render(<BookList {...listProps()}/>);
        expect(screen.getAllByRole('columnheader')).toHaveLength(10);
        expect(screen.getByRole('button', {name: '设置显示列'})).toBeEnabled();
    });

    it('filters unknown and mandatory columns before applying or saving preferences', () => {
        window.localStorage.setItem(bookListColumnsStorageKey, JSON.stringify(['authors', 'name', 'selection', 'actions', 'unknown', {path: 'private'}]));
        render(<BookList {...listProps()}/>);
        expect(screen.queryByRole('columnheader', {name: '作者'})).not.toBeInTheDocument();
        expect(screen.getByRole('columnheader', {name: '文件名'})).toBeInTheDocument();
        expect(screen.getByRole('columnheader', {name: '操作'})).toBeInTheDocument();
        expect(screen.getAllByRole('columnheader')).toHaveLength(9);
        fireEvent.click(screen.getByRole('button', {name: '设置显示列'}));
        fireEvent.click(screen.getByRole('menuitemcheckbox', {name: '来源期刊／会议'}));
        expect(window.localStorage.getItem(bookListColumnsStorageKey)).toBe('["authors","journal"]');
    });

    it('keeps column changes usable when preference storage cannot be read or written', () => {
        vi.spyOn(preferenceStorage, 'getItem').mockImplementation(() => {throw new Error('Unavailable');});
        vi.spyOn(preferenceStorage, 'setItem').mockImplementation(() => {throw new Error('Unavailable');});
        render(<BookList {...listProps()}/>);
        expect(screen.getAllByRole('columnheader')).toHaveLength(10);
        fireEvent.click(screen.getByRole('button', {name: '设置显示列'}));
        fireEvent.click(screen.getByRole('menuitemcheckbox', {name: '标签'}));
        expect(screen.queryByRole('columnheader', {name: '标签'})).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('menuitem', {name: '还原默认列'}));
        expect(screen.getByRole('columnheader', {name: '标签'})).toBeInTheDocument();
    });

    it('accepts known preference changes from another window and restores columns when storage is cleared', () => {
        render(<BookList {...listProps()}/>);
        act(() => window.dispatchEvent(new StorageEvent('storage', {key: 'unrelated', newValue: '["authors"]'})));
        expect(screen.getByRole('columnheader', {name: '作者'})).toBeInTheDocument();
        act(() => window.dispatchEvent(new StorageEvent('storage', {key: bookListColumnsStorageKey, newValue: '["authors","actions"]'})));
        expect(screen.queryByRole('columnheader', {name: '作者'})).not.toBeInTheDocument();
        expect(screen.getByRole('columnheader', {name: '操作'})).toBeInTheDocument();
        act(() => window.dispatchEvent(new StorageEvent('storage', {key: null, newValue: null})));
        expect(screen.getByRole('columnheader', {name: '作者'})).toBeInTheDocument();
    });

    it('retains menu keyboard navigation, internal scrolling, dismissal and trigger focus', () => {
        render(<BookList {...listProps()}/>);
        const trigger = screen.getByRole('button', {name: '设置显示列'});
        fireEvent.click(trigger);
        const menu = screen.getByRole('menu', {name: '显示列'});
        const authors = within(menu).getByRole('menuitemcheckbox', {name: '作者'});
        expect(authors).toHaveFocus();
        fireEvent.keyDown(menu, {key: 'ArrowDown'});
        expect(within(menu).getByRole('menuitemcheckbox', {name: '来源期刊／会议'})).toHaveFocus();
        fireEvent.keyDown(menu, {key: 'End'});
        expect(within(menu).getByRole('menuitem', {name: '还原默认列'})).toHaveFocus();
        fireEvent.keyDown(menu, {key: 'ArrowDown'});
        expect(authors).toHaveFocus();
        fireEvent.keyDown(menu, {key: 'ArrowUp'});
        expect(within(menu).getByRole('menuitem', {name: '还原默认列'})).toHaveFocus();
        fireEvent.keyDown(menu, {key: 'Home'});
        expect(authors).toHaveFocus();
        trigger.focus();
        fireEvent.click(authors);
        expect(authors).toHaveFocus();
        fireEvent.scroll(menu);
        expect(menu).toBeInTheDocument();
        fireEvent.keyDown(menu, {key: 'Escape'});
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
        fireEvent.click(trigger);
        fireEvent.keyDown(screen.getByRole('menu'), {key: 'Tab'});
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
        fireEvent.click(trigger);
        fireEvent.pointerDown(document.body);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        fireEvent.click(trigger);
        fireEvent.scroll(window);
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    it('keeps each clicked column checkbox focused when the browser does not focus clicked buttons', () => {
        render(<BookList {...listProps()}/>);
        const trigger = screen.getByRole('button', {name: '设置显示列'});
        fireEvent.click(trigger);
        const menu = screen.getByRole('menu', {name: '显示列'});
        for (const checkbox of within(menu).getAllByRole('menuitemcheckbox')) {
            trigger.focus();
            fireEvent.click(checkbox);
            expect(checkbox).toHaveFocus();
            expect(checkbox).toHaveAttribute('aria-checked', 'false');
        }
        fireEvent.keyDown(document.activeElement ?? document.body, {key: 'Escape'});
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
    });

    it('keeps clicked row-tag menu options focused and returns focus after Escape', () => {
        const onSelect = vi.fn();
        render(<BookListMenu name="论文标签" triggerLabel="编辑标签" menuLabel="标签"
            actions={[
                {label: '标签甲', checked: false, keepOpen: true, onSelect},
                {label: '标签乙', checked: false, keepOpen: true, onSelect},
            ]}/>);
        const trigger = screen.getByRole('button', {name: '编辑标签'});
        fireEvent.click(trigger);
        const tag = screen.getByRole('menuitemcheckbox', {name: '标签乙'});
        trigger.focus();
        fireEvent.click(tag);
        expect(tag).toHaveFocus();
        expect(onSelect).toHaveBeenCalledOnce();
        fireEvent.keyDown(document.activeElement ?? document.body, {key: 'Escape'});
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
    });

    it('offers the same menu beside a list without an actions header and updates detail spans', () => {
        render(<BookList {...listProps({columns: ['name', 'authors'], renderDetails: () => <span>详情</span>})}/>);
        fireEvent.click(screen.getByRole('button', {name: '设置显示列'}));
        expect(screen.getAllByRole('menuitemcheckbox')).toHaveLength(1);
        fireEvent.click(screen.getByRole('menuitemcheckbox', {name: '作者'}));
        expect(screen.getByText('详情').closest('td')).toHaveAttribute('colspan', '1');
    });

    it('does not add column controls or apply preferences to lists without pagination', () => {
        window.localStorage.setItem(bookListColumnsStorageKey, '["authors"]');
        render(<BookList {...listProps({pagination: undefined})}/>);
        expect(screen.queryByRole('button', {name: '设置显示列'})).not.toBeInTheDocument();
        expect(screen.getByRole('columnheader', {name: '作者'})).toBeInTheDocument();
    });

    it('preserves full long field values for accessible names and native tooltips', () => {
        const item = {...items[0], name: '研究论文'.repeat(80), subtitle: '论文摘要'.repeat(80),
            authors: ['作者'.repeat(80)], journal: '来源期刊'.repeat(80), path: '/papers/' + 'very-long-name/'.repeat(50)};
        render(<BookList {...listProps({items: [item], onOpen: vi.fn()})}/>);
        expect(screen.getByRole('button', {name: `打开 ${item.name}`})).toHaveAttribute('title', item.name);
        expect(screen.getByText(item.subtitle)).toHaveAttribute('title', item.subtitle);
        expect(screen.getByText(item.authors[0])).toHaveAttribute('title', item.authors[0]);
        expect(screen.getByText(item.journal)).toHaveAttribute('title', item.journal);
        expect(screen.getByText(item.path)).toHaveAttribute('title', item.path);
    });
});

describe('BookList pagination and selection', () => {
    it('does not reset a scrolling element during the initial render', () => {
        const scrollTop = vi.spyOn(Element.prototype, 'scrollTop', 'set');
        render(<PaginatedList/>);
        expect(scrollTop).not.toHaveBeenCalled();
    });

    it('resets only its vertical scroll when the page or page size changes, preserving horizontal position, focus and selection', () => {
        render(<PaginatedList/>);
        const wrap = screen.getByRole('table', {name: '最近文件列表'}).closest<HTMLDivElement>('.book-list-table-wrap')!;
        wrap.scrollTop = 572;
        wrap.scrollLeft = 135;
        fireEvent.click(screen.getByRole('checkbox', {name: '选择 论文 1.pdf'}));
        expect(wrap.scrollTop).toBe(572);
        fireEvent.click(screen.getByRole('button', {name: '设置显示列'}));
        fireEvent.click(screen.getByRole('menuitemcheckbox', {name: '作者'}));
        expect(wrap.scrollTop).toBe(572);
        fireEvent.keyDown(screen.getByRole('menu'), {key: 'Escape'});

        const next = screen.getByRole('button', {name: '下一页'});
        next.focus();
        fireEvent.click(next);
        expect(screen.getByRole('button', {name: '第 2 页'})).toHaveAttribute('aria-current', 'page');
        expect(wrap.scrollTop).toBe(0);
        expect(wrap.scrollLeft).toBe(135);
        expect(next).toHaveFocus();
        expect(screen.getByLabelText('已选文件')).toHaveTextContent('book-1');

        wrap.scrollTop = 400;
        fireEvent.click(screen.getByRole('button', {name: '第 2 页'}));
        expect(wrap.scrollTop).toBe(400);
        expect(wrap.scrollLeft).toBe(135);

        const pageSize = screen.getByRole('combobox', {name: '每页条数'});
        pageSize.focus();
        fireEvent.change(pageSize, {target: {value: '20'}});
        expect(wrap.scrollTop).toBe(0);
        expect(wrap.scrollLeft).toBe(135);
        expect(pageSize).toHaveFocus();
        expect(screen.getByRole('checkbox', {name: '选择 论文 1.pdf'})).toBeChecked();
    });

    it('jumps to the first and last page, keeps selections across pages and leaves paging unchanged after a column toggle', () => {
        render(<PaginatedList/>);
        expect(screen.getByRole('button', {name: '第一页'})).toBeDisabled();
        expect(screen.getByRole('button', {name: '上一页'})).toBeDisabled();
        fireEvent.click(screen.getByRole('checkbox', {name: '选择当前页全部文件'}));
        expect(screen.getByLabelText('已选文件')).toHaveTextContent('book-1,book-2,book-3,book-4,book-5,book-6,book-7,book-8,book-9,book-10');
        fireEvent.click(screen.getByRole('button', {name: '最后一页'}));
        expect(screen.getByRole('button', {name: '第 6 页'})).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('checkbox', {name: '选择 论文 53.pdf'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '最后一页'})).toBeDisabled();
        expect(screen.getByRole('button', {name: '下一页'})).toBeDisabled();
        fireEvent.click(screen.getByRole('checkbox', {name: '选择 论文 53.pdf'}));
        fireEvent.click(screen.getByRole('button', {name: '设置显示列'}));
        fireEvent.click(screen.getByRole('menuitemcheckbox', {name: '作者'}));
        expect(screen.getByRole('button', {name: '第 6 页'})).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('checkbox', {name: '选择 论文 53.pdf'})).toBeChecked();
        fireEvent.keyDown(screen.getByRole('menu'), {key: 'Escape'});
        fireEvent.click(screen.getByRole('button', {name: '第一页'}));
        expect(screen.getByRole('checkbox', {name: '选择当前页全部文件'})).toBeChecked();
        expect(screen.getByRole('checkbox', {name: '选择 论文 1.pdf'})).toBeChecked();
        expect(screen.getByLabelText('已选文件')).toHaveTextContent('book-53');
        fireEvent.click(screen.getByRole('button', {name: '下一页'}));
        expect(screen.getByRole('checkbox', {name: '选择当前页全部文件'})).not.toBeChecked();
        fireEvent.click(screen.getByRole('button', {name: '上一页'}));
        expect(screen.getByRole('button', {name: '第 1 页'})).toHaveAttribute('aria-current', 'page');
        fireEvent.change(screen.getByRole('combobox', {name: '每页条数'}), {target: {value: '50'}});
        expect(screen.getByRole('button', {name: '第 1 页'})).toHaveAttribute('aria-current', 'page');
        fireEvent.click(screen.getByRole('button', {name: '最后一页'}));
        expect(screen.getByRole('button', {name: '第 2 页'})).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('checkbox', {name: '选择 论文 53.pdf'})).toBeChecked();
    });

    it('handles an empty page and excludes disabled rows from select-all', () => {
        const onSelectPage = vi.fn();
        const {rerender} = render(<BookList {...listProps({items: [],
            pagination: {page: 1, pageSize: 10, total: 0, onPageChange: vi.fn(), onPageSizeChange: vi.fn()},
            selection: {selectedKeys: new Set(), onChange: vi.fn(), onSelectPage},
        })}/>);
        expect(screen.getByText('共 0 条记录')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '上一页'})).toBeDisabled();
        expect(screen.getByRole('button', {name: '下一页'})).toBeDisabled();
        expect(screen.queryByRole('button', {name: '第一页'})).not.toBeInTheDocument();
        expect(screen.getByRole('checkbox', {name: '选择当前页全部文件'})).toBeDisabled();
        rerender(<BookList {...listProps({selection: {
            selectedKeys: new Set(), onChange: vi.fn(), onSelectPage, isDisabled: () => true,
        }})}/>);
        expect(screen.getByRole('checkbox', {name: '选择当前页全部文件'})).toBeDisabled();
        expect(screen.getByRole('checkbox', {name: '选择 论文 1.pdf'})).toBeDisabled();
        expect(onSelectPage).not.toHaveBeenCalled();
    });

    it('keeps row menus usable independently of the column menu', () => {
        const onSelect = vi.fn();
        render(<BookList {...listProps({renderActions: (item) => <BookListMenu name={item.name}
            actions={[{label: '定位文件', onSelect}]}/>})}/>);
        const trigger = screen.getByRole('button', {name: '更多操作 论文 1.pdf'});
        fireEvent.click(trigger);
        fireEvent.click(screen.getByRole('menuitem', {name: '定位文件'}));
        expect(onSelect).toHaveBeenCalledOnce();
        expect(screen.queryByRole('menu')).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
    });
});

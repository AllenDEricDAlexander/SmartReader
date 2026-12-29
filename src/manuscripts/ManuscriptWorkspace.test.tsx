import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {EditorView} from '@codemirror/view';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {exportContents} from './BookExportDialog';
import BookShelf from './BookShelf';
import {bookFiles, type BookSnapshot} from './bookFiles';
import {BookSession} from './bookSession';
import ManuscriptWorkspace from './ManuscriptWorkspace';
import {recentBooks, rememberBook} from './recentBooks';

function fixture(): BookSnapshot {
    return {root: '/local/写作手册', entry: null, files: [
        {path:'book.toml', text:'[book]\ntitle = "写作手册"\n', revision:'1'},
        {path:'src/SUMMARY.md', text:'# Summary\n\n- [开篇](intro.md)\n- [正文](work.md)\n    - [练习](task.md)\n', revision:'2'},
        {path:'src/intro.md', text:'# 开篇\n\n[参阅正文](work.md)', revision:'3'},
        {path:'src/work.md', text:'# 正文\n\n## 写作步骤\n\n先记录想法。', revision:'4'},
        {path:'src/task.md', text:'# 练习\n', revision:'5'},
        {path:'src/extra.md', text:'# 未发布\n', revision:'6'},
    ]};
}
const button = (name: string) => screen.getByRole('button', {name});

beforeEach(() => {
    const items = new Map<string, string>();
    vi.stubGlobal('localStorage', {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => items.set(key, value),
    });
});
afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('我的书稿', () => {
    it('opens a local project, remembers the last chapter and removes only its recent entry', async () => {
        const disk = fixture();
        const open = vi.spyOn(bookFiles, 'open').mockResolvedValue(disk);
        const choose = vi.spyOn(bookFiles, 'chooseFolder').mockResolvedValue(disk.root);
        const onOpen = vi.fn<(session: BookSession) => void>();
        const shelf = render(<BookShelf onOpen={onOpen}/>);
        fireEvent.click(button('打开文件夹'));
        await waitFor(() => expect(onOpen).toHaveBeenCalledOnce());
        const session = onOpen.mock.calls[0][0];
        expect(choose).toHaveBeenCalledOnce();
        expect(open).toHaveBeenCalledWith(disk.root);
        expect(session.getSnapshot().path).toBe('src/intro.md');
        await session.select('src/work.md');
        rememberBook(session, true);
        shelf.unmount();
        render(<BookShelf onOpen={onOpen}/>);
        fireEvent.click(screen.getByRole('button', {name: /写作手册.*mdBook/}));
        await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(2));
        expect(onOpen.mock.calls[1][0].getSnapshot().path).toBe('src/work.md');
        const trigger = button('管理书稿 写作手册');
        fireEvent.click(trigger);
        fireEvent.keyDown(screen.getByRole('menu'), {key: 'Escape'});
        expect(trigger).toHaveFocus();
        fireEvent.click(trigger);
        fireEvent.click(screen.getByRole('menuitem', {name: '从最近打开中移除'}));
        expect(recentBooks()).toEqual([]);
        expect(screen.getByText('还没有书稿')).toBeInTheDocument();
    });

    it('follows a link from the visual editor and creates a child without rewriting untouched text', async () => {
        const session = new BookSession(fixture());
        const save = vi.spyOn(bookFiles, 'save').mockImplementation(async (_, writes) =>
            writes.map(change => ({...change, revision: 'updated'})));
        render(<ManuscriptWorkspace session={session} active onShelf={vi.fn()}/>);
        fireEvent.click(await screen.findByText('参阅正文'));
        fireEvent.click(button('打开章节'));
        await waitFor(() => expect(session.getSnapshot().path).toBe('src/work.md'));
        expect(await screen.findByText('先记录想法。')).toBeInTheDocument();
        expect(save).not.toHaveBeenCalled();
        fireEvent.click(button('管理章节 正文'));
        fireEvent.click(screen.getByRole('menuitem', {name: '新建子章节'}));
        const dialog = within(screen.getByRole('dialog'));
        fireEvent.change(dialog.getByLabelText('章节名称'), {target: {value: '案例'}});
        fireEvent.click(dialog.getByRole('button', {name: '创建'}));
        await waitFor(() => expect(session.getSnapshot().path).toBe('src/案例.md'));
        expect(save).toHaveBeenCalledOnce();
        expect(save.mock.calls[0][1]).toEqual([
            {path:'src/案例.md', revision:null, text:'# 案例\n\n'},
            {path:'src/SUMMARY.md', revision:'2', text: expect.stringContaining('    - [案例](案例.md)')},
        ]);
        expect(await screen.findByRole('heading', {name:'案例'})).toBeInTheDocument();
    });

    it('switches back to visual editing as soon as incompatible syntax is removed in source', async () => {
        const file = {path: 'paper.md', text: '---\ntitle: 标题\n---\n\n# 章节', revision: 'old'};
        const session = new BookSession({entry: file.path, root: '/local', files: [file]});
        vi.spyOn(bookFiles, 'save').mockImplementation(async (_, writes) =>
            writes.map(change => ({...change, revision: 'new'})));
        render(<ManuscriptWorkspace session={session} active onShelf={vi.fn()}/>);
        const source = EditorView.findFromDOM(screen.getByLabelText('Markdown 源码'))!;
        expect(source.state.doc.toString()).toBe(file.text);
        act(() => source.dispatch({changes: {from: 0, to: source.state.doc.length, insert: '# 可视化编辑'}}));
        fireEvent.click(button('编辑'));
        expect(await screen.findByRole('heading', {name: '可视化编辑'})).toBeInTheDocument();
        await act(async () => session.finish());
        expect(session.getSnapshot().project.title).toBe('可视化编辑');
    });

    it('offers independent whole-book, single-chapter and subtree exports', () => {
        const {project} = new BookSession(fixture()).getSnapshot();
        const titles = (scope: 'all' | 'chapter' | 'branch') =>
            exportContents(project, 'src/work.md', scope).pages.map(page => page.title);
        expect(titles('all')).toEqual(['开篇','正文','练习']);
        expect(titles('chapter')).toEqual(['正文']);
        expect(titles('branch')).toEqual(['正文','练习']);
        expect(exportContents(project, 'src/extra.md', 'chapter').pages[0].title).toEqual('未发布');
    });
});

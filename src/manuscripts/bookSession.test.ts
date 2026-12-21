import {describe, expect, it, vi} from 'vitest';
import {BookSession, checkBookSize, hasEdits} from './bookSession';
import type {BookSnapshot, BookWrite} from './bookFiles';

function setup() {
    const project: BookSnapshot = {root: '/Users/test/手册', entry: null, files: [
        {path: 'README.md', text: '\uFEFF# 手册\r\n原文', revision: 'a'},
        {path: 'SUMMARY.md', text: '# 目录\n* [开篇](README.md)\n* [正文](chapter.md)', revision: 'b'},
        {path: 'chapter.md', text: '# 正文', revision: 'c'},
    ]};
    const disk = new Map(project.files.map(file => [file.path, {...file}]));
    const io = {
        readAsset: vi.fn(), addImage: vi.fn(),
        open: vi.fn(async () => ({...project, files: [...disk.values()]})),
        save: vi.fn(async (_: string, writes: BookWrite[]) => {
            const next = writes.map(change => {
                const prev = disk.get(change.path);
                if ((prev?.revision ?? null) !== change.revision) throw new Error('外部修改');
                return {...change, revision: (change.revision ?? '') + '+'};
            });
            next.forEach(file => disk.set(file.path, file));
            return next;
        }),
    };
    return {io, disk, session: new BookSession(project, undefined, io)};
}

describe('book tab persistence', () => {
    it('uses new revisions when typing during a pending write and flushes before switching pages', async () => {
        const {session, io, disk} = setup();
        const write = io.save.getMockImplementation()!;
        let release!: () => void;
        io.save.mockImplementationOnce(async (...args) => {
            await new Promise<void>(resolve => {release = resolve;});
            return write(...args);
        });
        session.edit('first');
        const saving = session.flush();
        session.edit('second\nline');
        const switching = session.select('chapter.md');
        expect(session.getSnapshot().path).toBe('README.md');
        release();
        await Promise.all([saving, switching]);
        expect(io.save.mock.calls[1][1][0].revision).toEqual('a+');
        expect(disk.get('README.md')?.text).toEqual('\uFEFFsecond\r\nline');
        expect(session.getSnapshot()).toMatchObject({path: 'chapter.md', text: '# 正文', saving: false, busy: false});
    });

    it('retains edits on conflicts and permits a separate copy before reloading', async () => {
        const {session, disk} = setup();
        disk.set('README.md', {path: 'README.md', text: '外部', revision: 'other'});
        session.edit('本地');
        await expect(session.select('chapter.md')).rejects.toThrow('外部修改');
        expect(hasEdits(session.getSnapshot())).toBe(true);
        expect(session.getSnapshot()).toMatchObject({path: 'README.md', text: '本地', error: '外部修改'});
        await expect(session.finish()).rejects.toThrow('外部修改');
        const copy = await session.rescue();
        expect(session.getSnapshot().project.files.get(copy)?.text).toBe('本地');
        expect(session.getSnapshot().project.unlisted.map(node => node.path)).toContain(copy);
        await session.reload(true);
        expect(disk.get(copy)?.text).toBe('本地');
        expect(session.getSnapshot().text).toBe('外部');
    });

    it('writes only once for pasted CRLF text, preserving the original file convention and BOM', async () => {
        const {session, disk, io} = setup();
        session.edit('第一行\r\n第二行\r\n');
        await session.finish();
        expect(io.save).toHaveBeenCalledOnce();
        expect(session.getSnapshot().text).toBe('第一行\n第二行\n');
        expect(disk.get('README.md')?.text).toBe('\uFEFF第一行\r\n第二行\r\n');
        expect(hasEdits(session.getSnapshot())).toBe(false);
    });

    it('does not treat a mismatched save response as permission to drop an edit', async () => {
        const {session, io} = setup();
        io.save.mockResolvedValueOnce([]);
        session.edit('未确认');
        await expect(session.finish()).rejects.toThrow('无法确认');
        expect(io.save).toHaveBeenCalledOnce();
        expect(hasEdits(session.getSnapshot())).toBe(true);
    });

    it('creates the chapter together with the new TOC, and checks for outside edits before export', async () => {
        const {session, io, disk} = setup();
        await session.changeTree({kind: 'create', fileName: 'guide/新章', label: '新章'});
        expect(io.save.mock.calls[0][1].map(w => w.path)).toEqual(['guide/新章.md', 'SUMMARY.md']);
        session.edit('导出前更新');
        const data = await session.exportSnapshot();
        expect(data.files.get('guide/新章.md')?.text).toBe('导出前更新');
        disk.delete('chapter.md');
        await expect(session.exportSnapshot()).rejects.toThrow('外部');
    });

    it('validates excessively nested source before replacing the last readable summary', async () => {
        const {session, io, disk} = setup();
        await session.select('SUMMARY.md');
        const initial = disk.get('SUMMARY.md');
        session.edit(Array.from({length:63}, (_, i) => '    '.repeat(i) + '- [节](' + i + '.md)').join('\n'));
        await expect(session.finish()).rejects.toThrow('嵌套');
        expect(io.save).not.toHaveBeenCalled();
        expect(disk.get('SUMMARY.md')).toEqual(initial);
        expect(hasEdits(session.getSnapshot())).toBe(true);
    });

    it('keeps the current page and tree intact when a multi-file write fails', async () => {
        const {session, io} = setup();
        const before = session.getSnapshot();
        io.save.mockRejectedValueOnce(new Error('磁盘空间不足'));
        await expect(session.changeTree({kind: 'create', label: '新章', fileName: 'intro'})).rejects.toThrow('磁盘');
        expect(session.getSnapshot()).toEqual(before);
    });
});

it('recomputes a standalone manuscript title before exporting after a heading edit', async () => {
    const file = {path:'a.md', text:'# 原标题', revision:'0'};
    const snapshot = {root:'/books', entry:file.path, files:[file]};
    const session = new BookSession(snapshot, undefined, {
        open: async () => snapshot, readAsset: vi.fn(), addImage: vi.fn(),
        save: async (_, [change]) => {
            snapshot.files = [{...change, revision:'1'}];
            return snapshot.files;
        },
    });
    session.edit('# 新书名');
    const updated = await session.exportSnapshot();
    expect(updated.title).toBe('新书名');
    expect(updated.nodes[0].label).toBe('新书名');
});

it('enforces project capacity including new files but excludes replaced revisions', () => {
    const {session} = setup();
    const {project} = session.getSnapshot();
    const batch = Array.from({length:1998}, (_, i) => ({path:i + '.md', text:'', revision:null}));
    expect(() => checkBookSize(project, batch)).toThrow('2,000');
    expect(() => checkBookSize(project, [...batch.slice(1), {path:'README.md',text:'ok',revision:'a'}])).not.toThrow();
});

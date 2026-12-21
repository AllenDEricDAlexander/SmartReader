import {beforeEach, describe, expect, it, vi} from 'vitest';
import {bookFiles} from './bookFiles';

const {invoke, open} = vi.hoisted(() => ({invoke: vi.fn(), open: vi.fn()}));
vi.mock('@tauri-apps/api/core', () => ({invoke}));
vi.mock('@tauri-apps/plugin-dialog', () => ({open}));

describe('bookFiles', () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    it('selects a native book folder or a supported manuscript file', async () => {
        open.mockResolvedValueOnce('/tmp/书稿').mockResolvedValueOnce(null);
        await expect(bookFiles.chooseFolder()).resolves.toBe('/tmp/书稿');
        expect(open).toHaveBeenCalledWith({directory: true, multiple: false});
        await expect(bookFiles.chooseFile()).resolves.toBeNull();
        expect(open).toHaveBeenLastCalledWith({
            multiple: false,
            filters: [{name: 'Markdown / GitBook / mdBook', extensions: ['md', 'markdown', 'toml', 'yaml', 'yml']}],
        });
    });

    it('preserves revision and source text in native book saves', async () => {
        const root = '/tmp/书稿';
        const snapshot = {root, entry: null, files: [{path: 'README.md', text: '原文\r\n', revision: 'original'}]};
        invoke.mockResolvedValueOnce(snapshot).mockResolvedValueOnce(snapshot).mockResolvedValueOnce(snapshot.files);
        await expect(bookFiles.create('/tmp', '书稿', 'gitbook')).resolves.toEqual(snapshot);
        expect(invoke).toHaveBeenLastCalledWith('create_manuscript', {parent: '/tmp', name: '书稿', format: 'gitbook'});
        await expect(bookFiles.open(root)).resolves.toEqual(snapshot);
        expect(invoke).toHaveBeenLastCalledWith('open_manuscript', {path: root});
        const changes = [
            {path: 'README.md', text: '修改\r\n', revision: 'original'},
            {path: '新章.md', text: '# 新章', revision: null},
        ];
        await bookFiles.save(root, changes);
        expect(invoke).toHaveBeenLastCalledWith('save_manuscript', {root, changes});
    });

    it('sends local images and selected exports in raw binary frames', async () => {
        invoke.mockResolvedValue(undefined);
        const bytes = new Uint8Array([0, 255, 1]);
        await bookFiles.addImage('/tmp/书稿', '.gitbook/assets/图.png', bytes);
        await bookFiles.writeExport('/tmp/书稿.html', bytes);
        const expected = [
            ['add_manuscript_image', {root: '/tmp/书稿', path: '.gitbook/assets/图.png'}],
            ['write_manuscript_export', {path: '/tmp/书稿.html'}],
        ];
        for (const [index, [command, manifest]] of expected.entries()) {
            const [actualCommand, packet] = invoke.mock.calls[index] as [string, Uint8Array];
            const length = new DataView(packet.buffer, packet.byteOffset, packet.byteLength).getUint32(0);
            expect(actualCommand).toBe(command);
            expect(JSON.parse(new TextDecoder().decode(packet.subarray(4, 4 + length)))).toEqual(manifest);
            expect(packet.subarray(4 + length)).toEqual(bytes);
        }
    });

    it('requests native export authorization and returns data URI images', async () => {
        invoke.mockResolvedValueOnce('/tmp/书稿.pdf').mockResolvedValueOnce('data:image/png;base64,AA==');
        await expect(bookFiles.chooseExport('书稿', 'pdf')).resolves.toBe('/tmp/书稿.pdf');
        expect(invoke).toHaveBeenLastCalledWith('choose_manuscript_export', {name: '书稿', format: 'pdf'});
        await expect(bookFiles.readAsset('/tmp/书稿', 'image.png')).resolves.toBe('data:image/png;base64,AA==');
        expect(invoke).toHaveBeenLastCalledWith('read_manuscript_asset', {root: '/tmp/书稿', path: 'image.png'});
    });
});

import {invoke} from '@tauri-apps/api/core';
import {open} from '@tauri-apps/plugin-dialog';

export type BookFormat = 'gitbook' | 'mdbook' | 'markdown';
export type BookFile = {path: string; text: string; revision: string};
export type BookSnapshot = {root: string; entry: string | null; files: BookFile[]};
export type BookWrite = {path: string; text: string; revision: string | null};

export type BookFiles = {
    chooseFolder(): Promise<string | null>;
    chooseFile(): Promise<string | null>;
    open(path: string): Promise<BookSnapshot>;
    create(parent: string, name: string, format: 'gitbook' | 'mdbook'): Promise<BookSnapshot>;
    save(root: string, changes: BookWrite[]): Promise<BookFile[]>;
    readAsset(root: string, path: string): Promise<string>;
    addImage(root: string, path: string, bytes: Uint8Array): Promise<void>;
    chooseExport(name: string, format: 'pdf' | 'html'): Promise<string | null>;
    writeExport(path: string, bytes: Uint8Array): Promise<void>;
};

function packBytes(paths: {path: string; root?: string}, bytes: Uint8Array): Uint8Array {
    // A small UTF-8 manifest followed by raw binary bytes keeps IPC efficient.
    const manifest = new TextEncoder().encode(JSON.stringify(paths));
    const packet = new Uint8Array(4 + manifest.length + bytes.length);
    new DataView(packet.buffer).setUint32(0, manifest.length);
    packet.set(manifest, 4);
    packet.set(bytes, 4 + manifest.length);
    return packet;
}

export const bookFiles: BookFiles = {
    chooseFolder: () => open({directory: true, multiple: false}),
    chooseFile: () => open({
        multiple: false,
        filters: [{name: 'Markdown / GitBook / mdBook', extensions: ['md', 'markdown', 'toml', 'yaml', 'yml']}],
    }),
    open: (path) => invoke('open_manuscript', {path}),
    create: (parent, name, format) => invoke('create_manuscript', {parent, name, format}),
    save: (root, changes) => invoke('save_manuscript', {root, changes}),
    readAsset: (root, path) => invoke('read_manuscript_asset', {root, path}),
    addImage: (root, path, bytes) =>
        invoke('add_manuscript_image', packBytes({root, path}, bytes)),
    chooseExport: (name, format) => invoke('choose_manuscript_export', {name, format}),
    writeExport: (path, bytes) =>
        invoke('write_manuscript_export', packBytes({path}, bytes)),
};

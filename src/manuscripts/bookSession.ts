import type {BookEditorHandle} from './editor/editorTypes';
import {bookFiles, type BookFile, type BookSnapshot, type BookWrite} from './bookFiles';
import {baseName, parentDirectory, relativeUrl, resolveBookUrl, safeFileStem, withinBook} from './bookPaths';
import {openBook, orderedPages, pageNode, type BookProject} from './bookStructure';
import {imageDestination, planChapterAction, type ChapterAction} from './chapterActions';

export type BookState = {
    project: BookProject;
    path: string;
    text: string;
    generation: number;
    saving: boolean;
    busy: boolean;
    error: string;
};

type Storage = Pick<typeof bookFiles, 'open' | 'save' | 'addImage' | 'readAsset'>;
export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
export const bookLocation = ({root, entry}: Pick<BookProject, 'root' | 'entry'>) =>
    entry ? root + (root.includes('\\') ? '\\' : '/') + entry : root;
const forEditor = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');

function forDisk(file: BookFile, text: string, crlf: boolean) {
    return (file.text.startsWith('\uFEFF') ? '\uFEFF' : '') + (crlf ? text.replace(/\r?\n/g, '\r\n') : text);
}

function chapter(project: BookProject, preferred?: string) {
    const path = preferred && /\.(?:md|markdown)$/i.test(preferred) && project.files.has(preferred) &&
        (!project.source || preferred.startsWith(project.source + '/')) ? preferred
        : orderedPages(project)[0]?.path || project.unlisted[0]?.path || '';
    return {path, text: forEditor(project.files.get(path)?.text ?? '')};
}

function merged(project: BookProject, saved: BookFile[]) {
    const files = new Map(project.files);
    for (const file of saved) files.set(file.path, file);
    return files;
}

// Match the native reader's project bounds before writing any part of a batch.
// Cache sizes by immutable record so a keystroke never re-encodes the whole book.
const sizes = new WeakMap<BookFile, number>();
export function checkBookSize(project: BookProject, changes: BookWrite[]) {
    if (project.entry) return;
    let total = 0;
    const encoder = new TextEncoder();
    const changed = new Set(changes.map(file => file.path));
    let count = changed.size;
    for (const file of project.files.values()) {
        if (changed.has(file.path)) continue;
        const size = sizes.get(file) ?? encoder.encode(file.text).length;
        sizes.set(file, size);
        total += size;
        count++;
    }
    for (const file of changes) total += encoder.encode(file.text).length;
    if (count > 2000 || total > 32 * 1024 * 1024) {
        throw new Error('保存后将超过每本书 2,000 个文件或 32 MiB 文本的限制。请先拆分书稿。');
    }
}

export function hasEdits({project, path, text}: BookState) {
    return text !== forEditor(project.files.get(path)?.text ?? '');
}

/** Each tab owns one serial writer. Only a successful flush can leave a chapter.
 * New input received while a write is in flight is saved against its new revision. */
export class BookSession {
    private state: BookState;
    private readonly subscribers = new Set<() => void>();
    private readonly crlf = new Set<string>();
    private timer?: ReturnType<typeof setTimeout>;
    private writing?: Promise<void>;
    private changing?: Promise<void>;
    editor: BookEditorHandle | null = null;
    readonly id: string;

    constructor(snapshot: BookSnapshot, preferred?: string, private readonly io: Storage = bookFiles) {
        const project = openBook(snapshot);
        this.id = bookLocation(project);
        this.state = {project, ...chapter(project, preferred), generation: 0, saving: false, busy: false, error: ''};
    }
    getSnapshot = () => this.state;
    subscribe = (fn: () => void) => {
        this.subscribers.add(fn);
        return () => {this.subscribers.delete(fn);};
    };

    private update(changes: Partial<BookState>) {
        this.state = {...this.state, ...changes};
        this.subscribers.forEach(fn => fn());
    }

    mountEditor = (handle: BookEditorHandle | null) => {this.editor = handle;};

    async capture() {
        const active = this.editor;
        if (!active) return;
        await active.awaitPendingImages();
        if (this.editor === active) this.edit(active.getMarkdown());
    }

    edit = (text: string) => {
        text = forEditor(text);
        if (!this.state.path || text === this.state.text) return;
        this.update({text});
        clearTimeout(this.timer);
        if (this.state.path !== this.state.project.summary && !this.state.error) {
            this.timer = setTimeout(() => void this.flush().catch(() => undefined), 800);
        }
    };

    private async drain() {
        while (hasEdits(this.state)) {
            const {path, project, text} = this.state;
            const file = project.files.get(path);
            if (!file) throw new Error('找不到当前章节。');
            // A temporary one-line revision carries no newline convention.
            if (file.text.includes('\r\n')) this.crlf.add(path);
            else if (file.text.includes('\n')) this.crlf.delete(path);
            const change = {path, revision: file.revision, text: forDisk(file, text, this.crlf.has(path))};
            checkBookSize(project, [change]);
            // Validate a manually edited summary before replacing the last
            // readable version. Unsupported syntax remains editable as source.
            const reindex = project.entry || path === project.summary || path === project.readme ||
                !project.summary || !project.files.has(project.summary) || project.unlisted.some(node => node.path === path);
            const next = reindex ? openBook({...project, files: [...merged(project, [change]).values()]}) : project;
            const saved = await this.io.save(project.root, [change]);
            if (saved.length !== 1 || saved[0].path !== path || saved[0].text !== change.text) {
                throw new Error('无法确认本次保存结果，请另存副本或重新载入书稿。');
            }
            this.update({project: {...next, files: merged(next, saved)}});
        }
    }

    flush = async () => {
        clearTimeout(this.timer);
        if (this.editor) await this.capture();
        clearTimeout(this.timer);
        if (this.writing) await this.writing;
        if (!hasEdits(this.state)) {
            if (this.state.error) this.update({error: ''});
            return;
        }
        this.update({saving: true, error: ''});
        this.writing = this.drain().catch(error => {
            this.update({error: messageOf(error)});
            throw error;
        }).finally(() => {
            this.writing = undefined;
            this.update({saving: false});
        });
        await this.writing;
    };

    async finish() {
        if (this.changing) await this.changing;
        await this.flush();
    }

    private async transition(task: () => Promise<void>, discard = false) {
        if (this.changing) throw new Error('正在切换章节，请稍候。');
        this.update({busy: true});
        this.changing = (async () => {
            if (discard) {
                clearTimeout(this.timer);
                await this.writing;
            } else await this.flush();
            await task();
        })().finally(() => {
            this.changing = undefined;
            this.update({busy: false});
        });
        await this.changing;
    }

    private show(project: BookProject, preferred?: string) {
        this.update({project, ...chapter(project, preferred), generation: this.state.generation + 1, error: ''});
    }

    select = (path: string) => this.transition(async () => {
        const {project} = this.state;
        if (!project.files.has(path)) throw new Error(`找不到文件：${path}`);
        this.show(project, path);
    });

    changeTree = (action: ChapterAction) => this.transition(async () => {
        const {project, path} = this.state;
        const {changes, select} = planChapterAction(project, action);
        checkBookSize(project, changes);
        const saved = await this.io.save(project.root, changes);
        const updated = openBook({...project, files: [...merged(project, saved).values()]});
        if (select || path === project.summary || !path) this.show(updated, select ?? path);
        else this.update({project: updated});
    });

    reload = (discard = false) => this.transition(async () => {
        const fresh = await this.io.open(this.id);
        this.show(openBook(fresh), this.state.path);
    }, discard);

    /** Materialize an edited copy alongside the original before resolving a conflict. */
    rescue = async () => {
        await this.capture();
        const {path, project, text} = this.state;
        const name = safeFileStem(baseName(path).replace(/\.(md|markdown)$/i, ''));
        const copy: BookWrite = {path: withinBook(parentDirectory(path), name + '-副本-' + Date.now() + '.md'),
            revision: null, text};
        checkBookSize(project, [copy]);
        const saved = await this.io.save(project.root, [copy]);
        if (!project.entry && this.state.project === project) {
            this.update({project: {...project, files: merged(project, saved),
                unlisted: [...project.unlisted, pageNode(copy.path, baseName(copy.path))]}});
        }
        return copy.path;
    };

    async exportSnapshot() {
        await this.finish();
        const {project} = this.state;
        const disk = await this.io.open(this.id);
        const fresh = new Map(disk.files.map(file => [file.path, file.revision]));
        if (disk.files.length !== project.files.size ||
            [...project.files.values()].some(file => fresh.get(file.path) !== file.revision)) {
            throw new Error('书稿在外部有改动，请先重新载入，再导出。');
        }
        return project;
    }

    readAsset = (path: string) => this.io.readAsset(this.state.project.root, path);

    resolveImage = (url: string) => this.readAsset(resolveBookUrl(parentDirectory(this.state.path), url));

    addImage = async (file: File) => {
        const {path, project} = this.state;
        const destination = imageDestination(project, path, file);
        await this.io.addImage(project.root, destination, new Uint8Array(await file.arrayBuffer()));
        return relativeUrl(parentDirectory(path), destination);
    };
}

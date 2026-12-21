import type {BookWrite} from './bookFiles';
import {parentDirectory, safeFileStem, validateName, withinBook} from './bookPaths';
import {type BookProject, type Chapter, openBook, pageNode, rowsOf, summaryText} from './bookStructure';

export type Placement = 'before' | 'inside' | 'after';
export type ChapterAction =
    | {kind: 'create'; label: string; fileName: string; parentId?: string; draftId?: string}
    | {kind: 'group'; label: string}
    | {kind: 'rename'; id: string; label: string}
    | {kind: 'remove' | 'include' | 'restore'; id: string}
    | {kind: 'move'; id: string; targetId: string; placement: Placement}
    | {kind: 'initialize'};

export function suggestedFileName(project: BookProject, label: string) {
    const stem = safeFileStem(label);
    const used = new Set([...project.files.keys(), project.summary ?? '',
        ...rowsOf(project.nodes).map(row => row.node.path ?? '')].map(path => path.toLowerCase()));
    let choice = stem + '.md';
    for (let n = 2; used.has(withinBook(project.source, choice).toLowerCase()); n++) choice = stem + '-' + n + '.md';
    return choice;
}

function chapterLabel(value: string) {
    if (!value.trim() || /[\r\n]/.test(value)) throw new Error('请输入单行标题。');
    return value.trim();
}

function locate(nodes: Chapter[], id: string) {
    const found = rowsOf(nodes).find(item => item.node.id === id);
    if (!found) throw new Error('目录已变化，请重新选择章节。');
    const list = found.parent?.children ?? nodes;
    return {...found, list, index: list.indexOf(found.node)};
}

function append(items: Chapter[], child: Chapter): void {
    const last = items.at(-1);
    if (last?.kind === 'group') return append(last.children, child);
    const suffix = items.findIndex(node => node.unnumbered === 'suffix');
    items.splice(suffix === -1 ? items.length : suffix, 0, child);
}

function requireParent(node: Chapter) {
    if (node.unnumbered || !['page', 'draft', 'group'].includes(node.kind)) {
        throw new Error('请选择普通章节或分组作为上级。');
    }
}

function move(nodes: Chapter[], action: Extract<ChapterAction, {kind: 'move'}>) {
    const {node, list, index} = locate(nodes, action.id);
    if (rowsOf([node]).some(row => row.node.id === action.targetId)) {
        throw new Error('不能将章节移入自身或其子章节。');
    }
    list.splice(index, 1);
    const target = locate(nodes, action.targetId);
    if (action.placement === 'inside') {
        requireParent(target.node);
        if (node.kind === 'group' || node.unnumbered) throw new Error('分组、前言和后记不能缩进。');
        append(target.node.children, node);
    } else {
        target.list.splice(target.index + (action.placement === 'after' ? 1 : 0), 0, node);
    }
}

// Reject changes that are not representable by the target SUMMARY dialect.
// This also protects prefix/suffix pages, separators and unnumbered groups.
function outline(nodes: Chapter[]) {
    return JSON.stringify(rowsOf(nodes).map(({node, depth}) =>
        [depth, node.kind, node.path, node.label, node.unnumbered]));
}

export function planChapterAction(project: BookProject, action: ChapterAction): {changes: BookWrite[]; select?: string} {
    const {summary, files} = project;
    if (!summary) throw new Error('请先打开书稿文件夹。');
    const nodes = structuredClone(project.nodes);
    let select: string | undefined;
    const changes: BookWrite[] = [];
    switch (action.kind) {
        case 'initialize':
            if (files.has(summary)) throw new Error('目录文件已存在。');
            break;
        case 'create': {
            const label = chapterLabel(action.label);
            const segments = action.fileName.trim().split('/').map(validateName);
            const file = segments.join('/');
            const path = withinBook(project.source, /\.(?:md|markdown)$/i.test(file) ? file : file + '.md');
            if (path === summary || files.has(path) || rowsOf(nodes).some(row => row.node.path === path)) {
                throw new Error('这个文件名已被使用，请更换名称。');
            }
            const page = pageNode(path, label);
            if (action.draftId) {
                const {node, list, index} = locate(nodes, action.draftId);
                if (node.kind !== 'draft') throw new Error('该章节已有文件。');
                list[index] = {...page, children: node.children};
            } else if (action.parentId) {
                const {node} = locate(nodes, action.parentId);
                requireParent(node);
                append(node.children, page);
            } else append(nodes, page);
            select = path;
            changes.push({path, text: '# ' + label + '\n\n', revision: null});
            break;
        }
        case 'group':
            nodes.push({id: 'new-group', label: chapterLabel(action.label), kind: 'group', children: []});
            break;
        case 'restore': {
            const {node} = locate(nodes, action.id);
            if (!node.path || files.has(node.path)) throw new Error('该章节已有文件。');
            return {changes: [{path: node.path, revision: null, text: '# ' + node.label + '\n\n'}], select: node.path};
        }
        case 'include': {
            const file = project.unlisted.find(item => item.id === action.id);
            if (!file?.path) throw new Error('找不到待收录的章节。');
            append(nodes, file);
            select = file.path;
            break;
        }
        case 'rename': {
            const {node} = locate(nodes, action.id);
            node.label = chapterLabel(action.label);
            node.original = undefined;
            break;
        }
        case 'remove': {
            const {node, list, index} = locate(nodes, action.id);
            // Keep descendants in the book. Removing a branch never deletes its files.
            list.splice(index, 1, ...node.children);
            break;
        }
        case 'move':
            move(nodes, action);
            break;
    }
    const text = summaryText(project, nodes);
    const summaryFile = {path: summary, text, revision: files.get(summary)?.revision ?? null};
    const check = openBook({root: project.root, entry: null,
        files: [...files.values(), {...summaryFile, revision: ''}]});
    if (check.structuralError || outline(check.nodes) !== outline(nodes)) {
        throw new Error('当前目录格式无法保留这个层级，请调整分组、前言或后记的位置。');
    }
    changes.push(summaryFile);
    return {changes, select};
}

export function imageDestination(project: BookProject, path: string, file: File) {
    const ext = ({'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
        'image/svg+xml': 'svg'} as Record<string, string>)[file.type];
    if (!ext) throw new Error('请选择 PNG、JPEG、GIF、WebP 或 SVG 图片。');
    const base = project.entry ? parentDirectory(path) : project.source;
    return withinBook(base, 'assets/' + safeFileStem(file.name.replace(/\.[^.]+$/, '') || 'image') +
        '-' + crypto.randomUUID().slice(0, 8) + '.' + ext);
}

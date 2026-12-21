import type {Link} from 'mdast';
import {toString} from 'mdast-util-to-string';
import remarkParse from 'remark-parse';
import {parse as parseToml} from 'smol-toml';
import {unified} from 'unified';
import {visit} from 'unist-util-visit';
import {parse as parseYaml} from 'yaml';
import type {BookFile, BookFormat, BookSnapshot} from './bookFiles';
import {baseName, relativeUrl, resolveBookUrl, withinBook} from './bookPaths';
import type {BookPageSource} from './renderTypes';

export const formatNames = {gitbook: 'GitBook', mdbook: 'mdBook', markdown: 'Markdown'};

export type Chapter = {
    id: string;
    label: string;
    kind: 'page' | 'group' | 'link' | 'separator' | 'draft' | 'invalid';
    children: Chapter[];
    path?: string;
    // Retain the spelling and optional title of existing links on reorder.
    original?: string;
    url?: string;
    linkTitle?: string | null;
    unnumbered?: 'prefix' | 'suffix';
};

export type BookProject = {
    root: string;
    entry: string | null;
    format: BookFormat;
    title: string;
    source: string;
    summary: string | null;
    readme?: string;
    header: string;
    bullet: '-' | '*';
    files: Map<string, BookFile>;
    nodes: Chapter[];
    unlisted: Chapter[];
    structuralError?: string;
};

export type BookRow = {node: Chapter; depth: number; group?: string; parent?: Chapter};
export function rowsOf(nodes: Chapter[], depth = 0, group?: string, parent?: Chapter): BookRow[] {
    return nodes.flatMap(node => [
        {node, depth, group, parent},
        ...rowsOf(node.children, depth + 1, node.kind === 'group' ? node.label : group, node),
    ]);
}

export function orderedPages(project: BookProject, nodes = project.nodes): BookPageSource[] {
    const result: BookPageSource[] = [];
    const seen = new Set<string>();
    const walk = (items: Chapter[], depth: number, group?: string) => {
        for (const node of items) {
            const file = node.path && project.files.get(node.path);
            const included = node.kind === 'page' && file && !seen.has(file.path);
            if (included && file) {
                seen.add(file.path);
                result.push({path: file.path, title: node.label, group, depth, markdown: file.text});
            }
            walk(node.children, depth + (included ? 1 : 0), node.kind === 'group' ? node.label : group);
        }
    };
    walk(nodes, 0);
    return result;
}

export function pageNode(path: string, label: string): Chapter {
    return {id: 'file:' + path, path, label, kind: 'page', children: []};
}

const parser = unified().use(remarkParse);
function parseLink(line: string): Link | undefined {
    const blocks = parser.parse(line).children;
    const first = blocks[0];
    if (blocks.length === 1 && first.type === 'paragraph' && first.children.length === 1 && first.children[0].type === 'link') {
        return first.children[0];
    }
}

function simpleHeading(text?: string) {
    return text?.replace(/^\uFEFF/, '').match(/^#[ \t]+(.+?)[ \t]*$/m)?.[1]?.trim();
}

function fileNode(file: BookFile) {
    return pageNode(file.path, simpleHeading(file.text) || baseName(file.path).replace(/\.(?:md|markdown)$/i, ''));
}

function valueOf(value: unknown, fallback: string) {
    if (value == null) return fallback;
    if (typeof value !== 'string') throw new Error('书稿配置中的路径和标题必须为文本。');
    return value;
}

function configuration(files: Map<string, BookFile>) {
    const toml = files.get('book.toml');
    const yaml = files.get('.gitbook.yaml') ?? files.get('.gitbook.yml');
    if (toml && yaml) throw new Error('此目录包含两套配置，请直接打开需要的书稿内容目录。');
    if (toml) {
        const {book} = parseToml(toml.text.replace(/^\uFEFF/, '')) as {book?: Record<string, unknown>};
        const source = withinBook('', valueOf(book?.src, 'src'));
        return {format: 'mdbook' as const, source, summary: withinBook(source, 'SUMMARY.md'),
            readme: '', title: valueOf(book?.title, '')};
    }
    const config = yaml && parseYaml(yaml.text, {maxAliasCount: 20, logLevel: 'silent'});
    const source = withinBook('', valueOf(config?.root, ''));
    const summary = withinBook(source, valueOf(config?.structure?.summary, 'SUMMARY.md'));
    const readme = withinBook(source, valueOf(config?.structure?.readme, 'README.md'));
    if (!/\.(?:md|markdown)$/i.test(summary) || summary === readme) throw new Error('书稿首页与目录应为两个独立的 Markdown 文件。');
    if (!yaml && !files.has('SUMMARY.md') && files.has('src/SUMMARY.md')) {
        return {format: 'mdbook' as const, source: 'src', summary: 'src/SUMMARY.md', readme: '', title: ''};
    }
    const body = files.get(summary)?.text ?? '';
    const mdSyntax = !yaml && !/^##\s+/m.test(body) &&
        (/^\[.+\]\(.+\)/m.test(body) || (body.match(/^#\s+/gm)?.length ?? 0) > 1);
    return {format: mdSyntax ? 'mdbook' as const : 'gitbook' as const, source, summary, readme, title: ''};
}

// The summary grammar is line-based. Parse inline links as Markdown to handle
// escapes, nested brackets, percent encoding, angle brackets and link titles.
function parseSummary(project: BookProject, text: string) {
    let group: Chapter | undefined;
    let numbered = false;
    let sawTitle = false;
    const ids = new Set<string>();
    const parents: {indent: number; node: Chapter}[] = [];
    const mdbook = project.format === 'mdbook';
    const protect = (line: number) => {
        project.structuralError ??= `目录第 ${line} 行包含特殊语法。为保留原文，请在目录源码中调整结构。`;
    };
    // Examples in code fences and commented-out links are not published chapters.
    // Keep the original file intact, including annotations around its navigation.
    const skipped = new Set<number>();
    visit(parser.parse(text), node => {
        if ((node.type !== 'code' && node.type !== 'html') || !node.position) return;
        protect(node.position.start.line);
        for (let line = node.position.start.line; line <= node.position.end.line; line++) skipped.add(line);
    });
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    for (const [index, raw] of lines.entries()) {
        const line = raw.trim();
        if (!line || skipped.has(index + 1)) continue;
        const id = 'row:' + index;
        const heading = /^(#{1,2})\s+(.+)$/.exec(line);
        if (heading && !sawTitle && !project.nodes.length && heading[1] === '#') {
            project.header = line;
            sawTitle = true;
            continue;
        }
        if (heading && heading[1] === (mdbook ? '#' : '##')) {
            group = {id, label: heading[2], kind: 'group', children: []};
            project.nodes.push(group);
            parents.length = 0;
            continue;
        }
        if (/^-{3,}$/.test(line)) {
            (group?.children ?? project.nodes).push({id, label: '', kind: 'separator', children: []});
            parents.length = 0;
            continue;
        }
        const list = /^(\s*)([-*+]|\d+\.)\s+(.+?)\s*$/.exec(raw);
        const original = list?.[3] ?? line;
        const link = parseLink(original);
        if (!link || (!list && !mdbook)) {
            protect(index + 1);
            continue;
        }
        const label = toString(link).trim() || link.url || '无标题';
        const node: Chapter = {id, label, kind: 'draft', original, url: link.url, linkTitle: link.title, children: []};
        if (/^(https?:|mailto:|#)/i.test(link.url)) {
            node.kind = 'link';
        } else if (link.url) {
            try {
                const path = resolveBookUrl(project.source, link.url);
                const chapter = /\.(md|markdown)$/i.test(path) ? path : withinBook(path, 'README.md');
                if (chapter === project.summary || ids.has(chapter)) {
                    node.kind = 'invalid';
                    protect(index + 1);
                } else {
                    ids.add(chapter);
                    node.id = 'file:' + chapter;
                    node.path = chapter;
                    node.kind = 'page';
                }
            } catch {
                node.kind = 'invalid';
                protect(index + 1);
            }
        }
        if (!list) {
            node.unnumbered = numbered ? 'suffix' : 'prefix';
            (group?.children ?? project.nodes).push(node);
            parents.length = 0;
            continue;
        }
        if (!numbered) project.bullet = list[2] === '*' ? '*' : '-';
        numbered = true;
        const indent = list[1].replace(/\t/g, '    ').length;
        while (parents.length && parents[parents.length - 1].indent >= indent) parents.pop();
        if (parents.length > 60) throw new Error('书稿目录嵌套超过 60 层。');
        const parent = parents.at(-1)?.node ?? group;
        (parent?.children ?? project.nodes).push(node);
        parents.push({indent, node});
    }
}

function inferTree(files: BookFile[], source: string, readme: string): Chapter[] {
    const tree: Chapter[] = [];
    const directories = new Map<string, Chapter[]>();
    const sorted = [...files].sort((a, b) => Number(b.path === readme) - Number(a.path === readme)
        || a.path.localeCompare(b.path, 'zh-CN', {numeric: true}));
    const byPath = new Map(sorted.map(file => [file.path, file]));
    for (const file of sorted) {
        const parts = file.path.slice(source ? source.length + 1 : 0).split('/');
        let folder = source;
        let branch = tree;
        for (const name of parts.slice(0, -1)) {
            folder = withinBook(folder, name);
            if (!directories.has(folder)) {
                const index = byPath.get(folder + '/README.md');
                const parent: Chapter = index ? fileNode(index)
                    : {kind: 'draft', label: name, id: 'dir:' + folder, children: []};
                branch.push(parent);
                directories.set(folder, parent.children);
            }
            branch = directories.get(folder)!;
        }
        if (parts.length > 1 && parts.at(-1) === 'README.md') continue;
        branch.push(fileNode(file));
    }
    return tree;
}

export function openBook(snapshot: BookSnapshot): BookProject {
    const {root, entry} = snapshot;
    const files = new Map(snapshot.files.map(file => [file.path, file]));
    if (entry) {
        const file = files.get(entry);
        if (!file) throw new Error('找不到所选的 Markdown 文件。');
        const node = fileNode(file);
        return {root, entry, files, format: 'markdown', source: '', summary: null, title: node.label,
            header: '', bullet: '-', nodes: [node], unlisted: []};
    }
    const {source, summary, readme, format, title} = configuration(files);
    const project: BookProject = {
        root, entry, files, source, summary, readme, format, nodes: [], unlisted: [],
        title: title.trim() || simpleHeading(files.get(readme)?.text) || baseName(root) || '书稿',
        header: '', bullet: format === 'gitbook' ? '*' : '-',
    };
    const available = [...files.values()].filter(file => /\.(?:md|markdown)$/i.test(file.path)
        && (!source || file.path.startsWith(source + '/')) && file.path !== summary);
    const index = files.get(summary);
    if (index) {
        parseSummary(project, index.text);
        const listed = new Set(rowsOf(project.nodes).map(row => row.node.path));
        project.unlisted = available.filter(file => !listed.has(file.path)).map(fileNode);
    } else {
        project.nodes = inferTree(available, source, readme);
        project.header = format === 'mdbook' ? '# Summary' : '# 目录';
    }
    return project;
}

function markdownLabel(value: string) {
    return value.replace(/[\\[\]*_`]/g, '\\$&');
}

export function summaryText(project: BookProject, nodes: Chapter[]) {
    if (!project.summary || project.structuralError) throw new Error(project.structuralError ?? '请先打开书稿文件夹。');
    const old = project.files.get(project.summary)?.text;
    const lines: string[] = [project.header || (project.format === 'mdbook' ? '# Summary' : '# 目录'), ''];
    function write(items: Chapter[], level: number) {
        for (const node of items) {
            if (node.kind === 'group') {
                lines.push('', (project.format === 'mdbook' ? '# ' : '## ') + node.label, '');
                write(node.children, 0);
                continue;
            }
            if (node.kind === 'separator') {
                lines.push('', '---', '');
                continue;
            }
            const url = node.url ?? (node.path ? relativeUrl(project.source, node.path) : '');
            const title = node.linkTitle ? ' ' + JSON.stringify(node.linkTitle) : '';
            const link = node.original ?? `[${markdownLabel(node.label)}](${url}${title})`;
            if (node.unnumbered) lines.push('', link, '');
            else lines.push('    '.repeat(level) + project.bullet + ' ' + link);
            write(node.children, level + 1);
        }
    }
    write(nodes, 0);
    const result = lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
    return (old?.startsWith('\uFEFF') ? '\uFEFF' : '') + (old?.includes('\r\n') ? result.replaceAll('\n', '\r\n') : result);
}

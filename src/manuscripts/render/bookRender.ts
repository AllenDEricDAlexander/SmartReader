import type {Element, ElementContent, Root, RootContent} from 'hast';
import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkRehype from 'remark-rehype';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import rehypeStringify from 'rehype-stringify';
import {visit} from 'unist-util-visit';

import type {BookPageSource, ReadBookAsset, RenderedBook, RenderedPage} from '../renderTypes';
import {prepareMarkdown} from './bookMarkdown';
import {embedBookImage, enrichBookContent, type ReportWarning} from './bookMedia';

export {exportBookHtml} from './bookHtml';

const schema: NonNullable<Parameters<typeof rehypeSanitize>[0]> = {
    tagNames: [
        'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'dd', 'del', 'details',
        'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'hr', 'i', 'img', 'input', 'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q',
        'rp', 'rt', 'ruby', 's', 'samp', 'section', 'small', 'span', 'strong', 'sub',
        'summary', 'sup', 'table', 'tbody', 'td', 'th', 'thead', 'tfoot', 'tr', 'ul', 'var',
    ],
    strip: ['script', 'style', 'iframe', 'object', 'embed', 'audio', 'video', 'form', 'template', 'svg', 'math'],
    attributes: {
        '*': ['id', 'lang', 'dir', 'title'],
        a: ['href', 'name', 'ariaLabel', 'ariaDescribedBy', 'dataFootnoteRef', 'dataFootnoteBackref', ['className', 'data-footnote-backref']],
        blockquote: [['className', /^book-hint-(info|warning|danger|success)$/]],
        code: [['className', /^language-/, 'math-inline', 'math-display']],
        details: ['open', ['className', 'book-tab']],
        figure: ['title'],
        h2: [['className', 'sr-only']],
        img: ['src', 'alt', 'width', 'height'],
        input: ['checked', ['disabled', true], ['type', 'checkbox']],
        li: [['className', 'task-list-item']],
        ol: ['start', ['className', 'contains-task-list']],
        section: ['dataFootnotes', ['className', 'footnotes', 'book-tabs']],
        table: ['summary'],
        td: ['align', 'colSpan', 'rowSpan'],
        th: ['align', 'scope', 'colSpan', 'rowSpan'],
        ul: [['className', 'contains-task-list']],
    },
    protocols: {href: ['http', 'https', 'mailto'], src: ['http', 'https', 'data']},
    required: {input: {disabled: true, type: 'checkbox'}},
    ancestors: {tbody: ['table'], td: ['table'], th: ['table'], thead: ['table'], tfoot: ['table'], tr: ['table']},
    // All surviving IDs and fragment links are assigned a chapter namespace below.
    clobberPrefix: '',
};

const processor = unified()
    .use(remarkParse)
    .use(remarkFrontmatter, ['yaml', 'toml'])
    .use(remarkGfm)
    .use(remarkMath)
    .use(remarkRehype, {allowDangerousHtml: true})
    .use(rehypeRaw)
    .use(rehypeSanitize, schema)
    // Only KaTeX's trusted generated MathML is added as raw nodes after sanitization.
    .use(rehypeStringify, {allowDangerousHtml: true});

type CachedChapter = {tree: Root; warnings: string[]};
const parsedChapters = new Map<string, CachedChapter>();
let cachedSourceLength = 0;

function parseChapter(markdown: string, warn: ReportWarning): Root {
    const cached = parsedChapters.get(markdown);
    if (cached) {
        parsedChapters.delete(markdown);
        parsedChapters.set(markdown, cached);
        cached.warnings.forEach(warn);
        return structuredClone(cached.tree);
    }
    const warnings: string[] = [];
    const tree = processor.runSync(processor.parse(prepareMarkdown(markdown, message => warnings.push(message)))) as Root;
    warnings.forEach(warn);
    if (markdown.length <= 150_000) {
        parsedChapters.set(markdown, {tree: structuredClone(tree), warnings});
        cachedSourceLength += markdown.length;
        while (parsedChapters.size > 100 || cachedSourceLength > 1_500_000) {
            const oldest = parsedChapters.keys().next().value!;
            parsedChapters.delete(oldest);
            cachedSourceLength -= oldest.length;
        }
    }
    return tree;
}

type Chapter = {
    page: RenderedPage;
    markdown: string;
    tree?: Root;
    anchors?: Map<string, string>;
};

export function slugBookText(value: string): string {
    return value.normalize('NFC').toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
        .trim()
        .replace(/\s+/g, '-');
}

function decode(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/** Resolve an authored URL against a chapter, confining it to the project root. */
function resolvePath(chapterPath: string, requested: string): string | undefined {
    const decoded = decode(requested);
    if (!decoded || /[\\\x00-\x1f\x7f:]/.test(decoded) || decoded.startsWith('//')) return undefined;
    const segments = decoded.startsWith('/') ? [] : chapterPath.split('/').slice(0, -1);
    if (segments.some(part => !part || part === '..' || part === '.' || /[\\\x00-\x1f\x7f:]/.test(part))) return undefined;
    for (const part of decoded.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
            if (!segments.length) return undefined;
            segments.pop();
        } else {
            segments.push(part);
        }
    }
    return segments.join('/');
}

function allocateId(base: string, reserved: Set<string>): string {
    let id = base;
    let suffix = 1;
    while (reserved.has(id)) {
        id = `${base}-${suffix++}`;
    }
    reserved.add(id);
    return id;
}

function plainText(node: RootContent | ElementContent): string {
    if (node.type === 'text') return node.value;
    if (node.type !== 'element') return '';
    if (node.tagName === 'img') return String(node.properties.alt ?? '');
    return node.children.map(plainText).join('');
}

function assignAnchors(page: RenderedPage, tree: Root, ids: Set<string>): Map<string, string> {
    const anchors = new Map<string, string>();
    const headingSlugs = new Set<string>();
    const remember = (old: string, id: string) => {
        if (old && !anchors.has(old)) anchors.set(old, id);
        if (old && !anchors.has(old.normalize('NFC'))) anchors.set(old.normalize('NFC'), id);
    };
    visit(tree, 'element', node => {
        const originalId = String(node.properties.id ?? node.properties.name ?? '');
        const isHeading = /^h[1-6]$/.test(node.tagName);
        if (isHeading) {
            // mdBook and other Markdown tools often append {#name} to headings.
            const tail = node.children.at(-1);
            const customId = tail?.type === 'text' ? tail.value.match(/\s*\{#([^\s{}]+)\}\s*$/) : undefined;
            if (customId && tail?.type === 'text') {
                tail.value = tail.value.slice(0, customId.index).trimEnd();
            }
            const title = plainText(node).trim();
            const authoredId = originalId || customId?.[1] || '';
            const slug = allocateId(slugBookText(title) || 'section', headingSlugs);
            const id = allocateId(`${page.id}--${slugBookText(authoredId) || slug}`, ids);
            node.properties.id = id;
            remember(authoredId, id);
            remember(slug, id);
            if (!String(node.properties.className ?? '').includes('sr-only')) {
                page.headings.push({id, text: title, depth: Number(node.tagName[1])});
            }
        } else if (originalId) {
            const id = allocateId(`${page.id}--${slugBookText(originalId) || 'anchor'}`, ids);
            node.properties.id = id;
            remember(originalId, id);
        }
        delete node.properties.name;
    });

    visit(tree, 'element', node => {
        const description = node.properties.ariaDescribedBy;
        if (description) {
            const references = Array.isArray(description) ? description : String(description).split(' ');
            node.properties.ariaDescribedBy = references.map(id => anchors.get(String(id))).filter((id): id is string => Boolean(id));
        }
    });
    return anchors;
}

function findChapter<T>(path: string, chapters: Map<string, T>): T | undefined {
    const normalized = path.replace(/\/$/, '');
    return chapters.get(normalized)
        ?? chapters.get(normalized.replace(/\.html?$/i, '.md'))
        ?? chapters.get(normalized + '.md')
        ?? chapters.get((normalized ? normalized + '/' : '') + 'README.md')
        ?? chapters.get((normalized ? normalized + '/' : '') + 'index.md')
        ?? chapters.get((normalized ? normalized + '/' : '') + 'readme.md');
}

/** Resolve editor links with exactly the same rules as preview and export. */
export function linkedChapter(from: string, href: string, files: Map<string, {path: string}>) {
    const [url, ...fragments] = href.split('#');
    const path = url ? resolvePath(from, url.split('?')[0]) : from;
    if (path === undefined) return;
    const target = findChapter(path, files);
    if (!target || !/\.(?:md|markdown)$/i.test(target.path)) return;
    return {path: target.path, fragment: decode(fragments.join('#'))};
}

function indexChapters(pages: BookPageSource[]) {
    const chapters = new Map<string, Chapter>();
    const ids = new Set<string>();
    // Allocate every chapter ID up front. This keeps links identical across
    // previews and complete exports, independently of which page loads first.
    for (const {markdown, ...metadata} of pages) {
        const stem = slugBookText(metadata.path.replace(/\.(?:md|markdown)$/i, '').replaceAll('/', '-')).replace(/-{2,}/g, '-');
        const id = allocateId('chapter-' + (stem || 'page'), ids);
        chapters.set(metadata.path, {page: {...metadata, id, html: '', headings: []}, markdown});
    }
    return chapters;
}

function parseBody(chapter: Chapter, warn: ReportWarning) {
    if (!chapter.tree) {
        chapter.tree = parseChapter(chapter.markdown, warn);
        // A double hyphen separates the page ID and its anchors, so heading
        // collisions can be handled entirely within the current page.
        chapter.anchors = assignAnchors(chapter.page, chapter.tree, new Set());
    }
    return chapter.tree;
}

function anchorOf(chapter: Chapter, fragment: string, warn: ReportWarning) {
    if (!fragment) return chapter.page.id;
    if (!chapter.anchors) parseBody(chapter, warn);
    return chapter.anchors?.get(fragment.normalize('NFC')) ?? chapter.anchors?.get(slugBookText(fragment));
}

export function bookAnchor(pages: BookPageSource[], path: string, fragment: string) {
    const chapter = indexChapters(pages).get(path);
    return chapter && anchorOf(chapter, fragment, () => undefined);
}

function rewriteLink(node: Element, chapter: Chapter, chapters: Map<string, Chapter>, warn: ReportWarning,
                     warnFor: (path: string) => ReportWarning): void {
    const href = node.properties.href;
    if (typeof href !== 'string' || !href.trim()) {
        delete node.properties.href;
        return;
    }
    if (/^(https?:\/\/|mailto:)/i.test(href)) {
        node.properties.rel = ['noopener', 'noreferrer'];
        node.properties.target = '_blank';
        return;
    }
    const [url, ...fragments] = href.split('#');
    const fragment = decode(fragments.join('#')).normalize('NFC');
    const resource = url.split('?')[0];
    const path = resource ? resolvePath(chapter.page.path, resource) : chapter.page.path;
    const target = path === undefined ? undefined : findChapter(path, chapters);
    if (!target) {
        warn(`无法定位链接：${href}`);
        delete node.properties.href;
        return;
    }
    const anchor = anchorOf(target, fragment, warnFor(target.page.path));
    if (!anchor) {
        warn(`无法定位章节锚点：${href}`);
        delete node.properties.href;
        return;
    }
    node.properties.href = '#' + anchor;
}

export async function renderBook(
    title: string,
    pages: BookPageSource[],
    readAsset: ReadBookAsset,
    signal?: AbortSignal,
    previewPath?: string,
): Promise<RenderedBook> {
    const warnings = new Set<string>();
    signal?.throwIfAborted();
    const chapters = indexChapters(pages);
    const imageCache = new Map<string, Promise<string | undefined>>();
    const warnFor = (path: string) => (message: string) => {warnings.add(path + '：' + message);};

    // A split view needs the current chapter and the targets of its fragment
    // links only. In particular, typing must never reparse the entire manuscript.
    let renderedCount = 0;
    for (const chapter of chapters.values()) {
        const {page} = chapter;
        if (previewPath !== undefined && page.path !== previewPath) continue;
        if (signal && ++renderedCount % 12 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        signal?.throwIfAborted();
        const warn = warnFor(page.path);
        const tree = parseBody(chapter, warn);
        const images: Element[] = [];
        visit(tree, 'element', node => {
            if (node.tagName === 'img') images.push(node);
            if (node.tagName === 'a') rewriteLink(node, chapter, chapters, warn, warnFor);
        });
        for (const image of images) {
            signal?.throwIfAborted();
            const src = String(image.properties.src ?? '');
            await embedBookImage(image, src, resolvePath, page.path, readAsset, imageCache, warn);
        }
        await enrichBookContent(tree, warn, signal);
        page.html = processor.stringify(tree);
        chapter.tree = undefined;
    }
    signal?.throwIfAborted();
    return {title, pages: [...chapters.values()].map(chapter => chapter.page), warnings: [...warnings]};
}

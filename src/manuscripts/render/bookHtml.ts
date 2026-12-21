import type {RenderedBook, RenderedPage} from '../renderTypes';
import contentCss from './bookContent.css?raw';
import readerCss from './bookReader.css?raw';
import readerScript from './bookReader.js?raw';

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character]!);
}

type ChapterNode = {page: RenderedPage; children: ChapterNode[]};
type ChapterPart = {name?: string; children: ChapterNode[]};

function chapterTree(pages: RenderedPage[]): ChapterPart[] {
    const parts: ChapterPart[] = [];
    let hierarchy: ChapterNode[] = [];
    for (const page of pages) {
        let part = parts.at(-1);
        if (!part || part.name !== page.group) {
            part = {name: page.group, children: []};
            parts.push(part);
            hierarchy = [];
        }
        const node = {page, children: []};
        while (hierarchy.length && hierarchy.at(-1)!.page.depth >= page.depth) hierarchy.pop();
        const parent = hierarchy.at(-1);
        (parent ? parent.children : part.children).push(node);
        hierarchy.push(node);
    }
    return parts;
}

function chapterList(nodes: ChapterNode[]): string {
    return '<ul>' + nodes.map(({page, children}) => {
        const link = `<a href="#${escapeHtml(page.id)}" data-chapter-link>${escapeHtml(page.title)}</a>`;
        return children.length
            ? `<li><details open><summary>${link}</summary>${chapterList(children)}</details></li>`
            : `<li>${link}</li>`;
    }).join('') + '</ul>';
}

function tableOfContents(pages: RenderedPage[]): string {
    return chapterTree(pages).map(part => part.name
        ? `<details class="book-part" open><summary>${escapeHtml(part.name)}</summary>${chapterList(part.children)}</details>`
        : chapterList(part.children),
    ).join('');
}

function chapterNavigation(page: RenderedPage | undefined, relation: 'prev' | 'next'): string {
    if (!page) return '<span></span>';
    const label = relation === 'prev' ? '上一章' : '下一章';
    return `<a rel="${relation}" href="#${escapeHtml(page.id)}"><small>${label}</small><strong>${escapeHtml(page.title)}</strong></a>`;
}

function article(page: RenderedPage, index: number, pages: RenderedPage[]): string {
    const headingLinks = page.headings.filter(heading => heading.depth > 1);
    const heading = page.headings.some(heading => heading.depth === 1) ? '' : `<h1>${escapeHtml(page.title)}</h1>`;
    const outline = headingLinks.length ? `<aside class="article-outline" aria-label="本章目录"><details open><summary>本章目录</summary><ul>${
        headingLinks.map(item => `<li style="--outline-depth:${Math.min(4, Math.max(0, item.depth - 2))}"><a href="#${escapeHtml(item.id)}">${escapeHtml(item.text)}</a></li>`).join('')
    }</ul></details></aside>` : '';
    return `<section class="article-page" id="${escapeHtml(page.id)}" aria-label="${escapeHtml(page.title)}">
        <div class="article-body">
            <div class="article-meta">${page.group ? escapeHtml(page.group) + ' / ' : ''}${escapeHtml(page.title)} <span>${index + 1} / ${pages.length}</span></div>
            <article class="sr-book-content">${heading}${page.html}</article>
            <nav class="chapter-navigation" aria-label="章节导航">
                ${chapterNavigation(pages[index - 1], 'prev')}
                ${chapterNavigation(pages[index + 1], 'next')}
            </nav>
        </div>
        ${outline}
    </section>`;
}

/** Export one self-contained offline reading file, including content, styles and navigation. */
export function exportBookHtml(book: RenderedBook): string {
    const title = escapeHtml(book.title);
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; connect-src 'none'; object-src 'none'">
<title>${title}</title>
<style>${contentCss}\n${readerCss}</style>
</head>
<body>
<a class="skip-link" href="#reader-main">跳至正文</a>
<header class="reader-header">
    <button id="toggle-sidebar" type="button" aria-controls="reader-sidebar" aria-expanded="true" aria-label="显示或隐藏目录">☰ <span>目录</span></button>
    <a class="reader-title" href="${book.pages[0] ? '#' + escapeHtml(book.pages[0].id) : '#reader-main'}">${title}</a>
    <button id="toggle-theme" type="button" aria-label="切换浅色或深色" aria-pressed="false">深色</button>
</header>
<div class="reader-layout">
    <aside id="reader-sidebar" class="reader-sidebar">
        <div class="reader-search"><label for="book-search">搜索全书</label><input id="book-search" type="search" placeholder="搜索标题或正文" autocomplete="off"></div>
        <div id="search-results" aria-live="polite" hidden></div>
        <nav id="book-toc" aria-label="书籍目录">
            <div class="toc-title">书籍目录 <span>${book.pages.length} 章</span></div>
            ${tableOfContents(book.pages)}
        </nav>
    </aside>
    <main id="reader-main" tabindex="-1">
        ${book.pages.length
            ? book.pages.map((page, index) => article(page, index, book.pages)).join('\n')
            : '<p class="reader-empty">这本书还没有章节。</p>'}
    </main>
</div>
<div id="reader-backdrop" hidden></div>
<script>${readerScript}</script>
</body>
</html>`;
}

import {describe, expect, it, vi} from 'vitest';
import {bookAnchor, linkedChapter, renderBook, exportBookHtml} from './bookRender';
import type {BookPageSource} from '../renderTypes';

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z8AAAAASUVORK5CYII=';
const page = (path: string, markdown: string, title = path, depth = 0, group?: string): BookPageSource => ({path, title, markdown, depth, group});
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

describe('book markdown pipeline', () => {
    it('resolves cross-chapter paths, Chinese anchors, duplicate headings and cached local resources', async () => {
        const readAsset = vi.fn(async () => png);
        const book = await renderBook('阅读心理学', [
            page('README.md', '# 全书\n\n[跳转](parts/阅读%20方法.md#注意力)\n\n[目录](parts/阅读%20方法.md)'),
            page('parts/阅读 方法.md', '# 阅读方法\n\n## 注意力\n\n[本页](#注意力-1)\n\n## 注意力\n\n[自定义](#custom-anchor)\n\n### 记忆 {#custom-anchor}\n\n![示例](../.gitbook/assets/示例%20图.png)\n\n![第二张](<../.gitbook/assets/示例 图.png>)'),
        ], readAsset);
        const [first, second] = book.pages;
        const firstDocument = parse(first.html);
        expect(firstDocument.querySelectorAll('a')[0].getAttribute('href')).toBe('#' + second.headings[1].id);
        expect(firstDocument.querySelectorAll('a')[1].getAttribute('href')).toBe('#' + second.id);
        const secondDocument = parse(second.html);
        expect(secondDocument.querySelectorAll('a')[0].getAttribute('href')).toBe('#' + second.headings[2].id);
        expect(secondDocument.querySelectorAll('a')[1].getAttribute('href')).toBe('#' + second.headings[3].id);
        expect(second.headings[3].text).toBe('记忆');
        expect([...secondDocument.querySelectorAll('img')].map(img => img.getAttribute('src'))).toEqual([png, png]);
        expect(readAsset).toHaveBeenCalledExactlyOnceWith('.gitbook/assets/示例 图.png');
        expect(book.warnings).toEqual([]);
    });

    it('preserves GitBook blocks and GFM, including safe raw HTML, footnotes and math', async () => {
        const markdown = [
            '---', 'title: 私有元数据', '---', '# 正文',
            '', '- [x] 已完成', '- [ ] 未完成', '',
            '| 方法 | 评分 |', '| --- | ---: |', '| 精读 | 80 |',
            '', '{% hint style="warning" %}', '', '**注意**', '', '{% endhint %}',
            '', '{% tabs %}', '{% tab title="Python" %}', '', '示例内容', '', '{% endtab %}', '{% endtabs %}',
            '', '公式 $x^2$ 和引用[^1]。', '', '$$', '\\frac{1}{2}', '$$',
            '', '[^1]: 来源',
            '', '<figure><img src="image.png" alt="图"><figcaption>图注</figcaption></figure>',
            '', '```python', 'return 42', '```',
        ].join('\n');
        const book = await renderBook('书', [page('README.md', markdown)], async () => png);
        const html = parse(book.pages[0].html);
        expect(html.body.textContent).not.toContain('私有元数据');
        expect(html.querySelectorAll('input[type=checkbox][disabled]')).toHaveLength(2);
        expect(html.querySelector('th[align=right]')?.textContent).toContain('评分');
        expect(html.querySelector('blockquote.book-hint-warning strong')?.textContent).toContain('注意');
        expect(html.querySelector('details.book-tab summary')?.textContent).toContain('Python');
        expect(html.querySelector('details.book-tab p')?.textContent).toContain('示例内容');
        expect(html.querySelectorAll('math')).toHaveLength(2);
        expect(html.querySelector('.book-math-display')?.getAttribute('data-tex')).toEqual('\\frac{1}{2}');
        const footnote = html.querySelector('a[data-footnote-ref]');
        expect(html.getElementById(footnote!.getAttribute('href')!.slice(1))).not.toBeNull();
        expect(html.querySelector('figure figcaption')?.textContent).toContain('图注');
        expect(html.querySelector('pre code')?.textContent).toContain('return 42');
        expect(html.querySelector('pre code .book-token')).not.toBeNull();
        expect(book.warnings).toEqual([]);
    }, 25_000);

    it('never fetches remote or escaping resources and strips active markup', async () => {
        const readAsset = vi.fn(async () => png);
        const markdown = [
            '# Safe', '',
            '![remote](https://example.org/tracker.png)',
            '![escape](../../secret.png)',
            '![encoded](..%2F..%2Fsecret.png)',
            '![protocol-relative](//example.org/x.png)',
            '![bad](file:///etc/passwd)',
            '![local](asset.png)',
            '',
            '<script>alert(1)</script>',
            '<img src="https://example.org/a.png" srcset="https://example.org/b.png" onerror="alert(2)">',
            '<iframe src="https://example.org"></iframe>',
            '<a href="javascript:alert(3)">unsafe</a>',
            '<div style="background:url(https://example.org/c.png)" onclick="alert(4)">safe text</div>', '',
            '[invalid](no-page.md#gone)',
            '[external](https://example.com/docs)',
            '',
            '<img src="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%3E%3Cscript%3Ealert(1)%3C/script%3E%3C/svg%3E">',
        ].join('\n');
        const book = await renderBook('书', [page('README.md', markdown)], readAsset);
        const html = parse(book.pages[0].html);
        expect(readAsset).toHaveBeenCalledExactlyOnceWith('asset.png');
        expect(html.querySelectorAll('img')).toHaveLength(1);
        expect(html.querySelectorAll('.book-image-missing')).toHaveLength(7);
        expect(html.querySelector('script, iframe, [onerror], [onclick], [srcset], [style], a[href^="javascript:"]')).toBeNull();
        expect(html.querySelector('a[href="https://example.com/docs"]')?.getAttribute('rel')).toEqual('noopener noreferrer');
        expect(book.warnings).toContainEqual(expect.stringContaining('无法定位链接'));
    });

    it('leaves fenced GitBook markers untouched and reports unexpanded mdBook includes', async () => {
        const book = await renderBook('书', [page('README.md', '\x60\x60\x60text\n{% hint style="info" %}\n\x60\x60\x60\n\n{{#include appendix.md}}')], async () => png);
        const html = parse(book.pages[0].html);
        expect(html.querySelector('pre code')?.textContent).toContain('{% hint style="info" %}');
        expect(html.querySelector('blockquote')).toBeNull();
        expect(book.warnings[0]).toContain('mdBook');
    });

    it('renders common Mermaid diagrams as offline SVG and keeps unsafe diagrams as code', async () => {
        const book = await renderBook('书', [
            page('README.md', '```mermaid\nflowchart LR\n    A[阅读] --> B[理解]\n```\n\n```mermaid\nflowchart LR\n    A --> B\n    click A "https://example.org"\n```'),
        ], async () => png);
        const html = parse(book.pages[0].html);
        const diagram = html.querySelector('.book-diagram img')!.getAttribute('src')!;
        expect(diagram).toMatch(/^data:image\/svg\+xml;base64,/);
        const svg = atob(diagram.split(',')[1]);
        expect(svg).not.toContain('var(--');
        expect(svg).toMatch(/fill="#[0-9a-f]{6}"/i);
        expect(html.querySelector('pre code.language-mermaid')?.textContent).toContain('click A');
        expect(book.warnings).toHaveLength(1);
    }, 25_000);

    it('previews one chapter while preserving destinations and keeps cached trees independent', async () => {
        const sources = [
            page('README.md', '# 同名\n\n[下一章](next.md#同名)\n\n![甲](a.png)'),
            page('next.md', '# 同名\n\n[本页](#同名)\n\n[返回](README.md#同名)\n\n![乙](b.png)'),
        ];
        const readAsset = vi.fn(async () => png);
        const preview = await renderBook('书', sources, readAsset, undefined, 'README.md');
        expect(readAsset).toHaveBeenCalledExactlyOnceWith('a.png');
        expect(preview.pages[1].html).toBe('');
        expect(parse(preview.pages[0].html).querySelector('a')?.getAttribute('href')).toBe('#' + preview.pages[1].headings[0].id);
        readAsset.mockClear();
        const second = await renderBook('书', sources, readAsset, undefined, 'next.md');
        expect(readAsset).toHaveBeenCalledExactlyOnceWith('b.png');
        expect(parse(second.pages[1].html).querySelector('a')?.getAttribute('href')).toBe('#' + second.pages[1].headings[0].id);
        expect(second.pages[0].headings[0].id).toBe(preview.pages[0].headings[0].id);
        readAsset.mockClear();
        const exported = await renderBook('书', sources, readAsset);
        expect(readAsset.mock.calls).toEqual([['a.png'], ['b.png']]);
        expect(exported.pages.every(chapter => chapter.html)).toBe(true);
    });

    it('skips unrelated chapter bodies in preview while sharing stable editor and export anchors', async () => {
        const pages = [
            page('start.md', '[前往](b--c.md#索引)'),
            page('b--c.md', '## 索引 {#Index}'),
            page('b-c.md', '## 归档\n\n{{#include unrelated.md}}'),
        ];
        const preview = await renderBook('书', pages, async () => png, undefined, 'start.md');
        expect(preview.pages[2].headings).toEqual([]);
        expect(preview.warnings).toEqual([]);
        const book = await renderBook('书', pages, async () => png);
        expect(book.warnings).toEqual(['b-c.md：mdBook 的外部文件引用需要手动展开。']);
        const link = linkedChapter('start.md', 'b--c.md#%E7%B4%A2%E5%BC%95', new Map(pages.map(item => [item.path, item])))!;
        expect(link).toEqual({path: 'b--c.md', fragment: '索引'});
        const id = bookAnchor(pages, link.path, link.fragment);
        expect(id).toBe(book.pages[1].headings[0].id);
        expect(parse(preview.pages[0].html).querySelector('a')?.getAttribute('href')).toBe('#' + id);
        expect(book.pages[2].id).not.toBe(book.pages[1].id);
    });

    it('stops cancellable rendering before requesting images', async () => {
        const readAsset = vi.fn(async () => png);
        const controller = new AbortController();
        controller.abort();
        await expect(renderBook('书', [page('README.md', '![图](a.png)')], readAsset, controller.signal)).rejects.toMatchObject({name: 'AbortError'});
        expect(readAsset).not.toHaveBeenCalled();
    });
});

describe('offline single-file reader', () => {
    it('includes all chapters, nested navigation, intra-chapter headings, image data and fixed script', async () => {
        const book = await renderBook('书 <script>unsafe()</script>', [
            page('README.md', '# 开篇\n\n## 测试\n\n![图](a.png)', '开篇', 0, '第一篇'),
            page('details.md', '# 子章节', '子章节', 1, '第一篇'),
            page('end.md', '# 结语', '结语', 0, '第二篇'),
        ], async () => png);
        const html = exportBookHtml(book);
        const doc = parse(html);
        expect(doc.title).toBe(book.title);
        expect(doc.querySelectorAll('.article-page')).toHaveLength(3);
        expect(doc.querySelectorAll('.book-part')).toHaveLength(2);
        expect(doc.querySelector('details summary [data-chapter-link]')).not.toBeNull();
        expect(doc.querySelector('.article-outline a')?.getAttribute('href')).toEqual('#' + book.pages[0].headings[1].id);
        expect(doc.querySelector('a[rel=next]')?.getAttribute('href')).toEqual('#' + book.pages[1].id);
        expect(doc.querySelector('main img')?.getAttribute('src')).toEqual(png);
        expect(doc.querySelectorAll('script')).toHaveLength(1);
        expect(doc.querySelector('script[src],link[rel=stylesheet]')).toBeNull();
        expect(doc.querySelector('meta[http-equiv=Content-Security-Policy]')?.getAttribute('content')).toEqual(expect.stringContaining("connect-src 'none'"));
    });
});

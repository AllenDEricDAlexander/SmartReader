import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {getDocument, GlobalWorkerOptions} from 'pdfjs-dist';
import {describe, expect, it, vi} from 'vitest';
import type {RenderedBook} from '../renderTypes';
import {createBookPdfSource, typstString} from './typstBook';
import {compileBookPdf} from './compileBookPdf';
import katex from 'katex';

const wasm = readFileSync(resolve('node_modules/@myriaddreamin/typst-ts-web-compiler/pkg/typst_ts_web_compiler_bg.wasm'));
const fonts = [
    new Uint8Array(readFileSync(resolve('src/library/assets/NotoSansSC-Regular.ttf'))),
    new Uint8Array(readFileSync(resolve('src/manuscripts/pdf/assets/JetBrainsMono.ttf'))),
    new Uint8Array(readFileSync(resolve('src/manuscripts/pdf/assets/NewCMMath-Book.otf'))),
];
GlobalWorkerOptions.workerSrc = resolve('node_modules/pdfjs-dist/build/pdf.worker.mjs');
vi.setConfig({testTimeout: 30_000});



export function bookPdfFixture(): RenderedBook {
    const rows = Array.from({length: 76}, (_, i) => `<tr><td>记录 ${String(i + 1).padStart(3, '0')}</td><td>中文表格内容，第 ${i + 1} 行有完整数据。</td></tr>`).join('');
    const code = Array.from({length: 125}, (_, i) => `  const chapter${String(i + 1).padStart(3, '0')} = "离线排版";`).join('\n');
    const svg = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="120" viewBox="0 0 640 120"><rect width="640" height="120" fill="#e5f0f4"/><rect x="20" y="20" width="180" height="80" rx="8" fill="#27677a"/><path d="M210 60H430" stroke="#27677a" stroke-width="4"/><rect x="440" y="20" width="180" height="80" rx="8" fill="#27677a"/></svg>');
    return {
        title: '离线书稿排版指南', warnings: [], pages: [
            {id: 'intro', path: 'README.md', title: '开始阅读', depth: 0, group: '第一篇 基础', headings: [], html: `<h1 id="intro-heading">开始阅读</h1><p>可搜索可复制的中文正文，English text and punctuation。<strong>重点内容</strong>与<em>强调内容</em>。</p><p><a href="#results">跳到后面的结果</a>，<a href="https://example.com/reference">公开资料链接</a>。</p><h2 id="structures">结构化内容</h2><blockquote><p>引用块保留段落和样式。</p><p>第二段引用。</p></blockquote><ul><li>列表第一项<ul><li>嵌套列表项</li></ul></li><li><input type="checkbox" checked disabled>已完成任务</li></ul><ol start="3"><li>第三步</li><li>第四步</li></ol><figure><img alt="流程图" src="${svg}"><figcaption>图 1：离线流程</figcaption></figure><details><summary>展开内容</summary><p>折叠区在 PDF 中完整展开。</p></details><h4 id="deep">跳级标题也有规范层级</h4><p>中文标点、括号（示例），都应正确显示。</p>`},
            {id: 'code', path: 'code.md', title: '长代码与表格', depth: 1, group: '第一篇 基础', headings: [], html: `<h1>长代码与表格</h1><h2 id="code-block">跨页代码</h2><pre><code class="language-typescript">${code}\nCODE_END_MARKER\n${'long_identifier_'.repeat(20)}终点</code></pre><h2 id="table">跨页表格</h2><table><thead><tr><th>编号</th><th>说明</th></tr></thead><tbody>${rows}<tr><td>TABLE_END</td><td>表格最后一行</td></tr></tbody></table>`},
            {id: 'results', path: 'results.md', title: '结果与引用', depth: 0, group: '第二篇 应用', headings: [], html: `<h1>结果与引用</h1><p id="result-text">全书结束标记，章节顺序没有遗漏。</p><p><a href="#intro-heading">返回开始</a></p><h2 id="references">参考资料</h2><ol>${Array.from({length: 35}, (_, i) => `<li>参考资料 ${i + 1}：可点击 <a href="https://example.com/${i}">原始文献</a>；中文条目说明。</li>`).join('')}</ol><p>REFERENCES_END</p>`},
        ],
    };
}

async function compile(book: RenderedBook) {
    const input = createBookPdfSource(book);
    const bytes = await compileBookPdf(input, wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength), fonts);
    const task = getDocument({data: bytes.slice(), useSystemFonts: false});
    return {bytes, task, pdf: await task.promise, source: input.source};
}

describe('offline book PDF', () => {
    it('compiles the whole ordered book with searchable Chinese, hierarchical bookmarks, working links and continued structures', async () => {
        const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network permitted'));
        const result = await compile(bookPdfFixture());
        try {
            expect(fetch).not.toHaveBeenCalled();
            const pages: string[] = [];
            const links: {url?: string; dest?: unknown}[] = [];
            for (let pageNumber = 1; pageNumber <= result.pdf.numPages; pageNumber++) {
                const page = await result.pdf.getPage(pageNumber);
                const content = await page.getTextContent();
                pages.push(content.items.map((item) => 'str' in item ? item.str : '').join(''));
                links.push(...await page.getAnnotations());
                for (const item of content.items) {
                    if (!('str' in item) || !item.str.trim()) continue;
                    expect(item.transform[4], `page ${pageNumber}: ${item.str}`).toBeGreaterThanOrEqual(40);
                    expect(item.transform[4] + item.width, `page ${pageNumber}: ${item.str}`).toBeLessThanOrEqual(560);
                    expect(item.transform[5], `page ${pageNumber}: ${item.str}`).toBeGreaterThan(35);
                }
            }
            const text = pages.join('');
            for (const value of ['可搜索可复制的中文正文', '嵌套列表项', '已完成任务', '折叠区在 PDF 中完整展开', 'CODE_END_MARKER', 'TABLE_END', '表格最后一行', '全书结束标记', 'REFERENCES_END']) expect(text).toContain(value);
            expect(pages.length).toBeGreaterThanOrEqual(8);
            expect(pages[0]).toContain('离线书稿排版指南');
            expect(pages[1]).toContain('目录');
            expect(text.indexOf('CODE_END_MARKER')).toBeLessThan(text.indexOf('TABLE_END'));
            expect(text.indexOf('TABLE_END')).toBeLessThan(text.indexOf('全书结束标记'));
            const outline = await result.pdf.getOutline();
            expect(outline?.map((item) => item.title)).toEqual(['目录', '第一篇 基础', '第二篇 应用']);
            expect(outline?.[1].items[0].title).toBe('开始阅读');
            expect(outline?.[1].items[0].items.some((item: {title: string}) => item.title === '长代码与表格')).toBe(true);
            expect(outline?.[2].items[0].title).toBe('结果与引用');
            expect(links.filter((item) => item.dest).length).toBeGreaterThan(7);
            expect(links.some((item) => item.url === 'https://example.com/reference')).toBe(true);
            const evidence = process.env.BOOK_PDF_EVIDENCE_DIR;
            if (evidence) {
                mkdirSync(evidence, {recursive: true});
                writeFileSync(resolve(evidence, 'book.pdf'), result.bytes);
                writeFileSync(resolve(evidence, 'book.typ'), result.source);
                writeFileSync(resolve(evidence, 'pdfjs-report.json'), JSON.stringify({pages: pages.length, text: pages, outline, links}, null, 2));
                const extracted = spawnSync('pdftotext', ['-layout', resolve(evidence, 'book.pdf'), resolve(evidence, 'book.txt')]);
                expect(extracted.status).toBe(0);
                expect(readFileSync(resolve(evidence, 'book.txt'), 'utf8')).toContain('可搜索可复制的中文正文');
            }
        } finally {
            fetch.mockRestore();
            await result.task.destroy();
        }
    });

    it('treats markup and executable-looking manuscript text as inert quoted data', async () => {
        const content = '#read("/secret") #import "@preview/evil:1.0.0"; <>& \\ " [ ]';
        const book: RenderedBook = {title: '安全字符串', warnings: [], pages: [{id: 'safe', title: '安全字符串', path: 'safe.md', depth: 0, headings: [], html: `<p>${content.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p><a href="javascript:alert(1)">非法链接</a><img src="https://example.com/image.png" alt="远程图片">`}]};
        const result = await compile(book);
        try {
            const page = await result.pdf.getPage(3);
            const items = await page.getTextContent();
            const text = items.items.map((item) => 'str' in item ? item.str : '').join('');
            expect(text).toContain('#read("/secret")');
            expect(text).toContain('@preview/evil:1.0.0');
            expect(await page.getAnnotations()).toHaveLength(0);
        } finally { await result.task.destroy(); }
    });

    it('typesets common KaTeX MathML safely, retains unknown TeX and preserves syntax colors', async () => {
        const formulas = [String.raw`E=mc^2`, String.raw`\frac{x^2+1}{\sqrt{y}}`, String.raw`\sum_{k=1}^{n} k = \frac{n(n+1)}{2}`, String.raw`\begin{bmatrix}a&b\\c&d\end{bmatrix}`, Array.from({length: 90}, () => 'x').join('+')];
        const html = formulas.map((formula) => `<div class="book-math book-math-display" data-tex="${formula}">${katex.renderToString(formula, {output: 'mathml', displayMode: true, throwOnError: true})}</div>`).join('');
        const book: RenderedBook = {title: '数学与代码样式', warnings: [], pages: [{id: 'math', title: '数学与代码样式', path: 'math.md', depth: 0, headings: [], html: `<h1>数学与代码样式</h1><p>常用公式保留数学排版：</p>${html}<div class="book-math book-math-display" data-tex="UNSUPPORTED_TEX"><math><menclose><mi>x</mi></menclose></math></div><pre><code class="language-typescript"><span style="--book-token-light:#d73a49;--book-token-dark:#f97583">const</span> result = <span style="color:#005cc5">42</span>;\nCOLORED_CODE_END</code></pre>`}]};
        const result = await compile(book);
        try {
            expect(result.source).toContain('#math.frac(');
            expect(result.source).toContain('#math.sqrt(');
            expect(result.source).toContain('#math.mat(');
            expect(result.source).toContain('#book-code-text("const", "d73a49")');
            const page = await result.pdf.getPage(3);
            const items = await page.getTextContent();
            const text = items.items.map((item) => 'str' in item ? item.str : '').join('');
            expect(text).toContain('UNSUPPORTED_TEX');
            expect(text).toContain('const result = 42;');
            expect(text).toContain('COLORED_CODE_END');
            for (const item of items.items) {
                if (!('str' in item) || !item.str.trim()) continue;
                expect(item.transform[4], item.str).toBeGreaterThanOrEqual(40);
                expect(item.transform[4] + item.width, item.str).toBeLessThanOrEqual(560);
            }
            const evidence = process.env.BOOK_PDF_EVIDENCE_DIR;
            if (evidence) writeFileSync(resolve(evidence, 'math-code.pdf'), result.bytes);
        } finally { await result.task.destroy(); }
    });

    it('deduplicates only an opening chapter title with conventional numbering and retains its anchor and later author headings', async () => {
        const titles = [
            ['第 6 章 摘录与笔记', '摘录与笔记'],
            ['7.2 阅读记录', '阅读 记录'],
            ['第八章 检索', '第 八 章 检索'],
        ];
        const book: RenderedBook = {title: '重复标题验证', warnings: [], pages: titles.map(([title, heading], i) => ({id: `chapter-${i}`, title, path: `${i}.md`, depth: 0, headings: [], html: `<h1 id="original-${i}">${heading}</h1><p>正文保留 ${i}。<a href="#original-${i}">回到作者标题</a></p><h1 id="later-${i}">后文必要标题 ${i}</h1><p>后文正文。</p>`}))};
        const source = createBookPdfSource(book);
        for (const [, title] of titles) expect(source.source).not.toContain(`#heading(level: 2)[#text(${typstString(title)})]`);
        const result = await compile(book);
        try {
            const outline = await result.pdf.getOutline();
            expect(outline?.map((item) => item.title)).toEqual(['目录', ...titles.map(([title]) => title)]);
            const evidence = process.env.BOOK_PDF_EVIDENCE_DIR;
            if (evidence) writeFileSync(resolve(evidence, 'deduplicated-titles.pdf'), result.bytes);
            for (let i = 0; i < titles.length; i++) {
                const page = await result.pdf.getPage(i + 3);
                const content = await page.getTextContent();
                const text = content.items.map((item) => 'str' in item ? item.str : '').join('');
                expect(text).toContain(`正文保留 ${i}`);
                expect(text).toContain(`后文必要标题 ${i}`);
                const links = (await page.getAnnotations()).filter((item) => item.dest);
                expect(links).toHaveLength(1);
                const destination = typeof links[0].dest === 'string' ? await result.pdf.getDestination(links[0].dest) : links[0].dest;
                expect(destination).not.toBeNull();
                expect(await result.pdf.getPageIndex(destination![0])).toBe(i + 2);
            }
        } finally { await result.task.destroy(); }
        const unrelated = createBookPdfSource({...book, pages: [{...book.pages[0], html: '<p>作者的前置正文。</p><h1>摘录与笔记</h1>'}]});
        expect(unrelated.source).toContain('#heading(level: 2)[#text("摘录与笔记")]');
    });

    it('keeps the artwork from a Markdown image nested inside a paragraph', async () => {
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="110"><rect width="500" height="110" fill="#edf3fa"/><text x="20" y="62" font-family="Noto Sans SC" font-size="16">插图记录</text></svg>';
        const html = `<p>图前正文</p><p><img src="data:image/svg+xml,${encodeURIComponent(svg)}"></p><p>图后正文</p>`;
        const result = await compile({title: '图文', warnings: [], pages: [
            {id: 'read', path: 'read.md', title: '插图', depth: 0, headings: [], html},
        ]});
        try {
            const page = await result.pdf.getPage(3);
            const content = await page.getTextContent();
            const text = content.items.map(item => 'str' in item ? item.str : '').join('');
            expect(text).toContain('图前正文插图记录图后正文');
        } finally { await result.task.destroy(); }
    });

    it('quotes control characters and rejects an empty manuscript before starting a compiler', () => {
        expect(typstString('x"\\\n\t\u0000y')).toBe('"x\\"\\\\\\n\\t y"');
        expect(() => createBookPdfSource({title: '', warnings: [], pages: []})).toThrow('书稿没有可导出的章节');
    });

    it('does not pass external SVG resources to the compiler', () => {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><style>@import url(https://example.com/attack.css)</style><rect style="fill:url(https://example.com/fill)" width="40" height="40"/><use href="https://example.com/graphic.svg#logo"/></svg>`;
        const book: RenderedBook = {title: 'SVG', warnings: [], pages: [{id: 'safe', title: 'SVG', path: 'safe.md', depth: 0, headings: [], html: `<img src="data:image/svg+xml,${encodeURIComponent(svg)}">`}]};
        const source = createBookPdfSource(book);
        expect(source.assets).toHaveLength(1);
        expect(new TextDecoder().decode(source.assets[0].bytes)).not.toContain('https://');
    });
});

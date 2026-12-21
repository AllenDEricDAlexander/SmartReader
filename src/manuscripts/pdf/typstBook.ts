import type {RenderedBook} from '../renderTypes';
import {mathMLToTypst} from './typstMath';

export type BookPdfAsset = {path: string; bytes: Uint8Array};
export type BookPdfSource = {source: string; assets: BookPdfAsset[]};

/** Quote data as a Typst string. Manuscript text is never parsed as Typst code. */
export function typstString(value: string): string {
    return '"' + value.replace(/[\\"\n\r\t\u0000-\u001f\u007f]/g, (char) => ({
        '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t',
    }[char] ?? ' ')) + '"';
}

const text = (value: string) => `#text(${typstString(value)})`;
const inline = (name: string, body: string) => `#${name}[${body}]`;
const paragraph = (body: string) => `\n#par()[${body}]\n`;

function normalizedChapterTitle(value: string): string {
    return value.normalize('NFKC').trim()
        .replace(/^第\s*[零〇一二两三四五六七八九十百千万\d]+\s*[卷部篇章节讲回]\s*[：:、.．\-—]?\s*/u, '')
        .replace(/^(?:chapter|part)\s+(?:\d+|[ivxlcdm]+)[\s:：.\-—]+/i, '')
        .replace(/^(?:\d{1,3}(?:\.\d{1,3})*|[一二三四五六七八九十百]+)[\s.．、:：)）\-—]+/u, '')
        .replace(/\s+/gu, '');
}

class BookConverter {
    readonly assets: BookPdfAsset[] = [];
    private readonly labels = new Map<string, string>();
    private readonly assetPaths = new Map<string, string>();
    private readonly documents: Document[];
    private readonly emitted = new Set<string>();
    private pageLevel = 1;
    private headingStack: number[] = [];
    private repeatedTitle: Element | null = null;

    constructor(private readonly book: RenderedBook) {
        this.documents = book.pages.map((page) => new DOMParser().parseFromString(page.html, 'text/html'));
        for (let index = 0; index < book.pages.length; index++) {
            this.label(book.pages[index].id);
            for (const element of this.documents[index].querySelectorAll('[id]')) this.label(element.id);
        }
    }

    private label(id: string): string {
        if (!this.labels.has(id)) this.labels.set(id, `sr-${this.labels.size}`);
        return this.labels.get(id)!;
    }

    private anchor(id: string): string {
        if (!id || this.emitted.has(id)) return '';
        this.emitted.add(id);
        return `#metadata(none)<${this.label(id)}>`;
    }

    private children(element: Node): string {
        return Array.from(element.childNodes).map((node) => this.node(node)).join('');
    }

    private image(element: Element): string {
        const src = element.tagName.toLowerCase() === 'svg'
            ? `data:image/svg+xml,${encodeURIComponent(element.outerHTML)}`
            : element.getAttribute('src') ?? '';
        let path = this.assetPaths.get(src);
        if (!path) {
            const match = /^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml)((?:;[^,]*)?),(.*)$/is.exec(src);
            if (!match) return text(`[${element.getAttribute('alt') || '图片无法导出'}]`);
            try {
                const decoded = /;base64(?:;|$)/i.test(match[2])
                    ? Uint8Array.from(atob(match[3].replace(/\s+/g, '')), (char) => char.charCodeAt(0))
                    : new TextEncoder().encode(decodeURIComponent(match[3]));
                const isSvg = match[1].toLowerCase() === 'svg+xml';
                if (isSvg) {
                    // Even hand-crafted SVG assets cannot access a local file or a remote URL.
                    const svg = new DOMParser().parseFromString(new TextDecoder().decode(decoded), 'image/svg+xml');
                    if (svg.querySelector('parsererror, script, foreignObject, image[href], image[xlink\\:href]')) {
                        return text(`[${element.getAttribute('alt') || '不支持的 SVG 图片'}]`);
                    }
                    for (const item of svg.querySelectorAll('*')) {
                        for (const attr of Array.from(item.attributes)) {
                            if (/^on/i.test(attr.name) || /(?:href|src)$/i.test(attr.name) && !attr.value.startsWith('#')
                                || /(?:url\s*\(|@import)/i.test(attr.value) && !/^url\(#[^)]+\)$/i.test(attr.value)) {
                                item.removeAttribute(attr.name);
                            }
                        }
                        if (item.tagName.toLowerCase() === 'style') {
                            const css = (item.textContent ?? '').replace(/@import[^;]*;?/gi, '')
                                .replace(/url\s*\(([^)]*)\)/gi, (value, target: string) => /^['\"]?#[\w-]+['\"]?$/.test(target.trim()) ? value : 'none');
                            item.textContent = css;
                        }
                    }
                    const safe = new TextEncoder().encode(new XMLSerializer().serializeToString(svg.documentElement));
                    path = `assets/image-${this.assets.length}.svg`;
                    this.assets.push({path, bytes: safe});
                } else {
                    path = `assets/image-${this.assets.length}.${match[1] === 'jpg' ? 'jpeg' : match[1]}`;
                    this.assets.push({path, bytes: decoded});
                }
                this.assetPaths.set(src, path);
            } catch {
                return text(`[${element.getAttribute('alt') || '图片无法导出'}]`);
            }
        }
        return `#book-image(${typstString(path)})`;
    }

    private link(element: Element): string {
        const href = element.getAttribute('href') ?? '';
        const content = this.children(element);
        if (href.startsWith('#')) {
            let id: string;
            try { id = decodeURIComponent(href.slice(1)); } catch { id = href.slice(1); }
            const target = this.labels.get(id);
            return target ? `#link(label(${typstString(target)}))[${content}]` : content;
        }
        return /^(?:https?:|mailto:)/i.test(href) ? `#link(${typstString(href)})[${content}]` : content;
    }

    private table(element: Element): string {
        const rows = Array.from(element.querySelectorAll('tr')).filter((row) => row.closest('table') === element);
        if (!rows.length) return '';
        const columns = Math.max(...rows.map((row) => Array.from(row.children).reduce((total, cell) => total + this.span(cell, 'colspan'), 0)));
        if (!columns || columns > 32) return this.children(element);
        const rowContent = (row: Element) => Array.from(row.children).map((cell) => {
            const body = this.children(cell);
            const header = cell.tagName.toLowerCase() === 'th';
            const align = cell.getAttribute('align');
            return `table.cell(colspan: ${this.span(cell, 'colspan')}, rowspan: ${this.span(cell, 'rowspan')}, breakable: true${['center', 'right'].includes(align ?? '') ? `, align: ${align}` : ''})[${header ? inline('strong', body) : body}]`;
        }).join(',\n');
        const headerRows = rows.filter((row) => row.parentElement?.tagName.toLowerCase() === 'thead');
        if (!headerRows.length && Array.from(rows[0].children).every((cell) => cell.tagName.toLowerCase() === 'th')) headerRows.push(rows[0]);
        const header = headerRows.length ? `table.header(repeat: true, ${headerRows.map(rowContent).join(',')}),` : '';
        const bodyRows = rows.filter((row) => !headerRows.includes(row));
        return `\n#block(above: 10pt, below: 12pt)[#set text(size: 9pt)\n#table(columns: (${Array.from({length: columns}, () => '1fr').join(',')},), inset: 6pt, stroke: 0.4pt + rgb("d7dfe5"), fill: (x, y) => if calc.rem(y, 2) == 0 { rgb("f3f6f8") } else { white }, ${header}\n${bodyRows.map(rowContent).join(',\n')})]\n`;
    }

    private codeTokens(node: Node, inherited = '354d5a'): string {
        if (node.nodeType === 3) return `#book-code-text(${typstString(node.textContent ?? '')}, ${typstString(inherited)})`;
        if (node.nodeType !== 1) return '';
        const element = node as Element;
        const style = element.getAttribute('style') ?? '';
        const color = /(?:--book-token-light|(?:^|;)\s*color)\s*:\s*#([0-9a-f]{6})(?:;|$)/i.exec(style)?.[1] ?? inherited;
        return Array.from(element.childNodes).map((child) => this.codeTokens(child, color)).join('');
    }

    private span(element: Element, attr: string): number {
        const number = Number(element.getAttribute(attr));
        return Number.isInteger(number) && number > 0 && number <= 32 ? number : 1;
    }

    private node(node: Node): string {
        if (node.nodeType === 3) return text((node.textContent ?? '').replace(/\s+/g, ' '));
        if (node.nodeType !== 1) return '';
        const element = node as Element;
        const tag = element.tagName.toLowerCase();
        if (['script', 'style', 'iframe', 'object', 'embed', 'audio', 'video'].includes(tag)) return '';
        const anchor = this.anchor(element.id);
        if (element === this.repeatedTitle) return anchor;
        if (tag === 'img' || tag === 'svg') return anchor + this.image(element);
        if (element.classList.contains('book-math') && element.hasAttribute('data-tex')) {
            const math = element.querySelector('math');
            const formula = math ? mathMLToTypst(math, typstString) : undefined;
            const display = element.classList.contains('book-math-display');
            if (formula) return anchor + `#book-math([${formula}], ${display}, ${typstString(element.getAttribute('data-tex') ?? '')})`;
            const expression = `#book-code-inline(${typstString(element.getAttribute('data-tex') ?? '')})`;
            return anchor + (display ? paragraph(expression) : expression);
        }
        if (/^h[1-6]$/.test(tag)) {
            const sourceLevel = Number(tag[1]);
            while (this.headingStack.length && this.headingStack[this.headingStack.length - 1] >= sourceLevel) this.headingStack.pop();
            const level = this.pageLevel + this.headingStack.length + 1;
            this.headingStack.push(sourceLevel);
            return `\n#heading(level: ${level})[${this.children(element)}]${anchor ? `<${this.label(element.id)}>` : ''}\n`;
        }
        if (tag === 'pre') {
            const code = element.querySelector('code') ?? element;
            const language = (code.getAttribute('class') ?? '').match(/language-([\w+-]+)/)?.[1] ?? '';
            return `\n${anchor}#book-code-rich([${this.codeTokens(code)}], ${typstString(language)})\n`;
        }
        if (tag === 'code' || tag === 'kbd' || tag === 'samp') return anchor + `#book-code-inline(${typstString(element.textContent ?? '')})`;
        if (tag === 'a') return anchor + this.link(element);
        if (tag === 'table') return anchor + this.table(element);
        if (tag === 'ul' || tag === 'ol') {
            const items = Array.from(element.children).filter((child) => child.tagName.toLowerCase() === 'li').map((child) => `[${this.node(child)}]`).join(',\n');
            const start = Number(element.getAttribute('start'));
            return `\n${anchor}#${tag === 'ol' ? 'enum' : 'list'}(${tag === 'ol' && start > 0 && Number.isInteger(start) ? `start: ${start}, ` : ''}tight: false, ${items})\n`;
        }
        if (tag === 'input') return element.getAttribute('type') === 'checkbox' ? text(element.hasAttribute('checked') ? '[x] ' : '[ ] ') : '';
        if (tag === 'br') return '#linebreak()';
        if (tag === 'hr') return '\n#line(length: 100%, stroke: 0.6pt + rgb("d7dfe5"))\n';
        const body = this.children(element);
        if (tag === 'p') {
            // Markdown wraps standalone images in <p>. Typst's explicit par
            // accepts inline content only and silently drops nested blocks.
            return anchor + (element.querySelector('img, svg, .book-math-display') ? `\n\n${body}\n\n` : paragraph(body));
        }
        if (tag === 'blockquote') return `\n${anchor}#block(width: 100%, inset: (left: 13pt, right: 8pt, y: 6pt), stroke: (left: 2pt + rgb("81959f")), fill: rgb("f4f7f8"), breakable: true)[${body}]\n`;
        if (tag === 'strong' || tag === 'b') return anchor + inline('strong', body);
        if (tag === 'em' || tag === 'i') return anchor + inline('emph', body);
        if (tag === 'del' || tag === 's' || tag === 'strike') return anchor + inline('strike', body);
        if (tag === 'sup') return anchor + inline('super', body);
        if (tag === 'sub') return anchor + inline('sub', body);
        if (tag === 'u') return anchor + inline('underline', body);
        if (tag === 'mark') return anchor + inline('highlight', body);
        if (tag === 'summary') return paragraph(inline('strong', body));
        if (tag === 'figcaption' || tag === 'caption') return paragraph(`#text(size: 9pt, fill: book-muted)[${body}]`);
        if (tag === 'dt') return paragraph(inline('strong', body));
        if (tag === 'dd') return `#block(inset: (left: 14pt))[${body}]`;
        return anchor + body;
    }

    convert(): BookPdfSource {
        let previousGroup: string | undefined;
        let previousDepth = -1;
        const chapters = this.book.pages.map((page, index) => {
            const newGroup = page.group && page.group !== previousGroup;
            const groupHeading = newGroup ? `\n#heading(level: 1)[${text(page.group!)}]\n` : '';
            const depth = Math.max(0, Math.min(Math.floor(page.depth) || 0, previousDepth + 1));
            previousDepth = newGroup ? 0 : depth;
            this.pageLevel = (page.group ? 2 : 1) + (newGroup ? 0 : depth);
            previousGroup = page.group;
            this.headingStack = [];
            const document = this.documents[index];
            const firstElement = document.body.firstElementChild;
            const firstHeading = firstElement?.tagName.toLowerCase() === 'h1' ? firstElement : null;
            this.repeatedTitle = firstHeading && normalizedChapterTitle(firstHeading.textContent ?? '') === normalizedChapterTitle(page.title) ? firstHeading : null;
            const pageId = this.label(page.id);
            this.emitted.add(page.id);
            const heading = `#heading(level: ${this.pageLevel})[${text(page.title)}]<${pageId}>`;
            const content = this.children(document.body);
            return `\n#pagebreak(weak: true)\n${groupHeading}${heading}\n${content}\n`;
        }).join('');
        return {source: bookTemplate(this.book.title, this.book.pages.length) + chapters, assets: this.assets};
    }
}

function bookTemplate(title: string, chapters: number): string {
    return `
#set document(title: ${typstString(title)}, author: "", keywords: ("SmartReader",))
#let book-ink = rgb("22313d")
#let book-muted = rgb("677981")
#let book-accent = rgb("27677a")
#set text(font: "Noto Sans SC", size: 10.5pt, lang: "zh", fill: book-ink, hyphenate: false)
#set page(paper: "a4", margin: (x: 23mm, top: 23mm, bottom: 24mm))
#set par(justify: true, leading: 0.75em, spacing: 0.85em)
#set heading(numbering: none, outlined: true, bookmarked: true)
#set list(marker: [#text("•")])
#show heading: it => block(above: 1.5em, below: 0.8em, sticky: true)[#text(size: if it.level == 1 { 22pt } else if it.level == 2 { 16pt } else if it.level == 3 { 13pt } else { 11pt }, weight: "bold", fill: book-accent)[#it.body]]
#show link: set text(fill: book-accent)
#show math.equation: set text(font: "NewComputerModernMath")
#let book-code-inline(value) = text(font: ("JetBrains Mono", "Noto Sans SC"), size: 0.88em, fill: rgb("354d5a"), { for char in value { if char == " " { h(0.6em) } else { box(text(char)) } } })
#let book-code-text(value, color) = text(fill: rgb(color), {
  for (index, item) in value.split("\\n").enumerate() {
    if index > 0 { linebreak() }
    for char in item.replace("\\t", "    ") {
      if char == " " { h(0.6em) } else { box(text(char)) }
    }
  }
})
#let book-code-rich(body, language) = block(width: 100%, breakable: true, inset: 10pt, fill: rgb("f1f4f6"), radius: 3pt, above: 10pt, below: 12pt)[
  #set par(justify: false, leading: 0.55em, spacing: 0pt)
  #set text(font: ("JetBrains Mono", "Noto Sans SC"), size: 8pt)
  #if language != "" { block(below: 4pt, text(size: 7pt, fill: book-muted, language)) }
  #body
]
#let book-math(body, display, original) = if display {
  block(width: 100%, above: 8pt, below: 8pt)[#layout(size => {
    let formula = math.equation(block: true, body)
    let dimensions = measure(math.equation(math.display(body)))
    if dimensions.width > size.width * 1.5 { par(justify: false)[#book-code-inline(original)] } else if dimensions.width > size.width { align(center, scale(x: size.width / dimensions.width * 100%, reflow: true, formula)) } else { formula }
  })]
} else { math.equation(body) }
#let book-image(path) = block(width: 100%, above: 10pt, below: 10pt)[#layout(size => {
  let picture = image(path)
  let dimensions = measure(picture)
  let factor = calc.min(1, size.width / dimensions.width, 180mm / dimensions.height)
  align(center, image(path, width: dimensions.width * factor))
})]
#v(1fr)
#line(length: 32mm, stroke: 2pt + book-accent)
#v(12mm)
#text(size: ${title.length > 65 ? 26 : 32}pt, weight: "bold", fill: book-ink)[${text(title)}]
#v(8mm)
#text(size: 11pt, fill: book-muted)[${text(`${chapters} 章`)}]
#v(1fr)
#text(size: 9pt, fill: book-muted)[SmartReader]
#pagebreak()
#counter(page).update(1)
#set page(header: [#text(size: 8pt, fill: book-muted)[${text(title)}]#v(3pt)#line(length: 100%, stroke: 0.4pt + rgb("d7dfe5"))], footer: context align(center, text(size: 9pt, fill: book-muted, counter(page).display("1"))))
#outline(title: [目录], indent: 1.2em)
#pagebreak()
`;
}

/** Convert only our safe DOM vocabulary; all user text remains quoted data. */
export function createBookPdfSource(book: RenderedBook): BookPdfSource {
    if (!book.pages.length) throw new Error('书稿没有可导出的章节。');
    return new BookConverter(book).convert();
}

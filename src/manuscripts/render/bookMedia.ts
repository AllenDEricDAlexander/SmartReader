import type {Element, ElementContent, Root, RootContent} from 'hast';
import type {ReadBookAsset} from '../renderTypes';

export type ReportWarning = (message: string) => void;

const MAX_IMAGE_URL = 30_000_000;
const RASTER_URI = /^data:image\/(?:png|jpeg|gif|webp|bmp|x-icon|vnd\.microsoft\.icon|avif);base64,[a-z\d+/]+={0,2}$/i;
const SVG_URI = /^data:image\/svg\+xml(;charset=utf-8)?(;base64)?,(.*)$/is;

function validatedSvg(svg: string): boolean {
    if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(svg)) return false;
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    if (doc.documentElement.localName !== 'svg' || doc.querySelector('parsererror')) return false;

    function localCss(css: string): boolean {
        if (/@import|\\/i.test(css)) return false;
        return [...css.matchAll(/url\s*\(([^)]*)\)/gi)].every(match => /^["']?#[\w:.-]+["']?$/.test(match[1].trim()));
    }
    for (const el of [doc.documentElement, ...doc.documentElement.querySelectorAll('*')]) {
        if (/^(script|foreignObject|iframe|object|embed|audio|video|link|animate|set)$/i.test(el.localName)) return false;
        if (el.localName === 'style' && !localCss(el.textContent ?? '')) return false;
        for (const attr of el.attributes) {
            if (/^on/i.test(attr.localName)) return false;
            if (/^(href|src)$/i.test(attr.localName) && !attr.value.startsWith('#') && !RASTER_URI.test(attr.value)) return false;
            if (/url\s*\(/i.test(attr.value) && !localCss(attr.value)) return false;
            if (attr.localName === 'style' && !localCss(attr.value)) return false;
        }
    }
    return true;
}

export function validateDataImage(url: string): string | undefined {
    if (url.length > MAX_IMAGE_URL) return undefined;
    if (RASTER_URI.test(url)) return url;
    const match = url.match(SVG_URI);
    if (!match) return undefined;
    try {
        const xml = match[2]
            ? new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from(atob(match[3]), char => char.charCodeAt(0)))
            : decodeURIComponent(match[3]);
        return validatedSvg(xml) ? svgDataUri(xml) : undefined;
    } catch {
        return undefined;
    }
}

function svgDataUri(svg: string): string {
    const bytes = new TextEncoder().encode(svg);
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 8192) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return 'data:image/svg+xml;base64,' + btoa(binary);
}

export async function embedBookImage(
    node: Element,
    src: string,
    resolvePath: (chapterPath: string, requested: string) => string | undefined,
    chapterPath: string,
    readAsset: ReadBookAsset,
    cache: Map<string, Promise<string | undefined>>,
    warn: ReportWarning,
): Promise<void> {
    let dataUri: string | undefined;
    if (/^data:/i.test(src)) {
        dataUri = validateDataImage(src);
    } else {
        // Absolute remote, protocol-relative, or OS paths must never be fetched.
        const path = resolvePath(chapterPath, src.split(/[?#]/)[0]);
        if (path) {
            if (!cache.has(path)) {
                cache.set(path, Promise.resolve().then(() => readAsset(path)).then(validateDataImage, () => undefined));
            }
            dataUri = await cache.get(path);
        }
    }
    if (dataUri) {
        node.properties.src = dataUri;
        node.properties.decoding = 'async';
        return;
    }
    const label = String(node.properties.alt ?? '').trim();
    warn(`无法嵌入图片：${src.startsWith('data:') ? label || '内联图片' : src || label || '空路径'}`);
    node.tagName = 'span';
    node.properties = {className: ['book-image-missing'], role: 'img', ariaLabel: label || '图片无法加载'};
    node.children = [{type: 'text', value: label ? `图片无法加载 · ${label}` : '图片无法加载'}];
}

const languageAliases: Record<string, string> = {
    js: 'javascript', ts: 'typescript', py: 'python', sh: 'bash', shell: 'bash',
    rs: 'rust', yml: 'yaml', md: 'markdown', xml: 'html', cxx: 'cpp', 'c++': 'cpp',
};
const languageLoaders = {
    javascript: () => import('shiki/langs/javascript.mjs'),
    typescript: () => import('shiki/langs/typescript.mjs'),
    jsx: () => import('shiki/langs/jsx.mjs'),
    tsx: () => import('shiki/langs/tsx.mjs'),
    python: () => import('shiki/langs/python.mjs'),
    java: () => import('shiki/langs/java.mjs'),
    rust: () => import('shiki/langs/rust.mjs'),
    go: () => import('shiki/langs/go.mjs'),
    bash: () => import('shiki/langs/bash.mjs'),
    json: () => import('shiki/langs/json.mjs'),
    yaml: () => import('shiki/langs/yaml.mjs'),
    toml: () => import('shiki/langs/toml.mjs'),
    sql: () => import('shiki/langs/sql.mjs'),
    html: () => import('shiki/langs/html.mjs'),
    css: () => import('shiki/langs/css.mjs'),
    c: () => import('shiki/langs/c.mjs'),
    cpp: () => import('shiki/langs/cpp.mjs'),
    markdown: () => import('shiki/langs/markdown.mjs'),
};

async function createBookHighlighter() {
    const [{createHighlighterCore}, {createJavaScriptRegexEngine}] = await Promise.all([
        import('shiki/core'), import('shiki/engine/javascript'),
    ]);
    return createHighlighterCore({
        themes: [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark.mjs')],
        langs: [],
        engine: createJavaScriptRegexEngine(),
    });
}

let highlighter: ReturnType<typeof createBookHighlighter> | undefined;
const loadedLanguages = new Map<string, Promise<void>>();

function textContent(node: Element): string {
    return node.children.map(child => child.type === 'text' ? child.value : child.type === 'element' ? textContent(child) : '').join('');
}

function classes(node: Element): string[] {
    return Array.isArray(node.properties.className) ? node.properties.className.map(String) : [];
}

async function highlight(pre: Element, code: Element, lang: string, warn: ReportWarning): Promise<void> {
    pre.properties.className = ['book-code'];
    if (!lang) return;
    pre.properties.dataLanguage = lang;
    const languageName = lang.split(',')[0].toLowerCase();
    const normalized = languageAliases[languageName] ?? languageName;
    const source = textContent(code);
    if (!Object.hasOwn(languageLoaders, normalized) || source.length > 40_000) return;
    try {
        const engine = await (highlighter ??= createBookHighlighter());
        if (!loadedLanguages.has(normalized)) {
            const loader = languageLoaders[normalized as keyof typeof languageLoaders];
            loadedLanguages.set(normalized, loader().then(module => engine.loadLanguage(module.default)));
        }
        await loadedLanguages.get(normalized);
        const lines = engine.codeToTokensWithThemes(source, {
            lang: normalized,
            themes: {light: 'github-light', dark: 'github-dark'},
        });
        const children: ElementContent[] = [];
        lines.forEach((line, index) => {
            if (index) children.push({type: 'text', value: '\n'});
            for (const token of line) {
                const light = token.variants.light.color;
                const dark = token.variants.dark.color;
                if (light && dark && /^#[\da-f]{6}$/i.test(light) && /^#[\da-f]{6}$/i.test(dark)) {
                    children.push({
                        type: 'element',
                        tagName: 'span',
                        properties: {className: ['book-token'], style: `--book-token-light:${light};--book-token-dark:${dark}`},
                        children: [{type: 'text', value: token.content}],
                    });
                } else {
                    children.push({type: 'text', value: token.content});
                }
            }
        });
        // Keep the exact source, including whitespace and line endings.
        const highlighted = {...code, children};
        if (textContent(highlighted) === source) code.children = children;
    } catch {
        warn(`代码高亮不可用：${lang}`);
    }
}

async function mathNode(code: Element, display: boolean, warn: ReportWarning): Promise<Element> {
    const tex = textContent(code).trim();
    const wrapper: Element = {
        type: 'element',
        tagName: display ? 'div' : 'span',
        properties: {className: ['book-math', ...(display ? ['book-math-display'] : [])], dataTex: tex},
        children: [{type: 'text', value: tex}],
    };
    try {
        const {default: katex} = await import('katex');
        const markup = katex.renderToString(tex, {
            output: 'mathml', displayMode: display, throwOnError: true, trust: false,
            maxExpand: 1000, maxSize: 20, strict: 'warn',
        });
        wrapper.children = [{type: 'raw', value: markup}];
    } catch {
        warn('数学公式未能解析，已保留原始内容。');
    }
    return wrapper;
}

let mermaidId = 0;
let mermaidQueue: Promise<unknown> = Promise.resolve();
const diagramCache = new Map<string, Promise<string | undefined>>();

async function diagramNode(source: string): Promise<Element | undefined> {
    // Disable configuration directives, HTML labels, callbacks, external media and CSS URLs.
    const firstLine = source.trimStart().split('\n')[0];
    if (source.length > 30_000
        || !/^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|pie|gantt|journey)\b/.test(firstLine)
        || /%%\s*\{|<\/?[a-z!][^>]*>|\b(?:https?|data|file):|\b(?:click|link|image|icon|url)\s*[\s:(]|@import|\\/i.test(source)) {
        return undefined;
    }
    let pending = diagramCache.get(source);
    if (!pending) {
        pending = mermaidQueue.then(async () => {
            const {default: mermaid} = await import('mermaid');
            mermaid.initialize({
                startOnLoad: false,
                securityLevel: 'strict',
                theme: 'neutral',
                // Typst reads SVG presentation attributes, without a browser's
                // CSS variable cascade. Emit literal colors for both outputs.
                deterministic: true,
                output: {cssVariables: false, dataAst: false},
                maxTextSize: 30_000,
                maxEdges: 250,
                suppressErrorRendering: true,
            });
            const id = 'sr-book-diagram-' + ++mermaidId;
            const {svg} = await mermaid.render(id, source);
            return validatedSvg(svg) ? svgDataUri(svg) : undefined;
        }).catch(() => undefined);
        mermaidQueue = pending;
    } else {
        diagramCache.delete(source);
    }
    diagramCache.set(source, pending);
    while (diagramCache.size > 24) diagramCache.delete(diagramCache.keys().next().value!);

    const dataUri = await pending;
    if (!dataUri) return undefined;
    return {
        type: 'element',
        tagName: 'figure',
        properties: {className: ['book-diagram']},
        children: [{
            type: 'element',
            tagName: 'img',
            properties: {src: dataUri, alt: 'Mermaid diagram'},
            children: [],
        }],
    };

}

/** Improve sanitized content using local, lazily loaded renderers. */
export async function enrichBookContent(tree: Root, warn: ReportWarning, signal?: AbortSignal): Promise<void> {
    async function walk(parent: Element | Root): Promise<void> {
        for (let index = 0; index < parent.children.length; index++) {
            signal?.throwIfAborted();
            const node: RootContent | ElementContent = parent.children[index];
            if (node.type !== 'element') continue;
            const child = node.children[0];
            if (node.tagName === 'pre' && child?.type === 'element' && child.tagName === 'code') {
                const lang = classes(child).find(value => value.startsWith('language-'))?.slice(9) ?? '';
                if (lang === 'math') {
                    parent.children[index] = await mathNode(child, true, warn);
                } else if (lang === 'mermaid') {
                    const diagram = await diagramNode(textContent(child).trim());
                    if (diagram) parent.children[index] = diagram;
                    else {
                        warn('Mermaid 图表未能渲染，已保留源代码。');
                        await highlight(node, child, lang, warn);
                    }
                } else {
                    await highlight(node, child, lang, warn);
                }
            } else if (node.tagName === 'code' && classes(node).includes('math-inline')) {
                parent.children[index] = await mathNode(node, false, warn);
            } else {
                await walk(node);
            }
        }
    }
    await walk(tree);
}

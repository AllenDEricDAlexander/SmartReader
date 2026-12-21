import remarkFrontmatter from 'remark-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import {unified} from 'unified';
import {visit} from 'unist-util-visit';

const processor = unified().use(remarkParse).use(remarkFrontmatter, ['yaml', 'toml']).use(remarkGfm).use(remarkMath);
const editableTypes = new Set([
    'root', 'paragraph', 'text', 'heading', 'strong', 'emphasis', 'delete', 'inlineCode',
    'code', 'blockquote', 'list', 'listItem', 'break', 'thematicBreak', 'link', 'image',
    'table', 'tableRow', 'tableCell',
]);

/** Only structures supported by the visual editor may be loaded into it. */
export function supportsRichEditing(markdown: string): boolean {
    try {
        let supported = true;
        visit(processor.parse(markdown), node => {
            if (!editableTypes.has(node.type)) supported = false;
            if (node.type === 'code' && node.meta) supported = false;
            // Book directives and extension syntax can be parsed as ordinary text by CommonMark.
            if (node.type === 'text' && /\{%|%\}|\{\{\s*#|\{\{\s*[^{}]+\}\}|(?:^|\n)\s*:::[\w ]|\{#[^}]+\}|\[![A-Z]+\]/u.test(node.value)) {
                supported = false;
            }
        });
        return supported;
    } catch {
        return false;
    }
}

export function headingOffsets(markdown: string): number[] {
    const offsets: number[] = [];
    visit(processor.parse(markdown), 'heading', node => {
        if (node.position?.start.offset !== undefined) offsets.push(node.position.start.offset);
    });
    return offsets;
}

export function isLocalImagePath(path: string): boolean {
    const value = path.trim();
    return value.length > 0 && !/^(?:[a-z][\w+.-]*:|[\\/])/i.test(value) && !/[\u0000-\u001f\u007f]/u.test(value);
}

export function safeLink(url: string): boolean {
    if (!url || /[\u0000-\u001f\u007f-\u00a0\u200b-\u200d\u2028\u2029\ufeff]/u.test(url)) return false;
    const normalized = url.replace(/ /g, '');
    return !/^[a-z][a-z0-9+.-]*:/i.test(normalized) || /^(?:https?|mailto|tel):/i.test(url);
}

export function markdownImage(url: string, name: string): string {
    const alt = name.replace(/\.[^.]+$/, '').replace(/[\\\[\]]/g, '\\$&').replace(/[\r\n]/g, ' ');
    return `![${alt}](<${url.replace(/>/g, '%3E').replace(/</g, '%3C')}>)`;
}

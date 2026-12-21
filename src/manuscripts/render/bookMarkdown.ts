import type {ReportWarning} from './bookMedia';

function escapeAttribute(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Convert common standalone GitBook blocks before parsing Markdown, leaving code intact. */
export function prepareMarkdown(markdown: string, warn: ReportWarning): string {
    let fence: string | undefined;
    return markdown.split(/\r?\n/).map(line => {
        const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
        if (marker) {
            const run = marker[1];
            if (!fence) fence = run;
            else if (run[0] === fence[0] && run.length >= fence.length && !marker[2].trim()) fence = undefined;
            return line;
        }
        if (fence || /^\s{4}|^\t/.test(line)) return line;

        const hint = line.match(/^\s*\{%\s*hint\s+style=["']?(info|warning|danger|success)["']?\s*%\}\s*$/i);
        if (hint) return `\n<blockquote class="book-hint-${hint[1].toLowerCase()}">\n\n`;
        if (/^\s*\{%\s*endhint\s*%\}\s*$/.test(line)) return '\n</blockquote>\n';
        if (/^\s*\{%\s*tabs\s*%\}\s*$/.test(line)) return '\n<section class="book-tabs">\n\n';
        if (/^\s*\{%\s*endtabs\s*%\}\s*$/.test(line)) return '\n</section>\n';
        const tab = line.match(/^\s*\{%\s*tab\s+title=(["'])(.*?)\1\s*%\}\s*$/);
        if (tab) return `\n<details class="book-tab" open><summary>${escapeAttribute(tab[2])}</summary>\n\n`;
        if (/^\s*\{%\s*endtab\s*%\}\s*$/.test(line)) return '\n</details>\n';

        if (/\{\{\s*#(?:include|rustdoc_include|playground)\b/.test(line)) {
            warn('mdBook 的外部文件引用需要手动展开。');
        }
        if (/^\s*\{%\s*(?!end(?:hint|tab|tabs)\b)\w+/.test(line)) {
            warn('存在尚未转换的 GitBook 模板标记。');
        }
        return line;
    }).join('\n');
}

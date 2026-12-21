import {describe, expect, it} from 'vitest';
import {headingOffsets, isLocalImagePath, markdownImage, safeLink, supportsRichEditing} from './markdownSupport';

describe('manuscript visual editing compatibility', () => {
    it('accepts CommonMark and GFM used by ordinary chapters', () => {
        expect(supportsRichEditing('# 标题\n\n**正文**\n\n- [x] 任务\n\n| 列 | 值 |\n| --- | --- |\n| 一 | 二 |\n\n![图片](../assets/p.png)')).toBe(true);
        expect(supportsRichEditing('```html\n<script>literal sample</script>\n```')).toBe(true);
    });

    it.each([
        '---\ntitle: 章节\n---\n正文',
        '+++\ntitle = "章节"\n+++\n正文',
        '正文\n\n{% hint style="info" %}\n内容\n{% endhint %}',
        '{{#include chapter.md}}',
        '<script>alert(1)</script>',
        '文字 <img src="a.png">',
        '[链接][ref]\n\n[ref]: ./next.md',
        '脚注[^1]\n\n[^1]: 注释',
        '公式 $x^2$。',
        '```js line-numbers\nconsole.log(1)\n```',
        '> [!NOTE]\n> 提示',
        '::: warning\n提示\n:::',
    ])('preserves structures requiring a source editor: %s', markdown => {
        expect(supportsRichEditing(markdown)).toBe(false);
    });

    it('counts parsed headings in document order, including setext and nested headings', () => {
        const markdown = '# 第一章\n\n二级标题\n---\n\n```md\n## 无效\n```\n\n> ### 引用内标题\n';
        expect(headingOffsets(markdown)).toEqual([0, markdown.indexOf('二级标题'), markdown.indexOf('### 引用内标题')]);
    });

    it('allows only relative local image resolution', () => {
        expect(isLocalImagePath('../assets/图片.png')).toBe(true);
        for (const url of ['https://example.com/a.png', '//example.com/a.png', '/etc/a.png', 'file:///tmp/a.png', 'data:image/png;base64,A=', '\\server\\a.png']) {
            expect(isLocalImagePath(url)).toBe(false);
        }
    });

    it('escapes names and relative asset paths as Markdown and rejects unsafe links', () => {
        expect(markdownImage('assets/图片 (1).png', '图[一].png')).toBe('![图\\[一\\]](<assets/图片 (1).png>)');
        expect(safeLink('https://example.com')).toBe(true);
        expect(safeLink('../chapter.md')).toBe(true);
        expect(safeLink('javascript:alert(1)')).toBe(false);
        expect(safeLink('java\nscript:alert(1)')).toBe(false);
    });
});

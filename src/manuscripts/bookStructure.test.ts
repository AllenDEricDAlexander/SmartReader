import {describe, expect, it} from 'vitest';
import {planChapterAction} from './chapterActions';
import {openBook, orderedPages, rowsOf, summaryText} from './bookStructure';
import {relativeUrl, resolveBookUrl, withinBook} from './bookPaths';

function load(map: Record<string, string>, entry: string | null = null) {
    return openBook({entry, root: '/tmp/工程手册', files: Object.entries(map).map(([path, text]) =>
        ({path, text, revision: 'old-' + path}))});
}
const git = {
    '.gitbook.yaml': 'root: ./docs/\nstructure:\n  readme: pages/intro.md\n  summary: nav/index.md',
    'docs/nav/index.md': '# 目录\n\n* [首页](pages/intro.md)\n\n## 实战\n\n* [环境](pages/start.md "准备工作")\n  * [运行](pages/运行%20app.md)\n* [外链](https://example.org)\n',
    'docs/pages/intro.md': '# 项目入门\n',
    'docs/pages/start.md': '## 依赖',
    'docs/pages/运行 app.md': '运行程序',
    'docs/draft.md': '草稿',
    'PRIVATE.md': '别的项目',
};
const md = {
    'book.toml': '[book]\ntitle = "工程实践"\nsrc = "chapters"',
    'chapters/SUMMARY.md': '# Summary\n\n[前言](preface.md)\n\n# 基础\n\n- [安装](install.md)\n    - [配置](setup.md)\n    - [运行]()\n\n---\n\n# 深入\n\n- [部署](deploy.md)\n\n[后记](after.md)',
    ...Object.fromEntries(['preface', 'install', 'setup', 'deploy', 'after'].map(k => ['chapters/' + k + '.md', k])),
};

describe('Markdown book structure', () => {
    it('reads GitBook root and custom structure relative to root, not the summary folder', () => {
        const book = load(git);
        expect(book).toMatchObject({format: 'gitbook', title: '项目入门', source: 'docs', summary: 'docs/nav/index.md'});
        expect(orderedPages(book).map(p => [p.title, p.depth, p.group])).toEqual([
            ['首页', 0, undefined], ['环境', 0, '实战'], ['运行', 1, '实战'],
        ]);
        expect(book.unlisted.map(item => item.path)).toEqual(['docs/draft.md']);
        expect(summaryText(book, book.nodes)).toContain('[环境](pages/start.md "准备工作")');
    });
    it('supports mdBook parts, unnumbered prefix/suffix, drafts, separators and indented chapters', () => {
        const book = load(md);
        expect(book).toMatchObject({title: '工程实践', format: 'mdbook', source: 'chapters'});
        expect(rowsOf(book.nodes).map(({node}) => node.kind)).toEqual([
            'page', 'group', 'page', 'page', 'draft', 'separator', 'group', 'page', 'page',
        ]);
        expect(orderedPages(book).map(p => p.title)).toEqual(['前言', '安装', '配置', '部署', '后记']);
        expect(summaryText(book, book.nodes)).toBe(md['chapters/SUMMARY.md'] + '\n');
        const id = rowsOf(book.nodes).find(r => r.node.kind === 'draft')!.node.id;
        const {changes} = planChapterAction(book, {kind: 'create', draftId: id, label: '运行', fileName: 'run'});
        expect(changes[0]).toMatchObject({path: 'chapters/run.md', revision: null});
        expect(changes[1].text).toContain('    - [运行](run.md)');
    });
    it('edits just SUMMARY on reorder, keeps paths stable and does not allow cycles', () => {
        const book = load(git);
        const {changes} = planChapterAction(book, {kind: 'move', id: 'file:docs/pages/运行 app.md',
            targetId: 'file:docs/pages/start.md', placement: 'before'});
        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({path: book.summary, revision: 'old-docs/nav/index.md'});
        expect(changes[0].text).toContain('* [运行](pages/运行%20app.md)\n* [环境]');
        expect(() => planChapterAction(book, {kind: 'move', id: 'file:docs/pages/start.md',
            targetId: 'file:docs/pages/运行 app.md', placement: 'inside'})).toThrow('自身');
        const remove = planChapterAction(book, {kind: 'remove', id: 'file:docs/pages/start.md'});
        expect(remove.changes).toHaveLength(1);
        expect(remove.changes[0].text).toContain('* [运行]');
        expect(remove.changes[0].text).not.toContain('start.md');
    });
    it('creates and adds files, handles custom filenames and preserves CRLF', () => {
        const book = load({'SUMMARY.md': '# 目录\r\n\r\n* [首页](README.md)\r\n', 'README.md': '# Book', 'a.md': 'A'});
        expect(planChapterAction(book, {kind: 'include', id: 'file:a.md'}).changes[0].text).toContain('[a](a.md)');
        const {changes} = planChapterAction(book, {kind: 'create', label: 'a[b] *c*', fileName: 'docs/图 (1)'});
        expect(changes[0].path).toBe('docs/图 (1).md');
        expect(changes[1].text).toContain('(docs/图%20%281%29.md)\r\n');
        for (const fileName of ['a.md', '../a', '/abc', 'a/../b', 'SUMMARY.md']) {
            expect(() => planChapterAction(book, {kind: 'create', label: '新章节', fileName})).toThrow();
        }
    });
    it('infers a hierarchy without writing a summary and keeps single files independent', () => {
        const files = {'README.md': '# Java', 'c/README.md': '# 入门', 'c/first.md': '# 第一步', 'd/next.md': 'x'};
        const project = load(files);
        expect(orderedPages(project).map(p => p.title)).toEqual(['Java', '入门', '第一步', 'next']);
        expect(planChapterAction(project, {kind: 'initialize'}).changes[0].revision).toBeNull();
        const single = load(files, 'c/first.md');
        expect(orderedPages(single)).toHaveLength(1);
        expect(single.summary).toBeNull();
    });
    it('never overwrites unfamiliar syntax or duplicated paths and rejects paths outside the chosen folder', () => {
        for (const summary of ['<!-- retain me -->\n* [页](a.md)', '* [A](a.md)\n* [B](./a.md)', '* [私有](../bad.md)']) {
            const book = load({'SUMMARY.md': summary, 'a.md': 'a'});
            expect(book.structuralError).toBeTruthy();
            expect(() => summaryText(book, book.nodes)).toThrow();
        }
        expect(() => load({'.gitbook.yaml': 'root: ../'})).toThrow();
        expect(() => load({'book.toml': '[book]\nsrc="/etc"'})).toThrow();
        expect(() => resolveBookUrl('a', '%2e%2e/%2e%2e/private')).toThrow();
        expect(() => withinBook('', 'C:/private')).toThrow();
        expect(relativeUrl('pages', 'assets/插图 2.png')).toBe('../assets/插图%202.png');
    });
});

it('excludes suppressed chapters inside comments and fenced examples from both exports', () => {
    const project = load({
        'SUMMARY.md': '# 目录\n\n* [公开](visible.md)\n\n<!--\n* [暂不发布](hidden.md)\n-->\n\n~~~markdown\n* [示例](example.md)\n~~~',
        'visible.md': '可见', 'hidden.md': '私有草稿', 'example.md': '样例',
    });
    expect(orderedPages(project).map(item => item.path)).toEqual(['visible.md']);
    expect(project.unlisted.map(node => node.path)).toEqual(['hidden.md','example.md']);
    expect(project.structuralError).toBeDefined();
});

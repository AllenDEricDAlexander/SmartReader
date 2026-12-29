import {
    BookOpen, Check, ChevronLeft, ChevronRight, CircleAlert, Columns2, Download, FilePlus2, ListTree,
    PanelLeft, RefreshCw, Save, X,
} from 'lucide-react';
import {
    type MouseEvent, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react';
import {toString} from 'mdast-util-to-string';
import {unified} from 'unified';
import remarkParse from 'remark-parse';
import remarkFrontmatter from 'remark-frontmatter';
import {visit} from 'unist-util-visit';
import {BookDialog} from './BookDialog';
import {BookExportDialog} from './BookExportDialog';
import {BookLink} from './BookLink';
import {BookPreview} from './BookPreview';
import {ChapterTree} from './ChapterTree';
import {ChapterDialog} from './ChapterDialog';
import {BookEditor, supportsRichEditing} from './editor/BookEditor';
import {type BookSession, hasEdits, messageOf} from './bookSession';
import {formatNames, orderedPages} from './bookStructure';
import {rememberBook} from './recentBooks';
import './manuscriptWorkspace.css';

type Mode = 'rich' | 'source' | 'preview' | 'split';
const modes = [['rich', '编辑'], ['source', '源码'], ['preview', '预览']] as const;
const headingParser = unified().use(remarkParse).use(remarkFrontmatter, ['yaml','toml']);
function outlineOf(text: string) {
    const headings: {text: string; depth: number}[] = [];
    visit(headingParser.parse(text), 'heading', item => {
        headings.push({text: toString(item).replace(/\s*\{#[^}]+\}$/, '') || '无标题', depth:item.depth});
    });
    return headings;
}

type Props = {session: BookSession; active: boolean; onShelf(): void};
export default function ManuscriptWorkspace({session, active, onShelf}: Props) {
    const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
    const {project, path, text, generation, busy, error, saving} = state;
    const dirty = hasEdits(state);
    const summary = path === project.summary;
    const [choice, choose] = useState<{mode: Mode}>({mode: 'rich'});
    // Each explicit choice rechecks compatibility, even when a chapter originally
    // fell back to source. Never remount the editor mid-composition while typing.
    const fallback = useMemo(() => !summary && choice.mode === 'rich' && !supportsRichEditing(text),
        [generation, choice, summary]);
    const mode: Mode = summary || fallback ? 'source' : choice.mode;
    const [narrow, setNarrow] = useState(() => window.innerWidth < 1030);
    const [normalLeft, setNormalLeft] = useState(true);
    const [splitLeft, setSplitLeft] = useState(false);
    const compactSplit = narrow && mode === 'split';
    const left = compactSplit ? splitLeft : normalLeft;
    const setLeft = compactSplit ? setSplitLeft : setNormalLeft;
    const [wideRight, setWideRight] = useState(true);
    const [narrowRight, setNarrowRight] = useState(false);
    const right = narrow ? narrowRight : wideRight;
    const setRight = narrow ? setNarrowRight : setWideRight;
    const previousNonSplitMode = useRef<Exclude<Mode, 'split'>>('rich');
    const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
    const [exporting, setExporting] = useState(false);
    const [newPage, setNewPage] = useState(false);
    const [reloading, setReloading] = useState(false);
    const [rescuePath, setRescuePath] = useState('');
    const [copying, setCopying] = useState(false);
    const [notice, setNotice] = useState('');
    const [issue, setIssue] = useState('');
    const [highlight, setHighlight] = useState(0);
    const [link, setLink] = useState<{url: string; element: Element; rect: DOMRect}>();
    const jumpTop = useRef<number>();
    const [anchor, setAnchor] = useState<string>();
    const search = useRef<HTMLInputElement>(null);
    const scroll = useRef<HTMLDivElement>(null);
    const delayedText = useDeferredValue(text);
    const headings = useMemo(() => summary ? [] : outlineOf(delayedText), [summary, delayedText]);
    const chapters = useMemo(() => orderedPages(project), [project]);
    const index = chapters.findIndex(page => page.path === path);
    const current = chapters[index];
    const showRight = right && mode !== 'split' && !summary && Boolean(path);
    const status = error ? '保存失败' : saving ? '正在保存…' : dirty ? '未保存' : '已保存';

    const report = useCallback((e: unknown) => setIssue(messageOf(e)), []);
    const save = useCallback(async () => {
        try {
            await session.finish();
            setIssue('');
        } catch (e) {
            if (!session.getSnapshot().error) report(e);
        }
    }, [session, report]);
    function select(target: string, id?: string) {
        setIssue('');
        setLink(undefined);
        if (target === path) {
            if (id) scroll.current?.scrollTo({top:0});
            return;
        }
        void session.select(target).then(() => setAnchor(id)).catch(report);
    }

    function editLink(event: MouseEvent<HTMLDivElement>) {
        const element = (event.target as Element).closest('a[href]');
        const url = element?.getAttribute('href');
        if (!element || !url || mode !== 'rich') return;
        event.preventDefault();
        setLink({url, element, rect: element.getBoundingClientRect()});
    }

    async function changeMode(next: Mode) {
        if (next === mode || busy) return;
        try {
            await session.capture();
            if (next === 'rich' && !supportsRichEditing(session.getSnapshot().text)) {
                if (!fallback) {
                    setNotice('本章包含扩展语法，请在源码模式编辑，以保留原始格式。');
                }
                return;
            }
            if (next !== 'split') {
                previousNonSplitMode.current = next;
            }
            choose({mode: next});
            setAnchor(undefined);
            setIssue('');
            setNotice('');
        } catch (e) {report(e);}
    }
    async function reload(discard = false) {
        try {
            await session.capture();
            if (hasEdits(session.getSnapshot()) && !discard) {
                setReloading(true);
                return;
            }
            await session.reload(discard);
            setNotice('已从磁盘重新载入');
            setRescuePath('');
            setIssue('');
            setReloading(false);
        } catch (e) {setReloading(false); report(e);}
    }
    async function saveCopy() {
        setCopying(true);
        setIssue('');
        try {
            setRescuePath(await session.rescue());
            setReloading(true);
        } catch (e) { report(e); }
        finally { setCopying(false); }
    }

    useEffect(() => {
        if (!notice) return;
        const timer = setTimeout(() => setNotice(''), 4000);
        return () => clearTimeout(timer);
    }, [notice]);

    useEffect(() => {
        rememberBook(session);
    }, [path, session]);
    useLayoutEffect(() => {
        if (scroll.current) scroll.current.scrollTop = 0;
        jumpTop.current = undefined;
        setLink(undefined);
        setHighlight(0);
    }, [generation, mode]);
    useEffect(() => {
        if (!active) {
            setLink(undefined);
            void session.finish().catch(() => undefined);
            return;
        }
        const keys = (event: KeyboardEvent) => {
            if (event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey ||
                document.querySelector('dialog[open]')) return;
            if (event.key.toLowerCase() === 's') {
                event.preventDefault();
                event.stopPropagation();
                void save();
            }
            if (event.key.toLowerCase() === 'f') {
                event.preventDefault();
                event.stopPropagation();
                setLeft(true);
                if (narrow && !compactSplit) setRight(false);
                requestAnimationFrame(() => {search.current?.focus();search.current?.select();});
            }
        };
        window.addEventListener('keydown', keys, true);
        return () => window.removeEventListener('keydown', keys, true);
    }, [active, session, save, setLeft, narrow, compactSplit]);
    useEffect(() => {
        const resize = () => setNarrow(window.innerWidth < 1030);
        window.addEventListener('resize', resize);
        return () => window.removeEventListener('resize', resize);
    }, []);

    function trackHeading() {
        const view = scroll.current;
        if (!view || mode === 'source') return;
        if (link) {
            // Browsers can deliver a queued scroll event after a click near the
            // end of a page. Keep the actions attached to a still-visible link.
            const rect = link.element.getBoundingClientRect();
            const viewport = view.getBoundingClientRect();
            if (!link.element.isConnected || rect.bottom <= viewport.top || rect.top >= viewport.bottom) setLink(undefined);
            else if (rect.top !== link.rect.top || rect.left !== link.rect.left) setLink({...link, rect});
        }
        // scrollIntoView can clamp near the foot of a chapter. Keep the explicit
        // selection until the reader actually moves away from that position.
        if (jumpTop.current === view.scrollTop) return;
        jumpTop.current = undefined;
        if (view.scrollTop > 0 && view.scrollTop + view.clientHeight >= view.scrollHeight - 1) {
            setHighlight(Math.max(0, headings.length - 1));
            return;
        }
        const threshold = view.getBoundingClientRect().top + 85;
        let previous = 0;
        view.querySelectorAll('.ProseMirror :is(h1,h2,h3,h4,h5,h6),.sr-book-content :is(h1,h2,h3,h4,h5,h6)')
            .forEach((el, i) => {if (el.getBoundingClientRect().top <= threshold) previous = i;});
        setHighlight(previous);
    }
    function jump(i: number) {
        if (mode === 'preview') {
            scroll.current?.querySelectorAll('.sr-book-content :is(h1,h2,h3,h4,h5,h6)')[i]?.scrollIntoView({block:'start'});
        } else session.editor?.scrollToHeading(i);
        jumpTop.current = scroll.current?.scrollTop;
        setHighlight(i);
    }
    async function openExport() {
        try {
            await session.finish();
            setIssue('');
            setExporting(true);
        } catch (e) {report(e);}
    }

    return <div className="manuscript" data-left={left} data-right={showRight} data-mode={mode}>
        <header className="book-bar">
            <button type="button" className="book-icon" aria-label="全书目录" aria-pressed={left} title="显示或隐藏全书目录"
                    onClick={() => {
                        if (narrow && !left && !compactSplit) setRight(false);
                        setLeft(!left);
                    }}><PanelLeft size={17}/></button>
            <div role="group" aria-label="写作模式" className="book-modes">
                {modes.map(([key, label]) => <button type="button" key={key}
                    aria-pressed={mode === key}
                    disabled={!path || (summary && key !== 'source') || busy}
                    onClick={() => void changeMode(key)}>{label}</button>)}
                <button type="button" title="源码与预览并排" aria-pressed={mode === 'split'}
                        disabled={!path || summary || busy}
                        onClick={() => void changeMode(mode === 'split' ? previousNonSplitMode.current : 'split')}><Columns2 size={14}/>分屏</button>
            </div>
            <div className="book-format-slot" ref={setToolbar}/>
            <div className="book-bar-actions">
                <button type="button" className="book-save"
                        data-state={error ? 'error' : dirty ? 'dirty' : 'saved'}
                        title="保存当前章节 (⌘ / Ctrl + S)" aria-label="保存当前章节"
                        disabled={!path || saving || busy || (!dirty && !error)} onClick={() => void save()}>
                    {error ? <CircleAlert size={15}/> : dirty || saving ? <Save size={15}/> : <Check size={15}/>}
                    <span>{status}</span>
                </button>
                <button type="button" className="book-icon" title="重新载入磁盘文件" aria-label="重新载入书稿"
                        disabled={busy || saving} onClick={() => void reload()}><RefreshCw size={15}/></button>
                <button className="primary-action" type="button" disabled={busy || !path}
                        onClick={() => void openExport()}><Download size={16}/>导出</button>
                <button type="button" className="book-icon" title="显示或隐藏本章大纲" aria-label="本章大纲" aria-pressed={showRight}
                        disabled={!path || mode === 'split' || summary} onClick={() => {
                            if (narrow && !right) setLeft(false);
                            setRight(!right);
                        }}><ListTree size={17}/></button>
            </div>
        </header>
        {(error || issue || notice) && <div className="book-alert" role={error || issue ? 'alert' : 'status'}>
            <span>{issue || error || notice}</span>
            {error && <>
                <button type="button" onClick={() => void save()} disabled={saving || copying}>重试保存</button>
                <button type="button" disabled={saving || copying} onClick={() => void saveCopy()}>{copying ? '正在保存…' : '另存副本'}</button>
                <button type="button" disabled={saving || copying} onClick={() => void reload()}>重新载入</button>
            </>}
            {!error && <button type="button" className="book-icon" aria-label="关闭书稿提示" onClick={() => {
                setIssue('');setNotice('');
            }}><X size={16}/></button>}
        </div>}
        <div className="book-layout">
            {left && <ChapterTree session={session} project={project} path={path} searchRef={search}
                                  onSelect={select} onShelf={onShelf} onError={setIssue}/>}
            {!path ? <div className="book-empty"><BookOpen size={34}/><h2>还没有章节</h2>
                <button type="button" onClick={() => setNewPage(true)}><FilePlus2 size={16}/>新建章节</button>
            </div> : <div className="book-stage">
                {mode !== 'preview' && <div ref={scroll} className="book-scroll" onScroll={trackHeading} onClickCapture={editLink}>
                    <div className="book-sheet">
                        <div className="book-breadcrumb">
                            <span title={path}>{current?.group && current.group + '　/　'}{path}</span>
                            <small>{summary ? '手动保存目录' : text.replace(/\s/g, '').length.toLocaleString() + ' 字'}</small>
                        </div>
                        {fallback &&
                            <p className="book-source-info">本章包含扩展语法，已切换到源码以保留格式。</p>}
                        <BookEditor key={generation + ':' + mode} ref={session.mountEditor} mode={mode === 'rich' ? 'rich' : 'source'}
                                    toolbar={toolbar} initialMarkdown={text} onChange={session.edit} onError={setIssue}
                                    readOnly={busy} onImage={session.addImage} resolveImage={session.resolveImage}/>
                    </div>
                </div>}
                {(mode === 'preview' || mode === 'split') &&
                    <div className="book-scroll book-reading" key={path} ref={mode === 'preview' ? scroll : undefined}
                         onScroll={mode === 'preview' ? trackHeading : undefined}>
                        <div className="book-sheet">
                            {mode === 'preview' && <div className="book-breadcrumb">
                                <span title={path}>{current?.group && current.group + '　/　'}{path}</span>
                                <small>{text.replace(/\s/g, '').length.toLocaleString() + ' 字'}</small>
                            </div>}
                            <BookPreview session={session} project={project} path={path} text={delayedText}
                                         anchor={anchor} onNavigate={select}/>
                        </div>
                    </div>}
            </div>}
            {showRight && <aside className="book-outline" aria-label="本章大纲">
                <h2><ListTree size={16}/>本章大纲</h2>
                {headings.map((item, i) => <button type="button" key={i} title={item.text} aria-current={i === highlight ? 'location' : undefined}
                        style={{paddingLeft:10 + Math.min(4, item.depth - 1) * 12}} onClick={() => jump(i)}>{item.text}</button>)}
                {!headings.length && <p>在正文中添加标题后，这里会显示大纲。</p>}
            </aside>}
        </div>
        <footer className="book-status">
            <span>{formatNames[project.format]}</span><span title={project.root}>{project.root}</span>
            {index < 0 ? (
                <span>{summary ? '目录源码' : '未收录'}</span>
            ) : chapters.length > 1 ? <>
                <button type="button" title="上一章" aria-label="上一章" disabled={index <= 0 || busy}
                        onClick={() => select(chapters[index - 1].path)}><ChevronLeft size={15}/></button>
                <span>{`${index + 1} / ${chapters.length} 章`}</span>
                <button type="button" title="下一章" aria-label="下一章" disabled={index >= chapters.length - 1 || busy}
                        onClick={() => select(chapters[index + 1].path)}><ChevronRight size={15}/></button>
            </> : <span>共 1 章</span>}
        </footer>
        {active && link && <BookLink link={link} session={session} onClose={() => setLink(undefined)}
            onError={setIssue} onNavigate={async (target, heading) => {
                if (target !== path) await session.select(target);
                if (heading !== undefined) {
                    choose({mode: 'preview'});
                    setAnchor(heading);
                }
            }}/>}
        {exporting && <BookExportDialog session={session} onClose={() => setExporting(false)}/>}
        {newPage && <ChapterDialog session={session} project={project} request={{action:'create'}} onClose={() => setNewPage(false)}/>}
        {reloading && <BookDialog title="重新载入书稿？" onClose={() => {setReloading(false);setRescuePath('');}} busy={busy}>
            <form onSubmit={event => {event.preventDefault(); void reload(true);}}>
                {rescuePath && <p role="status">已将当前内容另存为 {rescuePath}</p>}
                <p>磁盘文件将替换当前编辑内容，尚未保存的修改会丢失。</p>
                <footer>
                    <button type="button" disabled={busy} onClick={() => {setReloading(false);setRescuePath('');}}>取消</button>
                    <button className="primary-action" disabled={busy} type="submit">放弃修改并载入</button>
                </footer>
            </form>
        </BookDialog>}
    </div>;
}

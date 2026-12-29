import {useEffect, useRef, useState} from 'react';
import {CheckCircle2, FileText, FolderOpen, Globe2, LoaderCircle} from 'lucide-react';
import {createTauriBridge} from '../platform/tauriBridge';
import {BookDialog} from './BookDialog';
import {bookFiles} from './bookFiles';
import {safeFileStem} from './bookPaths';
import {messageOf, type BookSession} from './bookSession';
import {orderedPages, rowsOf, type BookProject} from './bookStructure';
import './bookExport.css';

type Scope = 'all' | 'chapter' | 'branch';
type Stage = 'checking' | 'choosing' | 'rendering' | 'writing';
const labels = {checking: '检查链接和图片…', choosing: '选择保存位置…', rendering: '生成文件…', writing: '写入文件…'};

export function exportContents(project: BookProject, path: string, scope: Scope) {
    const page = rowsOf([...project.nodes, ...project.unlisted]).find(item => item.node.path === path)?.node;
    const nodes = scope === 'all' ? project.nodes : page ? [scope === 'chapter' ? {...page, children: []} : page] : [];
    const pages = orderedPages(project, nodes);
    const warnings: string[] = [];
    if (scope === 'all' && project.structuralError) warnings.push(project.structuralError);
    for (const {node} of rowsOf(nodes)) {
        if (node.path && !project.files.has(node.path)) warnings.push('找不到章节文件：' + node.path);
        else if (node.kind === 'draft') warnings.push('草稿尚无正文，将略过：' + node.label);
        else if (node.kind === 'invalid') warnings.push('无效的目录项：' + node.label);
        else if (node.kind === 'link') warnings.push('目录外链不会作为章节导出：' + node.label);
    }
    return {title: scope === 'all' ? project.title : page?.label ?? project.title, pages, warnings};
}

export function BookExportDialog({session, onClose}: {session: BookSession; onClose(): void}) {
    const {project, path} = session.getSnapshot();
    const [format, setFormat] = useState<'pdf' | 'html'>('pdf');
    const [scope, setScope] = useState<Scope>('all');
    const [status, setStatus] = useState<Stage>();
    const [error, setError] = useState('');
    const [confirmedIssues, setConfirmedIssues] = useState<string[]>();
    const [result, setResult] = useState('');
    const abort = useRef<AbortController>();
    useEffect(() => () => abort.current?.abort(), []);
    const {pages, warnings} = exportContents(project, path, scope);
    const issues = confirmedIssues ?? warnings;
    const single = project.entry !== null;
    const listed = scope === 'all' && !single && project.unlisted.length > 0;
    const canCancel = !status || status === 'checking' || status === 'rendering';

    function close() {
        if (!canCancel) return;
        abort.current?.abort();
        onClose();
    }

    async function generate() {
        if (status || !pages.length) return;
        const controller = new AbortController();
        const {signal} = controller;
        abort.current = controller;
        setStatus('checking');
        setError('');
        try {
            const fresh = await session.exportSnapshot();
            const source = exportContents(fresh, path, scope);
            const {renderBook, exportBookHtml} = await import('./render/bookRender');
            const book = await renderBook(source.title, source.pages, session.readAsset, signal);
            signal.throwIfAborted();
            const problems = [...source.warnings, ...book.warnings];
            if (problems.some(message => !confirmedIssues?.includes(message))) {
                setConfirmedIssues(problems);
                return;
            }
            setStatus('choosing');
            const destination = await bookFiles.chooseExport(safeFileStem(book.title), format);
            if (!destination || signal.aborted) return;
            setStatus('rendering');
            const bytes = format === 'pdf'
                ? await (await import('./pdf/bookPdf')).createBookPdf(book, signal)
                : new TextEncoder().encode(exportBookHtml(book));
            signal.throwIfAborted();
            setStatus('writing');
            await bookFiles.writeExport(destination, bytes);
            setResult(destination);
        } catch (e) {
            if (!signal.aborted) setError(messageOf(e));
        } finally {
            if (!signal.aborted) setStatus(undefined);
        }
    }
    return <BookDialog title={result ? '导出完成' : '导出书稿'} onClose={close} busy={!canCancel} className="book-export">
        {result ? <>
            <p className="book-export-done"><CheckCircle2 size={18}/>{result}</p>
            {error && <p role="alert">{error}</p>}
            <footer>
                <button type="button" onClick={() => void createTauriBridge().revealFile?.(result).catch(e => setError(messageOf(e)))}>
                    <FolderOpen size={15}/>显示文件
                </button>
                <button type="button" className="primary-action" onClick={close}>完成</button>
            </footer>
        </> : <form onSubmit={e => {e.preventDefault();void generate();}}>
            <div className="book-choice" role="group" aria-label="导出格式">
                <button type="button" disabled={!!status} aria-pressed={format === 'pdf'}
                        onClick={() => setFormat('pdf')}>
                    <FileText size={21}/><strong>PDF</strong><small>A4 · 目录与书签</small>
                </button>
                <button type="button" disabled={!!status} aria-pressed={format === 'html'}
                        onClick={() => setFormat('html')}>
                    <Globe2 size={21}/><strong>HTML</strong><small>离线单文件 · 全文搜索</small>
                </button>
            </div>
            {!single && <label>导出范围
                <select disabled={!!status} value={scope} onChange={event => {
                    setScope(event.target.value as Scope);
                    setConfirmedIssues(undefined);
                    setError('');
                }}>
                    <option value="all">整本书</option>
                    {path && path !== project.summary && <>
                        <option value="chapter">当前章节</option>
                        <option value="branch">当前章节及其子章节</option>
                    </>}
                </select>
            </label>}
            <div className="book-export-meta">
                <strong>{project.title}</strong>
                <span>{pages.length} 章{listed ? ` · ${project.unlisted.length} 个未收录文件不导出` : ''}</span>
            </div>
            {!pages.length && <p role="alert">没有可导出的正文，请先将章节收录进目录。</p>}
            {!!issues.length && <div className="book-export-warnings">
                <strong>{issues.length} 项提示</strong>
                <ul>{issues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>
            </div>}
            {error && <p role="alert">{error}</p>}
            <footer>
                <button type="button" onClick={close} disabled={!canCancel}>取消</button>
                <button className="primary-action" type="submit" disabled={!pages.length || !!status}>
                    {status && <LoaderCircle size={14}/>}
                    {status ? labels[status] : confirmedIssues ? '仍然导出' : '导出 ' + format.toUpperCase()}
                </button>
            </footer>
        </form>}
    </BookDialog>;
}

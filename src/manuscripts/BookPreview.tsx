import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {messageOf, type BookSession} from './bookSession';
import {orderedPages, type BookProject} from './bookStructure';
import type {RenderedBook} from './renderTypes';
import './render/bookContent.css';

export function BookPreview({project, session, path, text, anchor, onNavigate}: {
    project: BookProject; session: BookSession; path: string; text: string;
    anchor?: string; onNavigate(path: string, anchor: string): void;
}) {
    const [book, setBook] = useState<RenderedBook>();
    const [issue, setIssue] = useState('');
    const [external, setExternal] = useState('');
    const [copied, setCopied] = useState(false);
    const article = useRef<HTMLElement>(null);
    const renderedPath = useRef('');
    useEffect(() => {
        const controller = new AbortController();
        const {signal} = controller;
        setIssue('');
        const render = async () => {
            const pages = orderedPages(project);
            const page = pages.find(item => item.path === path);
            if (page) page.markdown = text;
            else pages.push({title: path, depth: 0, path, markdown: text});
            const {renderBook} = await import('./render/bookRender');
            const rendered = await renderBook(project.title, pages, session.readAsset, signal, path);
            if (!signal.aborted) {
                renderedPath.current = path;
                setBook(rendered);
            }
        };
        const delay = renderedPath.current === path ? 130 : 0;
        const timer = setTimeout(() => void render().catch(e => {
            if (!signal.aborted) setIssue(messageOf(e));
        }), delay);
        return () => {clearTimeout(timer);controller.abort();};
    }, [session, path, project, text]);

    const page = book?.pages.find(item => item.path === path);
    useLayoutEffect(() => {
        if (anchor && page) {
            const element = anchor === page.id ? article.current : article.current?.querySelector('#' + CSS.escape(anchor));
            element?.scrollIntoView({block:'start'});
        }
    }, [page, anchor]);
    if (issue) return <p role="alert">{issue}</p>;
    if (!book || !page) return <p role="status">正在排版…</p>;
    return <>
        {book.warnings.length > 0 && <details className="book-preview-issues">
            <summary>{book.warnings.length} 项预览提示</summary>
            {book.warnings.map((warning, i) => <p key={`${warning}:${i}`}>{warning}</p>)}
        </details>}
        {external && <div className="book-preview-issues book-preview-external" role="status">
            <span>外部链接 · {external}</span>
            <button type="button" onClick={() => void navigator.clipboard.writeText(external).then(() => setCopied(true), () => setCopied(false))}>
                {copied ? '已复制' : '复制链接'}
            </button>
            <button type="button" onClick={() => setExternal('')}>关闭</button>
        </div>}
        <article ref={article} className="sr-book-content" aria-label="正文预览"
                 onClick={event => {
                     const href = (event.target as Element).closest('a')?.getAttribute('href');
                     if (!href) return;
                     if (!href.startsWith('#')) {
                         // Never navigate the Tauri webview away from the open book.
                         event.preventDefault();
                         setExternal(href);
                         setCopied(false);
                         article.current?.parentElement?.scrollIntoView({block:'start'});
                         return;
                     }
                     event.preventDefault();
                     const id = href.slice(1);
                     const local = article.current?.querySelector('#' + CSS.escape(id));
                     if (local) {local.scrollIntoView({block:'start'});return;}
                     const target = book.pages.find(item => item.id === id || item.headings.some(h => h.id === id));
                     if (target) onNavigate(target.path, id);
                 }} dangerouslySetInnerHTML={{__html:page.html}}/>
    </>;
}

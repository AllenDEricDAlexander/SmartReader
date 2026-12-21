import {BookOpenText, BookPlus, FileText, FolderClosed, FolderOpen, MoreHorizontal, Search, X} from 'lucide-react';
import {useEffect, useState} from 'react';
import {BookDialog} from './BookDialog';
import {bookFiles, type BookSnapshot} from './bookFiles';
import {validateName} from './bookPaths';
import {bookLocation, BookSession, messageOf} from './bookSession';
import {formatNames} from './bookStructure';
import {forgetBook, recentBooks} from './recentBooks';
import './bookShelf.css';

type ShelfProps = {onOpen(book: BookSession): void};

function NewBook({busy, onClose, onCreate, error}: {
    busy: boolean; error: string; onClose(): void;
    onCreate(parent: string, title: string, format: 'gitbook' | 'mdbook'): void;
}) {
    const [title, setTitle] = useState('');
    const [folder, setFolder] = useState('');
    const [format, setFormat] = useState<'gitbook' | 'mdbook'>('gitbook');
    const [issue, setIssue] = useState('');
    async function choose() {
        try {
            const value = await bookFiles.chooseFolder();
            if (value) {setFolder(value); setIssue('');}
            return value;
        } catch (e) {
            setIssue(messageOf(e));
        }
    }
    return <BookDialog title="新建书稿" onClose={onClose} busy={busy}>
        <form onSubmit={async event => {
            event.preventDefault();
            if (busy) return;
            try {
                const name = validateName(title);
                const destination = folder || await choose();
                if (destination) {setIssue(''); onCreate(destination, name, format);}
            } catch (e) {setIssue(messageOf(e));}
        }}>
            <label>书名<input data-initial-focus placeholder="输入书名" value={title} required
                           onChange={e => {setTitle(e.target.value); setIssue('');}} disabled={busy}/></label>
            <div className="book-choice" role="group" aria-label="书稿格式">
                {(['gitbook', 'mdbook'] as const).map(choice =>
                    <button type="button" key={choice} disabled={busy} aria-pressed={choice === format}
                            onClick={() => setFormat(choice)}>
                        <strong>{formatNames[choice]}</strong>
                        <small>{choice === 'gitbook' ? 'SUMMARY.md' : 'book.toml + src/'}</small>
                    </button>)}
            </div>
            <button type="button" className="book-folder-button" disabled={busy} onClick={() => void choose()}>
                <FolderOpen size={16}/><span>{folder || '选择保存位置'}</span>
            </button>
            <small>将以书名创建一个新文件夹，正文和图片保存在其中。</small>
            {(issue || error) && <p role="alert">{issue || error}</p>}
            <footer>
                <button type="button" disabled={busy} onClick={onClose}>取消</button>
                <button className="primary-action" type="submit" disabled={busy || !title.trim()}>
                    {busy ? '正在创建…' : '创建书稿'}
                </button>
            </footer>
        </form>
    </BookDialog>;
}

function Cover({title}: {title: string}) {
    const color = [...title].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 6;
    return <span className={'book-cover book-cover-' + color} aria-hidden="true">
        <span>{[...title].slice(0, 4).join('')}</span>
        <svg viewBox="0 0 48 28" fill="none" stroke="currentColor" strokeWidth=".6">
            {[0, 3, 6, 9, 12].map(y => <path key={y} transform={`translate(0 ${y})`} d="M0 10 Q10 -3 23 9 T49 4"/>)}
        </svg>
    </span>;
}

export default function BookShelf({onOpen}: ShelfProps) {
    const [items, setItems] = useState(recentBooks);
    const [menu, setMenu] = useState('');
    const [term, setTerm] = useState('');
    const [busy, setBusy] = useState(false);
    const [creating, setCreating] = useState(false);
    const [error, setError] = useState('');
    const matching = items.filter(item => [item.title, item.location, formatNames[item.format]].some(value =>
        value.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase())));

    useEffect(() => {
        if (!menu) return;
        const close = (event: PointerEvent) => {
            if (!(event.target as Element).closest('.book-row-tools')) setMenu('');
        };
        const escape = (event: KeyboardEvent) => {if (event.key === 'Escape') setMenu('');};
        document.addEventListener('pointerdown', close);
        document.addEventListener('keydown', escape);
        return () => {
            document.removeEventListener('pointerdown', close);
            document.removeEventListener('keydown', escape);
        };
    }, [menu]);

    async function load(action: () => Promise<BookSnapshot | null>) {
        if (busy) return;
        setBusy(true);
        setMenu('');
        setError('');
        try {
            const snapshot = await action();
            if (snapshot) onOpen(new BookSession(snapshot, items.find(book => book.location === bookLocation(snapshot))?.chapter));
        } catch (e) {
            setError(messageOf(e));
        } finally {
            setBusy(false);
        }
    }
    const pick = (choose: () => Promise<string | null>) => void load(async () => {
        const location = await choose();
        return location ? bookFiles.open(location) : null;
    });
    return <section className="book-shelf" aria-label="我的书稿" aria-busy={busy}>
        <header className="book-shelf-heading">
            <h1>我的书稿</h1>
            <div className="book-actions">
                <button onClick={() => pick(bookFiles.chooseFile)} disabled={busy} title="打开 Markdown 文件、SUMMARY.md 或项目配置">
                    <FileText size={16}/>打开 MD
                </button>
                <button onClick={() => pick(bookFiles.chooseFolder)} disabled={busy}>
                    <FolderOpen size={16}/>打开文件夹
                </button>
                <button className="primary-action" onClick={() => {setError(''); setCreating(true);}} disabled={busy}>
                    <BookPlus size={16}/>新建书稿
                </button>
            </div>
        </header>
        {error && !creating && <div className="book-shelf-error" role="alert">{error}
            <button className="book-icon" aria-label="关闭书稿提示" onClick={() => setError('')}><X size={15}/></button>
        </div>}
        {items.length > 0 && <div className="book-shelf-filter">
            <label className="book-search"><Search size={17}/>
                <input aria-label="搜索书稿" type="search" placeholder="搜索书名、格式或路径" value={term}
                       onChange={event => setTerm(event.target.value)}/>
            </label>
            <span>{busy ? '正在打开…' : `最近打开 · ${matching.length} 本`}</span>
        </div>}
        {!items.length ? <div className="book-empty">
            <div aria-hidden="true" className="book-empty-art"><Cover title="卷一"/><Cover title="卷二"/><Cover title="卷三"/></div>
            <h2>{busy ? '正在打开书稿…' : '还没有书稿'}</h2>
            <p>新建一本书，或打开已有的 GitBook、mdBook 文件夹。</p>
            <button onClick={() => pick(bookFiles.chooseFolder)} disabled={busy}>
                <BookOpenText size={16}/>打开已有书稿</button>
        </div> : <div className="book-recent" role="list">
            {!matching.length && <p className="book-no-result">没有找到匹配的书稿</p>}
            {matching.map(book => <div className="book-row" key={book.location} role="listitem">
                <button className="book-list-open" title={book.location} disabled={busy}
                        onClick={() => void load(() => bookFiles.open(book.location))}>
                    <Cover title={book.title}/>
                    <span className="book-list-title">
                        <strong>{book.title}</strong>
                        <small><FolderClosed size={13}/><span>{book.location}</span></small>
                    </span>
                    <span className="book-list-format">{formatNames[book.format]}</span>
                    <time dateTime={new Date(book.openedAt).toISOString()}>{new Date(book.openedAt).toLocaleString('zh-CN',
                        {year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false})}</time>
                </button>
                <div className="book-row-tools">
                    <button className="book-icon" title="更多" aria-expanded={menu === book.location}
                            aria-label={'管理书稿 ' + book.title} onClick={() => setMenu(menu === book.location ? '' : book.location)}>
                        <MoreHorizontal size={17}/>
                    </button>
                    {menu === book.location && <div className="book-row-menu">
                        <button onClick={() => {
                            forgetBook(book.location);
                            setMenu('');
                            setItems(recentBooks());
                        }}>从最近打开中移除</button>
                        <small>保留本地文件</small>
                    </div>}
                </div>
            </div>)}
        </div>}
        {creating && <NewBook busy={busy} error={error} onClose={() => {setCreating(false); setError('');}}
                              onCreate={(parent, title, format) => void load(() => bookFiles.create(parent, title, format))}/>}
    </section>;
}

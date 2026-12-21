import {DragDropProvider, type DragEndEvent, useDraggable, useDroppable} from '@dnd-kit/react';
import {
    BookOpen, ChevronDown, ChevronRight, ExternalLink, File, FileCode, FilePlus, FileQuestion,
    FileText, Folder, FolderPlus, GripVertical, ListPlus, MoreHorizontal, Move, Pencil, Plus, Search, Unlink,
} from 'lucide-react';
import {type RefObject, useEffect, useMemo, useState} from 'react';
import {type BookProject, type BookRow, type Chapter, rowsOf} from './bookStructure';
import {type BookSession, messageOf} from './bookSession';
import type {Placement} from './chapterActions';
import {ChapterDialog, type ChapterPrompt} from './ChapterDialog';
import './chapterTree.css';

type Props = {
    session: BookSession;
    project: BookProject;
    path: string;
    searchRef: RefObject<HTMLInputElement>;
    onSelect(path: string): void;
    onShelf(): void;
    onError(message: string): void;
};
type Anchor = {top: number; left: number; node?: Chapter};
type Drop = {targetId: string; placement: Placement};

function locationOf({source, target, position}: DragEndEvent['operation']): Drop | undefined {
    if (!source || !target?.element || source.id === target.id) return;
    const bounds = target.element.getBoundingClientRect();
    const y = (position.current.y - bounds.top) / bounds.height;
    const inside = y > .25 && y < .75 && target.element.getAttribute('data-parent') === 'true';
    return {targetId: String(target.id), placement: inside ? 'inside' : y < .5 ? 'before' : 'after'};
}

function ChapterRow({row, active, missing, folded, toggle, select, menu, canMove, placement}: {
    row: BookRow; active: boolean; missing: boolean; folded: boolean; canMove: boolean; placement?: Placement;
    toggle(): void; select(): void; menu(element: HTMLElement): void;
}) {
    const {node, depth} = row;
    const {ref, handleRef, isDragging} = useDraggable({id: node.id, disabled: !canMove});
    const {ref: dropRef} = useDroppable({id: node.id, disabled: !canMove});
    const expandable = node.children.length > 0;
    const Icon = missing || node.kind === 'invalid' ? FileQuestion : node.kind === 'group' ? Folder
        : node.kind === 'link' ? ExternalLink : node.kind === 'draft' ? File : FileText;
    return <div ref={el => {ref(el); dropRef(el);}} className={'chapter-row chapter-' + node.kind}
                data-current={active || undefined} data-dragging={isDragging || undefined} data-drop={placement}
                data-parent={!node.unnumbered && ['page','draft','group'].includes(node.kind)}
                style={{paddingLeft: Math.min(5, depth) * 14 + 2}}
                onContextMenu={event => {
                    if (canMove) {event.preventDefault(); menu(event.currentTarget);}
                }}>
        {canMove && <button className="chapter-handle" ref={handleRef} type="button" aria-label={'拖动 ' + node.label}
                            title="拖动调整顺序或层级"><GripVertical size={13}/></button>}
        {expandable ? <button className="chapter-toggle" type="button" aria-expanded={!folded}
                             aria-label={(folded ? '展开 ' : '折叠 ') + node.label} onClick={toggle}>
            {folded ? <ChevronRight size={13}/> : <ChevronDown size={13}/>}
        </button> : <span className="chapter-gap"/>}
        <button className="chapter-name" type="button" aria-current={active ? 'page' : undefined}
                title={node.path || node.url || node.label} onClick={select}>
            <Icon size={15}/><span>{node.label}</span>
            {missing && <small>缺失</small>}{node.kind === 'draft' && <small>草稿</small>}
        </button>
        {canMove && <button type="button" className="chapter-more" title="章节操作" aria-label={'管理章节 ' + node.label}
                             onClick={event => menu(event.currentTarget)}><MoreHorizontal size={15}/></button>}
    </div>;
}

export function ChapterTree({project, path, session, searchRef, onSelect, onShelf, onError}: Props) {
    const [folded, setFolded] = useState(new Set<string>());
    const [query, setQuery] = useState('');
    const [menu, setMenu] = useState<Anchor>();
    const [dialog, setDialog] = useState<ChapterPrompt>();
    const [drop, setDrop] = useState<Drop>();
    const rows = useMemo(() => rowsOf(project.nodes), [project.nodes]);
    const editable = Boolean(project.summary && !project.structuralError);
    const filter = query.trim().toLowerCase();
    const result = useMemo(() => {
        if (filter) {
            const all = [...rows, ...rowsOf(project.unlisted)];
            return all.filter(({node}) => node.path && project.files.has(node.path) &&
                [node.path, node.label, project.files.get(node.path)!.text].some(value => value.toLowerCase().includes(filter)));
        }
        const visible: BookRow[] = [];
        let hiddenAt = Infinity;
        for (const row of rows) {
            if (row.depth > hiddenAt) continue;
            visible.push(row);
            hiddenAt = folded.has(row.node.id) ? row.depth : Infinity;
        }
        return visible;
    }, [project, rows, folded, filter]);

    useEffect(() => {
        if (!menu) return;
        const dismiss = () => setMenu(undefined);
        const pointer = (e: PointerEvent) => {if (!(e.target as Element).closest('.chapter-menu')) dismiss();};
        const key = (e: KeyboardEvent) => {if (e.key === 'Escape') dismiss();};
        document.addEventListener('pointerdown', pointer);
        document.addEventListener('keydown', key);
        window.addEventListener('resize', dismiss);
        return () => {
            document.removeEventListener('pointerdown', pointer);
            document.removeEventListener('keydown', key);
            window.removeEventListener('resize', dismiss);
        };
    }, [menu]);
    useEffect(() => {
        const ancestors = new Set<string>();
        let row = rows.find(r => r.node.path === path);
        while (row?.parent) {
            const parent = row.parent;
            ancestors.add(parent.id);
            row = rows.find(r => r.node === parent);
        }
        if (ancestors.size) setFolded(prev => new Set([...prev].filter(id => !ancestors.has(id))));
    }, [path, rows]);

    function showMenu(element: HTMLElement, node?: Chapter) {
        const rect = element.getBoundingClientRect();
        setMenu({left: Math.max(6, rect.right - 134), top: Math.max(6, Math.min(rect.bottom, window.innerHeight - 242)), node});
    }
    function prompt(request: ChapterPrompt) {
        setMenu(undefined);
        setDialog(request);
    }
    function toggle(id: string) {
        setFolded(current => {
            const next = new Set(current);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    }
    function select(node: Chapter) {
        if (node.kind === 'group') toggle(node.id);
        else if (node.kind === 'link') onError('外部链接：' + node.url);
        else if (node.kind === 'invalid') onError('目录中的路径无效或重复，请检查目录源码。');
        else if (node.kind === 'draft') prompt({action: 'create', draft: node});
        else if (node.path && !project.files.has(node.path)) prompt({action: 'restore', node});
        else if (node.path) onSelect(node.path);
    }
    const change = (action: Parameters<BookSession['changeTree']>[0]) => {
        setMenu(undefined);
        void session.changeTree(action).catch(e => onError(messageOf(e)));
    };
    const target = menu?.node;
    const summary = project.summary;
    const showSource = () => {
        setMenu(undefined);
        if (summary) onSelect(summary);
    };
    return <aside className="chapter-pane" aria-label="全书目录">
        <div className="chapter-header">
            <button className="chapter-shelf" type="button" aria-label="返回我的书稿" onClick={onShelf}
                    title={project.title + ' · 返回我的书稿'}><BookOpen size={17}/><span>{project.title}</span></button>
            {editable && <button type="button" className="book-icon" title="新建章节" aria-label="新建章节"
                                 onClick={() => prompt({action:'create'})}><Plus size={17}/></button>}
            {summary && <button type="button" className="book-icon" aria-label="目录操作" title="目录操作"
                                onClick={e => showMenu(e.currentTarget)}><MoreHorizontal size={17}/></button>}
        </div>
        <label className="book-search"><Search size={15}/>
            <input ref={searchRef} type="search" aria-label="搜索全书" placeholder="搜索全书" value={query}
                   onKeyDown={e => {if (e.key === 'Escape') setQuery('');}}
                   onChange={e => setQuery(e.target.value)}/>
        </label>
        {project.structuralError && <button className="chapter-notice" onClick={showSource}>{project.structuralError}</button>}
        {summary && !project.files.has(summary) && <button className="chapter-notice" onClick={() => change({kind:'initialize'})}>
            根据文件生成目录
        </button>}
        <div className="chapter-scroll" onScroll={() => setMenu(undefined)}>
            {filter ? <div className="chapter-results">
                <small>{result.length} 个匹配章节</small>
                {result.map(({node}) => {
                    const text = project.files.get(node.path!)!.text;
                    const index = text.toLowerCase().indexOf(filter);
                    return <button key={node.id} type="button" onClick={() => select(node)} aria-current={node.path === path ? 'page' : undefined}>
                        <strong>{node.label}</strong>
                        <span>{index < 0 ? node.path : text.slice(Math.max(0, index - 12), index + 45)}</span>
                    </button>;
                })}
            </div> : <>
                <DragDropProvider
                    onDragMove={event => setDrop(locationOf(event.operation))}
                    onDragOver={event => setDrop(locationOf(event.operation))}
                    onDragEnd={event => {
                        setDrop(undefined);
                        const location = locationOf(event.operation);
                        if (event.canceled || !location || !event.operation.source) return;
                        change({kind: 'move', id: String(event.operation.source.id), ...location});
                    }}>
                    {result.map(row => row.node.kind === 'separator' ? <hr key={row.node.id}/> :
                        <ChapterRow key={row.node.id} row={row} active={row.node.path === path}
                                    missing={Boolean(row.node.path && !project.files.has(row.node.path))}
                                    folded={folded.has(row.node.id)} toggle={() => toggle(row.node.id)}
                                    select={() => select(row.node)} canMove={editable}
                                    placement={drop?.targetId === row.node.id ? drop.placement : undefined}
                                    menu={element => showMenu(element, row.node)}/>)}
                </DragDropProvider>
                {project.unlisted.length > 0 && <details className="chapter-unlisted" open={project.unlisted.some(item => item.path === path) || undefined}>
                    <summary>未收录 · {project.unlisted.length}</summary>
                    {project.unlisted.map(item => <div key={item.id} className="chapter-row" data-current={item.path === path || undefined}>
                        <button type="button" className="chapter-name" title={item.path} onClick={() => select(item)}>
                            <FileText size={14}/><span>{item.label}</span>
                        </button>
                        {editable && <button type="button" className="book-icon" aria-label={'收录 ' + item.label}
                                             title="收录到目录" onClick={() => change({kind:'include', id:item.id})}><ListPlus size={15}/></button>}
                    </div>)}
                </details>}
            </>}
        </div>
        {menu && <div className="chapter-menu" style={{left:menu.left, top:menu.top}} aria-label="目录操作面板">
            {target ? <>
                {!target.unnumbered && ['group','page','draft'].includes(target.kind) &&
                    <button onClick={() => prompt({action:'create',parent:target})}><FilePlus/>新建子章节</button>}
                <button onClick={() => prompt({action:'rename',node:target})}><Pencil/>修改目录名称</button>
                <button onClick={() => prompt({action:'move',node:target})}><Move/>移动章节</button>
                <button onClick={() => prompt({action:'remove',node:target})}><Unlink/>移出目录</button>
            </> : <>
                {editable && <button onClick={() => prompt({action:'group'})}><FolderPlus/>新建分组</button>}
                {summary && project.files.has(summary) && <button onClick={showSource}><FileCode/>编辑目录源码</button>}
                <button onClick={() => {setFolded(new Set(rows.map(row => row.node.id)));setMenu(undefined);}}>
                    <ChevronRight/>全部折叠</button>
                <button onClick={() => {setFolded(new Set());setMenu(undefined);}}><ChevronDown/>全部展开</button>
            </>}
        </div>}
        {dialog && <ChapterDialog request={dialog} session={session} project={project} onClose={() => setDialog(undefined)}/>}
    </aside>;
}

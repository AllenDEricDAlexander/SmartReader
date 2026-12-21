import {useState} from 'react';
import {BookDialog} from './BookDialog';
import {messageOf, type BookSession} from './bookSession';
import {type ChapterAction, suggestedFileName} from './chapterActions';
import {type BookProject, type Chapter, rowsOf} from './bookStructure';

export type ChapterPrompt =
    | {action: 'create'; parent?: Chapter; draft?: Chapter}
    | {action: 'group'}
    | {action: 'move' | 'rename' | 'remove' | 'restore'; node: Chapter};

const titles = {create: '新建章节', group: '新建分组', rename: '修改目录名称', remove: '移出目录',
    move: '移动章节', restore: '创建缺失文件'};

export function ChapterDialog({request, project, session, onClose}: {
    request: ChapterPrompt; project: BookProject; session: BookSession; onClose(): void;
}) {
    const node = 'node' in request ? request.node : undefined;
    const [name, setName] = useState(node?.label ?? (request.action === 'create' ? request.draft?.label : '') ?? '');
    const [file, setFile] = useState<string>();
    const [targetId, setTargetId] = useState('');
    const [placement, setPlacement] = useState<'before' | 'after' | 'inside'>('after');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const title = titles[request.action];
    const suggestion = name.trim() ? suggestedFileName(project, name) : '';
    function change(): ChapterAction {
        switch (request.action) {
            case 'create': return {kind: 'create', label: name, fileName: file ?? suggestion,
                parentId: request.parent?.id, draftId: request.draft?.id};
            case 'group': return {kind: 'group', label: name};
            case 'rename': return {kind: 'rename', label: name, id: request.node.id};
            case 'move': return {kind: 'move', id: request.node.id, targetId, placement};
            default: return {kind: request.action, id: request.node.id};
        }
    }
    return <BookDialog title={title} onClose={onClose} busy={busy}>
        <form onSubmit={async event => {
            event.preventDefault();
            if (busy) return;
            setBusy(true);
            try {
                await session.changeTree(change());
                onClose();
            } catch (e) {setError(messageOf(e)); setBusy(false);}
        }}>
            {request.action === 'create' && request.parent && <p>上级章节 · {request.parent.label}</p>}
            {['rename', 'group', 'create'].includes(request.action) &&
                <label>{request.action === 'group' ? '分组名称' : '章节名称'}
                    <input required data-initial-focus value={name} onChange={e => setName(e.target.value)}/>
                </label>}
            {request.action === 'create' && <label>文件路径
                <input required placeholder="如 guide/start.md" value={file ?? suggestion} onChange={e => setFile(e.target.value)}/>
                <small>相对于{project.source ? ` ${project.source}/ ` : '书稿根目录'}，支持子文件夹。</small>
            </label>}
            {request.action === 'rename' && request.node.path && <p>仅修改目录中的标题，文件仍为 {request.node.path}。</p>}
            {request.action === 'remove' && <p>将“{request.node.label}”移出目录？本地文件会保留，子章节将上移一级。</p>}
            {request.action === 'restore' && <p>根据目录中的标题创建空白章节 {request.node.path}？</p>}
            {request.action === 'move' && <>
                <p>将“{request.node.label}”和它的子章节移动到</p>
                <label>目标章节<select value={targetId} required onChange={e => setTargetId(e.target.value)}>
                    <option value="">选择目标位置</option>
                    {rowsOf(project.nodes).filter(item => item.node !== node && item.node.kind !== 'separator')
                        .map(({node: entry, depth}) => <option key={entry.id} value={entry.id}>
                            {'　'.repeat(depth)}{entry.label}
                        </option>)}
                </select></label>
                <div className="book-choice" role="group" aria-label="移动位置">
                    {(['before','after','inside'] as const).map((place, i) =>
                        <button key={place} type="button" aria-pressed={placement === place}
                                onClick={() => setPlacement(place)}>{['之前', '之后', '作为子章节'][i]}</button>)}
                </div>
            </>}
            {error && <p role="alert">{error}</p>}
            <footer><button type="button" disabled={busy} onClick={onClose}>取消</button>
                <button className="primary-action" type="submit" disabled={busy}>
                    {request.action === 'remove' ? '移出目录' : request.action === 'rename' ? '保存'
                        : request.action === 'move' ? '移动' : '创建'}
                </button>
            </footer>
        </form>
    </BookDialog>;
}

import {
    ArrowDown, ArrowUp, CornerDownRight, IndentDecrease, IndentIncrease, ListTree,
    Plus, RotateCcw, SlidersHorizontal, Trash2,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import type {ReaderOutline} from './hooks/useReaderOutline';
import {
    changeOutline, type OutlineAction, type OutlineDraft, outlinePosition, shiftOutlinePages, validateOutline, validTarget,
} from './outlineEditing';
import {ReaderDrawer} from './ReaderDrawer';

type Props = {
    outline: ReaderOutline;
    draft: OutlineDraft;
    pageCount: number;
    currentPage: number;
    onJumpToPage(page: number): void;
    onClose(): void;
};

type Operation = 'shift' | 'remove' | 'clear' | 'restore';

export function PdfOutlineEditor({outline, draft, pageCount, currentPage, onJumpToPage, onClose}: Props) {
    const {rows, selected} = draft;
    const row = rows[selected];
    const position = outlinePosition(draft);
    const [operation, setOperation] = useState<Operation>();
    const [error, setError] = useState('');
    const titleInput = useRef<HTMLInputElement>(null);
    const selectedRow = useRef<HTMLLIElement>(null);
    const adding = useRef(!row?.title);
    const busy = outline.saving;

    useEffect(() => {
        selectedRow.current?.scrollIntoView?.({block: 'nearest'});
        if (adding.current) titleInput.current?.focus();
        adding.current = false;
    }, [selected, rows.length, operation]);

    function edit(next: OutlineDraft) {
        setError('');
        setOperation(undefined);
        outline.edit(next);
    }

    function update(field: 'title' | 'page', value: string) {
        const next = rows.slice();
        next[selected] = {...row, [field]: value};
        edit({rows: next, selected});
    }

    function change(action: OutlineAction) {
        adding.current = action === 'add' || action === 'child';
        edit(changeOutline(draft, action, currentPage));
    }

    function save() {
        if (busy || operation) return;
        const result = validateOutline(rows, pageCount);
        if (result.items) {
            outline.save(result.items);
        } else {
            outline.edit({rows, selected: result.index});
            setError(result.message);
        }
    }

    const actions = <>
        <button type="button" className="toolbar-text-button" disabled={busy} onClick={() => outline.edit()}>
            取消
        </button>
        <button type="button" className="primary-action outline-save" aria-label="保存目录" title="保存目录到 SmartReader"
                disabled={busy || !!operation} onClick={save}>{busy ? '保存中…' : '保存'}</button>
    </>;
    const moves = [
        ['up', '上移', ArrowUp, position.canMoveUp],
        ['down', '下移', ArrowDown, position.canMoveDown],
        ['outdent', '提升一级', IndentDecrease, position.depth > 0],
        ['indent', '降为上一项的子目录', IndentIncrease, position.canMoveUp],
    ] as const;

    return <ReaderDrawer id="reader-outline" title="编辑目录" icon={<ListTree size={16} aria-hidden="true"/>}
                         headerActions={actions} hideCloseButton busy={busy} onClose={onClose}>
        <section className="outline-editor" aria-label="目录草稿" aria-busy={busy} onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Escape' && operation) {
                event.preventDefault();
                setOperation(undefined);
            }
            if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
                event.preventDefault();
                save();
            }
        }}>
            <div className="outline-tools" role="group" aria-label="目录操作">
                <button type="button" className="toolbar-text-button" disabled={busy || !!operation}
                        onClick={() => change('add')}>
                    <Plus size={15}/>{row ? '新增同级' : '新增章节'}
                </button>
                {row && <>
                    <button type="button" className="toolbar-text-button" disabled={busy || !!operation}
                            onClick={() => change('child')}><CornerDownRight size={14}/>新增子级</button>
                    <button type="button" className="toolbar-text-button" disabled={busy || !!operation}
                            onClick={() => setOperation('shift')}><SlidersHorizontal size={14}/>批量校正</button>
                </>}
            </div>
            <ol className="outline-edit-list" aria-label="选择章节">
                {rows.map((item, index) => {
                    const title = item.title.trim() || '未命名章节';
                    const valid = validTarget(item.page.trim(), pageCount);
                    return <li key={index} ref={index === selected ? selectedRow : undefined} data-depth={item.depth}
                               className={index === selected ? 'is-selected' : undefined}
                               style={{paddingLeft: 6 + Math.min(item.depth, 6) * 14}}>
                        <button type="button" className="outline-pick" aria-pressed={index === selected}
                                aria-label={`编辑 ${title}`} title={`第 ${item.depth + 1} 级 · ${title}`}
                                disabled={busy || !!operation} onClick={() => edit({rows, selected: index})}>
                            {item.depth > 0 && <CornerDownRight size={13}/>}
                            <span>{title}</span>
                        </button>
                        {valid ? <button type="button" className="outline-preview"
                                         title={`预览第 ${item.page} 页`} aria-label={`预览 ${title}，第 ${item.page} 页`}
                                         onClick={() => {
                                             if (!busy && !operation) edit({rows, selected: index});
                                             onJumpToPage(Number(item.page));
                                         }}>{item.page}</button>
                            : <span className="outline-no-target">{item.page.trim() ? '无效' : '—'}</span>}
                    </li>;
                })}
                {!row && <li className="outline-edit-empty">目录为空</li>}
            </ol>
            <div className="outline-editor-footer">
                {operation === 'shift' ? <ShiftPages draft={draft} pageCount={pageCount}
                    onApply={next => edit({rows: next, selected})} onCancel={() => setOperation(undefined)}/>
                    : operation ? <div className="outline-confirm" role="group" aria-label="确认目录操作">
                        <p>{operation === 'restore' ? '删除自定义目录和当前草稿，恢复 PDF 内置目录？'
                            : operation === 'clear' ? '清空全部目录项？保存后生效。'
                            : position.descendants ? `该章节有 ${position.descendants} 个子项。仅删除本项会将子项提升一级。`
                            : '删除选中的目录项？'}</p>
                        <div>
                            <button type="button" disabled={busy} onClick={() => setOperation(undefined)}>返回</button>
                            {operation === 'remove' && position.descendants > 0 &&
                                <button type="button" onClick={() => change('remove')}>仅删除本项</button>}
                            <button type="button" className="danger-action" disabled={busy} onClick={() => {
                                if (operation === 'restore') {
                                    setOperation(undefined);
                                    outline.save(null);
                                } else if (operation === 'clear') edit({rows: [], selected: 0});
                                else change('removeBranch');
                            }}>{operation === 'restore' ? '确认恢复' : operation === 'clear' ? '确认清空'
                                : position.descendants ? '连同子项删除' : '确认删除'}</button>
                        </div>
                    </div> : <>
                        {row && <fieldset className="outline-fields" disabled={busy}>
                            <div className="outline-moves" role="group" aria-label="调整章节位置">
                                {moves.map(([action, label, Icon, enabled]) =>
                                    <button type="button" className="toolbar-icon-button" key={action} disabled={!enabled}
                                            title={label} aria-label={label} onClick={() => change(action)}>
                                        <Icon size={16}/>
                                    </button>)}
                                <button type="button" className="toolbar-text-button danger-action"
                                        onClick={() => setOperation('remove')}><Trash2 size={14}/>删除</button>
                            </div>
                            <label>章节标题
                                <input ref={titleInput} className="toolbar-input" value={row.title} placeholder="输入章节标题"
                                       onChange={event => update('title', event.target.value)}/>
                            </label>
                            <div className="outline-page">
                                <label>PDF 页码
                                    <input className="toolbar-input" inputMode="numeric" value={row.page}
                                           placeholder="留空为分组" onChange={event => update('page', event.target.value)}/>
                                </label>
                                <button type="button" className="toolbar-text-button" onClick={() => update('page', String(currentPage))}>
                                    使用当前页（{currentPage}）
                                </button>
                            </div>
                        </fieldset>}
                        {(error || outline.saveFailed) && <p role="alert">
                            {error || '保存失败，草稿已保留，请重试。'}
                        </p>}
                        <div className="outline-reset">
                            {outline.custom && <button type="button" className="toolbar-text-button" disabled={busy}
                                onClick={() => setOperation('restore')}><RotateCcw size={13}/>恢复原目录</button>}
                            {row && <button type="button" className="toolbar-text-button danger-action" disabled={busy}
                                onClick={() => setOperation('clear')}>清空目录</button>}
                        </div>
                    </>}
            </div>
        </section>
    </ReaderDrawer>;
}

function ShiftPages({draft, pageCount, onApply, onCancel}: {
    draft: OutlineDraft;
    pageCount: number;
    onApply(rows: OutlineDraft['rows']): void;
    onCancel(): void;
}) {
    const [offset, setOffset] = useState('');
    const [fromSelected, setFromSelected] = useState(false);
    const result = shiftOutlinePages(draft.rows, fromSelected ? draft.selected : 0, offset, pageCount);
    return <form className="outline-shift" onSubmit={event => {
        event.preventDefault();
        if (result.rows) onApply(result.rows);
    }}>
        <label>调整范围
            <select value={fromSelected ? 'selected' : 'all'} onChange={event => setFromSelected(event.target.value === 'selected')}>
                <option value="all">全部目录</option>
                <option value="selected">选中项及之后</option>
            </select>
        </label>
        <label>页码偏移
            <input className="toolbar-input" autoFocus placeholder="+2 或 -1" value={offset}
                   onChange={event => setOffset(event.target.value)}/>
        </label>
        {offset && result.message ? <p role="alert">{result.message}</p> :
            <p>例如第 3 页应跳到第 5 页，填 +2。无页码的分组保持不变。</p>}
        <div><button type="button" onClick={onCancel}>返回</button>
            <button type="submit" className="primary-action" disabled={!result.rows}>应用到草稿</button></div>
    </form>;
}

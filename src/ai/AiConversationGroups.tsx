import {ChevronDown, ChevronRight, Ellipsis, GripVertical, Plus} from 'lucide-react';
import {type ReactNode, type RefObject, useEffect, useId, useRef, useState, useSyncExternalStore} from 'react';
import {errorMessage} from '../library/libraryService';
import type {AiService} from './aiService';

export function AiConversationGroups({
                                         ai,
                                         disabled,
                                         selectedId,
                                         onSelect,
                                         historyPanel,
                                         searching,
                                         visibleGroupIds,
                                         renderConversations,
                                         onCreateConversation
                                     }: {
    ai: AiService;
    disabled: boolean;
    selectedId: string | null | undefined;
    onSelect(id: string | null | undefined): void;
    historyPanel: RefObject<HTMLElement>;
    searching: boolean;
    visibleGroupIds: ReadonlySet<string>;
    renderConversations(groupId: string): ReactNode;
    onCreateConversation(groupId: string): void;
}) {
    const activity = useSyncExternalStore(ai.subscribe, ai.getView);
    const groups = activity.conversationGroups ?? [];
    const conversations = activity.conversations ?? [];
    const selected = groups.find((group) => group.id === selectedId);
    const visibleGroups = groups.filter((group) => (selectedId === undefined || selectedId === group.id)
        && (!searching || visibleGroupIds.has(group.id)));
    const listId = useId();
    const [menu, setMenu] = useState<string | null>(null);
    const [editing, setEditing] = useState<{ id: string | null; name: string } | null>(null);
    const [pendingDelete, setPendingDelete] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [drag, setDrag] = useState<{
        id: string;
        order: string[];
        targetId?: string;
        pointerId: number;
        startX: number;
        startY: number;
        active: boolean;
    } | null>(null);
    const [focusId, setFocusId] = useState<string | null>(null);
    const handles = useRef(new Map<string, HTMLButtonElement>());
    const groupList = useRef<HTMLUListElement>(null);
    const pointer = useRef({x: 0, y: 0});
    const target = groups.find((group) => group.id === pendingDelete);
    const count = (id: string | null) => conversations.filter((entry) => (entry.groupId ?? null) === id).length;

    useEffect(() => {
        if (selectedId && !selected) onSelect(undefined);
    }, [selectedId, selected, onSelect]);

    useEffect(() => {
        if (disabled || groups.length < 2) setDrag(null);
    }, [disabled, groups.length]);

    useEffect(() => {
        if (!disabled && focusId) {
            handles.current.get(focusId)?.focus();
            setFocusId(null);
        }
    }, [disabled, focusId, groups]);

    function groupTargetAtPoint(x: number, y: number): string | undefined {
        const row = document.elementFromPoint(x, y)?.closest<HTMLDivElement>('[data-ai-group-id]');
        return row && groupList.current?.contains(row) ? row.dataset.aiGroupId : undefined;
    }

    useEffect(() => {
        if (!drag?.active) return;
        let frame: number;
        const scroll = () => {
            const list = historyPanel.current;
            if (list) {
                const rect = list.getBoundingClientRect();
                const {x, y} = pointer.current;
                if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) {
                    const before = list.scrollTop;
                    list.scrollTop += y < rect.top + 32 ? -10 : y > rect.bottom - 32 ? 10 : 0;
                    if (list.scrollTop !== before) {
                        const targetId = groupTargetAtPoint(x, y);
                        setDrag((current) => current && current.targetId !== targetId ? {
                            ...current,
                            targetId
                        } : current);
                    }
                }
            }
            frame = requestAnimationFrame(scroll);
        };
        frame = requestAnimationFrame(scroll);
        return () => cancelAnimationFrame(frame);
    }, [drag?.active]);

    function choose(id: string | null | undefined) {
        onSelect(id);
        setEditing(null);
        setPendingDelete(null);
        setError(null);
        setNotice(null);
        setDrag(null);
        setMenu(null);
    }

    async function moveGroup(id: string, targetId: string, order = groups.map((group) => group.id)) {
        if (disabled || id === targetId) return;
        setError(null);
        setNotice(null);
        if (order.length !== groups.length || order.some((item, index) => item !== groups[index].id)) {
            setError('会话分组列表已变化，请重新拖拽排序。');
            return;
        }
        const from = order.indexOf(id);
        const to = order.indexOf(targetId);
        if (from < 0 || to < 0) return;
        const next = [...order];
        next.splice(from, 1);
        next.splice(to, 0, id);
        try {
            await ai.reorderConversationGroups(next);
            setNotice('分组顺序已保存。');
        } catch (failure) {
            setError(errorMessage(failure));
        }
        setFocusId(id);
    }

    async function save() {
        if (disabled || !editing) return;
        setError(null);
        setNotice(null);
        try {
            if (editing.id === null) {
                await ai.createConversationGroup(editing.name);
                onSelect(undefined);
            } else await ai.renameConversationGroup(editing.id, editing.name);
            setEditing(null);
        } catch (failure) {
            setError(errorMessage(failure));
        }
    }

    async function remove(id: string) {
        if (disabled) return;
        setError(null);
        setNotice(null);
        try {
            await ai.deleteConversationGroup(id);
            if (selectedId === id) onSelect(undefined);
            setPendingDelete(null);
        } catch (failure) {
            setError(errorMessage(failure));
        }
    }

    async function setCollapsed(id: string, collapsed: boolean) {
        if (disabled) return;
        setError(null);
        setNotice(null);
        try {
            await ai.setConversationGroupCollapsed(id, collapsed);
            setNotice(collapsed ? '分组已折叠。' : '分组已展开。');
        } catch (failure) {
            setError(errorMessage(failure));
        }
    }

    return <section className="ai-history-groups" aria-label="会话分组管理">
        <label><select aria-label="筛选会话分组"
                                            disabled={!activity.sessionLoaded || activity.conversationBusy}
                                            value={selectedId === undefined ? 'all' : selectedId ?? ''}
                                            onChange={(event) => {
                                                choose(event.target.value === 'all' ? undefined : event.target.value || null);
                                            }}>
            <option value="all">全部会话（{conversations.length}）</option>
            <option value="">未分组（{count(null)}）</option>
            {groups.map((group) => <option key={group.id} value={group.id}>{group.name}（{count(group.id)}）</option>)}
        </select></label>
        <button type="button" className="ai-add-group" disabled={disabled} onClick={() => {
            setError(null);
            setPendingDelete(null);
            setMenu(null);
            setEditing({id: null, name: ''});
        }}><Plus size={14} aria-hidden="true"/>新建分组
        </button>
        {editing ? <form className="ai-history-confirm ai-history-rename"
                         aria-label={editing.id === null ? '新建会话分组' : '重命名会话分组'}
                         onSubmit={(event) => {
                             event.preventDefault();
                             void save();
                         }}>
            <label><span>分组名称</span><input aria-label="分组名称" autoFocus required maxLength={100}
                                               disabled={disabled}
                                               value={editing.name}
                                               onChange={(event) => setEditing({...editing, name: event.target.value})}
                                               onKeyDown={(event) => {
                                                   if (event.key === 'Escape' && !disabled) setEditing(null);
                                               }}/></label>
            <div className="ai-form-actions">
                <button type="submit" disabled={disabled || !editing.name.trim()}>保存分组</button>
                <button type="button" disabled={disabled} onClick={() => setEditing(null)}>取消</button>
            </div>
        </form> : null}
        {target ? <div className="ai-history-confirm" role="group" aria-label="确认删除会话分组">
            <p>删除分组“{target.name}”？其中的 {count(target.id)} 个会话将移到“未分组”，聊天记录和上下文继续保留。</p>
            <div className="ai-form-actions">
                <button type="button" disabled={disabled} onClick={() => void remove(target.id)}>确认删除分组</button>
                <button type="button" disabled={disabled} onClick={() => setPendingDelete(null)}>取消</button>
            </div>
        </div> : null}
        {error ? <p className="settings-error" role="alert">{error}</p> : null}
        {notice ? <p className={notice === '分组已折叠。' || notice === '分组已展开。' ? 'ai-message-announcement' : 'ai-muted'} role="status">{notice}</p> : null}
        {groups.length ? <ul className="ai-group-list" aria-label="会话分组" ref={groupList}>
            {visibleGroups.map((group) => {
                const expanded = !group.collapsed || searching;
                const contentId = `${listId}-${group.id}`;
                return <li key={group.id} className="ai-group">
                    <div data-ai-group-id={group.id} className={[
                        'ai-group-header', drag?.active && drag.id === group.id && 'is-dragging',
                        drag && drag.targetId === group.id && (drag.order.indexOf(drag.id) < drag.order.indexOf(group.id) ? 'drop-after' : 'drop-before'),
                    ].filter(Boolean).join(' ')}>
                        <button type="button" className="ai-history-drag-handle"
                                disabled={disabled || visibleGroups.length < 2} draggable={false}
                                aria-label={`拖动排序分组 ${group.name}`} title="拖动排序，也可用上下方向键移动"
                                ref={(node) => {
                                    if (node) handles.current.set(group.id, node); else handles.current.delete(group.id);
                                }}
                                onDragStart={(event) => event.preventDefault()}
                                onPointerDown={(event) => {
                                    if (disabled || event.button !== 0 || event.isPrimary === false) return;
                                    event.preventDefault();
                                    event.stopPropagation();
                                    event.currentTarget.setPointerCapture(event.pointerId);
                                    event.currentTarget.focus();
                                    pointer.current = {x: event.clientX, y: event.clientY};
                                    setError(null);
                                    setNotice(null);
                                    setDrag({
                                        id: group.id,
                                        order: groups.map((item) => item.id),
                                        pointerId: event.pointerId,
                                        startX: event.clientX,
                                        startY: event.clientY,
                                        active: false
                                    });
                                }}
                                onPointerMove={(event) => {
                                    if (!drag || event.pointerId !== drag.pointerId || disabled) return;
                                    event.preventDefault();
                                    event.stopPropagation();
                                    pointer.current = {x: event.clientX, y: event.clientY};
                                    if (!drag.active && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return;
                                    const targetId = groupTargetAtPoint(event.clientX, event.clientY);
                                    if (!drag.active || drag.targetId !== targetId) setDrag({
                                        ...drag,
                                        active: true,
                                        targetId
                                    });
                                }}
                                onPointerUp={(event) => {
                                    if (!drag || event.pointerId !== drag.pointerId) return;
                                    event.preventDefault();
                                    event.stopPropagation();
                                    const moving = drag;
                                    setDrag(null);
                                    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                                    const targetId = moving.active ? groupTargetAtPoint(event.clientX, event.clientY) : undefined;
                                    if (targetId) void moveGroup(moving.id, targetId, moving.order);
                                }} onPointerCancel={() => setDrag(null)} onLostPointerCapture={() => setDrag(null)}
                                onKeyDown={(event) => {
                                    if (event.key === 'Escape' && drag) {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        setDrag(null);
                                        return;
                                    }
                                    if (disabled || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                                    event.preventDefault();
                                    event.stopPropagation();
                                    const target = visibleGroups[visibleGroups.findIndex((item) => item.id === group.id) + (event.key === 'ArrowUp' ? -1 : 1)];
                                    if (target) void moveGroup(group.id, target.id);
                                }}><GripVertical size={14} aria-hidden="true"/></button>
                        <button type="button" className="ai-group-heading" disabled={disabled || searching}
                                aria-label={`${expanded ? '折叠' : '展开'}分组 ${group.name}`} aria-expanded={expanded}
                                aria-controls={contentId} title={group.name}
                                onClick={() => void setCollapsed(group.id, expanded)}>
                            {expanded ? <ChevronDown size={14} aria-hidden="true"/> :
                                <ChevronRight size={14} aria-hidden="true"/>}
                            <span>{group.name}</span><small>{count(group.id)}</small>
                        </button>
                        <button type="button" className="ai-group-menu-trigger" aria-label={`分组操作 ${group.name}`}
                                aria-expanded={menu === group.id}
                                onClick={() => setMenu(menu === group.id ? null : group.id)}><Ellipsis size={16}
                                                                                                       aria-hidden="true"/>
                        </button>
                    </div>
                    {menu === group.id ? <div className="ai-history-group-actions" onKeyDown={(event) => {
                        if (event.key !== 'Escape') return;
                        event.preventDefault();
                        event.stopPropagation();
                        setMenu(null);
                        event.currentTarget.previousElementSibling?.querySelector<HTMLButtonElement>('.ai-group-menu-trigger')?.focus();
                    }}>
                        <button type="button" disabled={disabled} onClick={() => {
                            setMenu(null);
                            onCreateConversation(group.id);
                        }}>在分组中新建对话
                        </button>
                        <button type="button" disabled={disabled || groups[0].id === group.id} onClick={() => {
                            setMenu(null);
                            void moveGroup(group.id, groups[0].id);
                        }}>移到顶部
                        </button>
                        <button type="button" disabled={disabled} onClick={() => {
                            setMenu(null);
                            setError(null);
                            setPendingDelete(null);
                            setEditing({id: group.id, name: group.name});
                        }}>重命名分组
                        </button>
                        <button type="button" disabled={disabled} onClick={() => {
                            setMenu(null);
                            setError(null);
                            setEditing(null);
                            setPendingDelete(group.id);
                        }}>删除分组
                        </button>
                    </div> : null}
                    <div id={contentId} className="ai-group-body" hidden={!expanded}>
                        {expanded ? renderConversations(group.id) ?? <p className="ai-muted">暂无会话</p> : null}
                    </div>
                </li>;
            })}
        </ul> : null}
    </section>;
}

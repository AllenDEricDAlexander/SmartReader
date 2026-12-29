import {type FormEvent, type KeyboardEvent, useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {X} from 'lucide-react';
import type {TagDashboardTagRow} from './tagModels';

type TagCreateEditDialogProps = {
    mode: 'create' | 'edit' | 'merge' | null;
    tag: TagDashboardTagRow | null;
    tags: TagDashboardTagRow[];
    saving: boolean;
    error: string | null;
    onClose(): void;
    onCreate(name: string, color: string): void;
    onRename(tag: TagDashboardTagRow, name: string): void;
    onMerge(source: TagDashboardTagRow, targetId: number): void;
};

const colors = ['#2563eb', '#f97316', '#22c55e', '#8b5cf6', '#ec4899', '#14b8a6', '#facc15', '#94a3b8'];
const focusableSelector =
    'button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function TagCreateEditDialog({
                                        mode,
                                        tag,
                                        tags,
                                        saving,
                                        error,
                                        onClose,
                                        onCreate,
                                        onRename,
                                        onMerge
                                    }: TagCreateEditDialogProps) {
    const [name, setName] = useState('');
    const [color, setColor] = useState(colors[0]);
    const [targetId, setTargetId] = useState('');
    const dialogRef = useRef<HTMLFormElement>(null);
    const colorRefs = useRef<Array<HTMLButtonElement | null>>([]);

    useEffect(() => {
        setName(tag?.name ?? '');
        setColor(tag?.color ?? colors[0]);
        setTargetId('');
    }, [mode, tag]);

    useEffect(() => {
        if (!mode) {
            return;
        }
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        dialogRef.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
        return () => {
            if (previous?.isConnected) {
                previous.focus();
            }
        };
    }, [mode]);

    if (!mode) {
        return null;
    }

    const title = mode === 'create' ? '创建标签' : mode === 'edit' ? '编辑标签' : '合并标签';

    function handleSubmit(event: FormEvent) {
        event.preventDefault();
        if (saving) {
            return;
        }
        if (mode === 'create') {
            onCreate(name.trim(), color);
        }
        if (mode === 'edit' && tag) {
            onRename(tag, name.trim());
        }
        if (mode === 'merge' && tag && targetId) {
            onMerge(tag, Number(targetId));
        }
    }

    function handleDialogKeyDown(event: KeyboardEvent<HTMLFormElement>) {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            event.stopPropagation();
            if (!saving) {
                onClose();
            }
            return;
        }
        if (event.key !== 'Tab') {
            return;
        }
        const elements = [...(dialogRef.current?.querySelectorAll<HTMLElement>(focusableSelector) ?? [])];
        const first = elements[0];
        const last = elements.at(-1);
        if (!first) {
            event.preventDefault();
        } else if (event.shiftKey && (document.activeElement === first || !dialogRef.current?.contains(document.activeElement))) {
            event.preventDefault();
            last?.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !dialogRef.current?.contains(document.activeElement))) {
            event.preventDefault();
            first.focus();
        }
    }

    function handleColorKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
        if (event.key !== 'ArrowRight' && event.key !== 'ArrowDown' && event.key !== 'ArrowLeft' && event.key !== 'ArrowUp') {
            return;
        }
        event.preventDefault();
        const delta = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex = (index + delta + colors.length) % colors.length;
        setColor(colors[nextIndex]);
        colorRefs.current[nextIndex]?.focus();
    }

    return createPortal(
        <div
            className="tag-dialog-backdrop"
            role="presentation"
            onMouseDown={(event) => {
                if (event.target === event.currentTarget && !saving) {
                    onClose();
                }
            }}
        >
            <form
                ref={dialogRef}
                className="tag-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={title}
                aria-busy={saving}
                onSubmit={handleSubmit}
                onKeyDown={handleDialogKeyDown}
            >
                <header>
                    <h2>{title}</h2>
                    <button type="button" aria-label="关闭弹窗" disabled={saving} onClick={onClose}><X size={15}/></button>
                </header>
                {mode === 'merge' ? (
                    <label>
                        <span>合并到</span>
                        <select data-autofocus aria-label="合并目标标签" value={targetId} disabled={saving}
                                onChange={(event) => setTargetId(event.target.value)}>
                            <option value="">选择目标标签</option>
                            {tags.filter((item) => item.id !== tag?.id).map((item) => (
                                <option key={item.id} value={item.id}>{item.name}</option>
                            ))}
                        </select>
                    </label>
                ) : (
                    <>
                        <label>
                            <span>标签名称</span>
                            <input data-autofocus aria-label="标签名称" value={name} disabled={saving}
                                   onChange={(event) => setName(event.target.value)}/>
                        </label>
                        <div className="tag-dialog-colors" role="radiogroup" aria-label="标签颜色">
                            {colors.map((item, index) => {
                                const selected = item === color;
                                const activeIndex = colors.includes(color) ? colors.indexOf(color) : 0;
                                return (
                                    <button
                                        key={item}
                                        ref={(element) => {
                                            colorRefs.current[index] = element;
                                        }}
                                        type="button"
                                        role="radio"
                                        aria-label={`选择颜色 ${item}`}
                                        aria-checked={selected}
                                        tabIndex={index === activeIndex ? 0 : -1}
                                        disabled={saving}
                                        style={{backgroundColor: item}}
                                        onClick={() => setColor(item)}
                                        onKeyDown={(event) => handleColorKeyDown(event, index)}
                                    />
                                );
                            })}
                        </div>
                    </>
                )}
                {error ? <p className="settings-error" role="alert">{error}</p> : null}
                <footer>
                    <button type="button" disabled={saving} onClick={onClose}>取消</button>
                    <button type="submit" className="tag-dashboard-primary"
                            disabled={saving || (mode !== 'merge' && !name.trim()) || (mode === 'merge' && !targetId)}>{saving ? '保存中...' : '确认'}</button>
                </footer>
            </form>
        </div>,
        document.body,
    );
}

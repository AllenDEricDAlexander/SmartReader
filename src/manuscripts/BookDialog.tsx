import {X} from 'lucide-react';
import {type ReactNode, useId, useLayoutEffect, useRef} from 'react';
import {createPortal} from 'react-dom';
import './bookControls.css';

export function BookDialog({title, children, onClose, busy, className = ''}: {
    title: string; children: ReactNode; onClose(): void; busy?: boolean; className?: string;
}) {
    const id = useId();
    const ref = useRef<HTMLDialogElement>(null);
    useLayoutEffect(() => {
        const el = ref.current!;
        if (el.showModal) el.showModal();
        else el.open = true;
        el.querySelector<HTMLInputElement>('[data-initial-focus]')?.focus();
        return () => el.close?.();
    }, []);
    return createPortal(
        <dialog ref={ref} aria-labelledby={id} className={'book-dialog ' + className}
                onCancel={event => {event.preventDefault(); if (!busy) onClose();}}
                onKeyDown={event => event.stopPropagation()}>
            <header><h2 id={id}>{title}</h2>
                <button type="button" className="book-icon" aria-label="关闭对话框" disabled={busy}
                        onClick={onClose}><X size={17}/></button>
            </header>
            {children}
        </dialog>, document.body);
}

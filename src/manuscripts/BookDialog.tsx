import {X} from 'lucide-react';
import {type KeyboardEvent, type ReactNode, useId, useLayoutEffect, useRef} from 'react';
import {createPortal} from 'react-dom';
import './bookControls.css';

const focusableSelector =
    'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function BookDialog({title, children, onClose, busy, className = ''}: {
    title: string; children: ReactNode; onClose(): void; busy?: boolean; className?: string;
}) {
    const id = useId();
    const ref = useRef<HTMLDialogElement>(null);
    useLayoutEffect(() => {
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const el = ref.current!;
        if (el.showModal) el.showModal();
        else el.open = true;
        (el.querySelector<HTMLElement>('[data-initial-focus]')
            ?? el.querySelector<HTMLElement>(`:scope > :not(header) ${focusableSelector}`)
            ?? el.querySelector<HTMLElement>(focusableSelector))?.focus();
        return () => {
            el.close?.();
            if (previous?.isConnected) previous.focus();
        };
    }, []);
    const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
        event.stopPropagation();
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            if (!busy) onClose();
            return;
        }
        if (event.key === 'Tab') {
            const elements = [...(ref.current?.querySelectorAll<HTMLElement>(focusableSelector) ?? [])];
            const first = elements[0];
            const last = elements.at(-1);
            if (!first) {
                event.preventDefault();
            } else if (event.shiftKey && (document.activeElement === first || !ref.current?.contains(document.activeElement))) {
                event.preventDefault();
                last?.focus();
            } else if (!event.shiftKey && (document.activeElement === last || !ref.current?.contains(document.activeElement))) {
                event.preventDefault();
                first.focus();
            }
        }
    };
    return createPortal(
        <dialog ref={ref} aria-labelledby={id} aria-busy={busy} className={'book-dialog ' + className}
                onCancel={event => {event.preventDefault(); if (!busy) onClose();}}
                onMouseDown={event => {if (event.target === event.currentTarget && !busy) onClose();}}
                onKeyDown={handleKeyDown}>
            <header><h2 id={id}>{title}</h2>
                <button type="button" className="book-icon" aria-label="关闭对话框" disabled={busy}
                        onClick={onClose}><X size={17}/></button>
            </header>
            {children}
        </dialog>, document.body);
}

import {type KeyboardEvent, type ReactNode, useId, useLayoutEffect, useRef} from 'react';
import {createPortal} from 'react-dom';

type HomeActionNoticeProps = {
    title: string;
    message: string;
    children?: ReactNode;
    additionalActions?: ReactNode;
    className?: string;
    backdropClassName?: string;
    initialFocus?: 'close' | 'confirm';
    dismissOnBackdrop?: boolean;
    stopKeyboardPropagation?: boolean;
    confirmLabel?: string;
    cancelLabel?: string;
    tone?: 'primary' | 'danger';
    busy?: boolean;
    onConfirm?(): void;
    onClose(): void;
};

export function HomeActionNotice({
                                     title,
                                     message,
                                     children,
                                     additionalActions,
                                     className,
                                     backdropClassName,
                                     initialFocus = 'confirm',
                                     dismissOnBackdrop = true,
                                     stopKeyboardPropagation = false,
                                     confirmLabel,
                                     cancelLabel = '关闭',
                                     tone = 'primary',
                                     busy = false,
                                     onConfirm,
                                     onClose,
                                 }: HomeActionNoticeProps) {
    const closeButtonRef = useRef<HTMLButtonElement>(null);
    const confirmButtonRef = useRef<HTMLButtonElement>(null);
    const dialogRef = useRef<HTMLElement>(null);
    const previousFocusRef = useRef<HTMLElement | null>(null);
    const messageId = useId();

    useLayoutEffect(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement && !dialogRef.current?.contains(active)) {
            previousFocusRef.current = active;
        }

        return () => {
            const previousFocus = previousFocusRef.current;

            if (previousFocus?.isConnected) {
                previousFocus.focus();
            }
        };
    }, []);

    // Async notices can replace or disable the active button while staying open.
    useLayoutEffect(() => {
        const dialog = dialogRef.current;
        const active = document.activeElement;
        if (!dialog || (active !== dialog && dialog.contains(active) && !active?.matches(':disabled'))) return;
        const close = closeButtonRef.current;
        const confirm = confirmButtonRef.current;
        const preferred = initialFocus === 'close' ? [close, confirm] : [confirm, close];
        (preferred.find((button) => button && !button.disabled) ?? dialog).focus();
    });

    const handleDialogKeyDown = (event: KeyboardEvent<HTMLElement>) => {
        if (stopKeyboardPropagation) event.stopPropagation();
        if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault();
            event.stopPropagation();
            if (!busy) {
                onClose();
            }
            return;
        }

        if (event.key !== 'Tab') {
            return;
        }

        const actions = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
            'button, a[href], input, select, textarea, [tabindex]',
        )).filter((action) => action.tabIndex >= 0 && !action.matches(':disabled, [hidden]'));

        event.preventDefault();

        if (actions.length === 0) {
            event.currentTarget.focus();
            return;
        }

        const activeIndex = actions.indexOf(document.activeElement as HTMLElement);
        const nextIndex = activeIndex < 0
            ? (event.shiftKey ? actions.length - 1 : 0)
            : (activeIndex + (event.shiftKey ? -1 : 1) + actions.length) % actions.length;

        actions[nextIndex].focus();
    };

    return createPortal(
        <div
            className={`home-notice-backdrop${backdropClassName ? ` ${backdropClassName}` : ''}`}
            role="presentation"
            onMouseDown={(event) => {
                if (dismissOnBackdrop && !busy && event.target === event.currentTarget) {
                    onClose();
                }
            }}
        >
            <section
                ref={dialogRef}
                className={`home-action-notice${className ? ` ${className}` : ''}`}
                role="dialog"
                aria-modal="true"
                aria-label={title}
                aria-describedby={messageId}
                aria-busy={busy || undefined}
                tabIndex={-1}
                onKeyDown={handleDialogKeyDown}
            >
                <h2>{title}</h2>
                <p id={messageId}>{message}</p>
                {children}
                <div className="home-notice-actions">
                    {additionalActions}
                    <button ref={closeButtonRef} type="button" disabled={busy} onClick={onClose}>
                        {cancelLabel}
                    </button>
                    {onConfirm && confirmLabel ? (
                        <button
                            ref={confirmButtonRef}
                            type="button"
                            className={tone === 'danger' ? 'danger-action' : 'primary-action'}
                            disabled={busy}
                            onClick={onConfirm}
                        >
                            {confirmLabel}
                        </button>
                    ) : null}
                </div>
            </section>
        </div>,
        document.body,
    );
}

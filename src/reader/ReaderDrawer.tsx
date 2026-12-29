import {X} from 'lucide-react';
import type {ReactNode} from 'react';

export function ReaderDrawer({id, title, icon, headerActions, hideCloseButton = false, busy = false, children, onClose}: {
    id: string;
    title: string;
    icon: ReactNode;
    headerActions?: ReactNode;
    hideCloseButton?: boolean;
    busy?: boolean;
    children: ReactNode;
    onClose(): void;
}) {
    return (
        <aside id={id} className="reader-drawer" aria-labelledby={`${id}-title`} onKeyDown={(event) => {
            if (event.key === 'Escape' && !busy && !event.nativeEvent.isComposing && event.keyCode !== 229 && !event.defaultPrevented) {
                event.stopPropagation();
                onClose();
            }
        }}>
            <header className="reader-drawer-header">
                <h2 id={`${id}-title`}>{icon}{title}</h2>
                <div className="toolbar-group">
                    {headerActions}
                    {!hideCloseButton ? (
                        <button type="button" className="toolbar-icon-button" aria-label={`关闭${title}`} disabled={busy} onClick={onClose}>
                            <X size={16} aria-hidden="true"/>
                        </button>
                    ) : null}
                </div>
            </header>
            <div className="reader-drawer-content">{children}</div>
        </aside>
    );
}

import {useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Bold, ChevronDown, Code, Ellipsis, Heading, Image, Italic, Link, List, ListChecks, ListOrdered, Quote,
    Redo, SquareCode, Strikethrough, Table, Undo, type LucideIcon} from 'lucide-react';
import type {EditorFormat, FormatAction} from './editorTypes';
import {safeLink} from './markdownSupport';

interface ToolbarProps {
    disabled: boolean;
    busy: boolean;
    format: EditorFormat;
    run: (action: FormatAction, value?: number | string) => void;
    onImage: (files: File[]) => void;
}

const tools: {action: FormatAction; label: string; icon: LucideIcon; priority?: boolean}[] = [
    {action: 'strike', label: '删除线', icon: Strikethrough},
    {action: 'inlineCode', label: '行内代码', icon: Code},
    {action: 'quote', label: '引用', icon: Quote, priority: true},
    {action: 'bullet', label: '无序列表', icon: List, priority: true},
    {action: 'ordered', label: '有序列表', icon: ListOrdered, priority: true},
    {action: 'task', label: '任务列表', icon: ListChecks},
];

function IconButton({label, icon: Icon, active, disabled, onClick, children, extra = false, priority = false, dropdown = false, expanded}: {
    label: string; icon: LucideIcon; active?: boolean; disabled?: boolean;
    onClick: (event: MouseEvent<HTMLButtonElement>) => void; children?: ReactNode;
    extra?: boolean; priority?: boolean; dropdown?: boolean; expanded?: boolean;
}) {
    const cls = [
        'manuscript-format-button',
        extra ? 'manuscript-format-extra' : '',
        priority ? 'manuscript-format-priority' : '',
        dropdown ? 'manuscript-format-dropdown' : '',
    ].filter(Boolean).join(' ');
    return <button type="button" className={cls}
        aria-label={label} title={label} aria-pressed={active} aria-expanded={expanded} disabled={disabled}
        onMouseDown={event => event.preventDefault()} onClick={onClick}>
        <Icon size={16} strokeWidth={1.8}/>{children}
    </button>;
}

export function EditorToolbar({disabled, busy, format, run, onImage}: ToolbarProps) {
    const toolbarRef = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const anchor = useRef<HTMLButtonElement | null>(null);
    const [popup, setPopup] = useState<'heading' | 'more' | 'link' | null>(null);
    const [toolbarWidth, setToolbarWidth] = useState(406);
    const [position, setPosition] = useState({left: 0, top: 0});
    const [link, setLink] = useState('');
    const [linkError, setLinkError] = useState(false);

    function open(kind: 'heading' | 'more' | 'link', event: MouseEvent<HTMLButtonElement>) {
        if (popup === kind) { setPopup(null); return; }
        anchor.current = event.currentTarget;
        setToolbarWidth(toolbarRef.current?.getBoundingClientRect().width ?? 406);
        const rect = event.currentTarget.getBoundingClientRect();
        const width = kind === 'link' ? 280 : 174;
        setPosition({left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)), top: rect.bottom + 7});
        setLink(format.link ?? '');
        setLinkError(false);
        setPopup(kind);
    }

    useEffect(() => {
        if (!popup) return;
        const outside = (event: PointerEvent) => {
            if (event.target instanceof Node && !panel.current?.contains(event.target) && !anchor.current?.contains(event.target)) setPopup(null);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') { event.stopPropagation(); setPopup(null); anchor.current?.focus(); }
        };
        const close = () => setPopup(null);
        document.addEventListener('pointerdown', outside);
        document.addEventListener('keydown', escape);
        window.addEventListener('resize', close);
        const first = panel.current?.querySelector<HTMLElement>('input, button');
        first?.focus();
        return () => {
            document.removeEventListener('pointerdown', outside);
            document.removeEventListener('keydown', escape);
            window.removeEventListener('resize', close);
        };
    }, [popup]);

    const execute = (action: FormatAction, value?: number | string) => { setPopup(null); run(action, value); };
    const submitLink = (event: FormEvent) => {
        event.preventDefault();
        if (!safeLink(link.trim())) { setLinkError(true); return; }
        execute('link', link.trim());
    };
    const handlePopoverKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
        if (popup === 'link') return;
        const items = [...(panel.current?.querySelectorAll<HTMLButtonElement>('.manuscript-format-menu-item:not(:disabled)') ?? [])];
        if (!items.length) return;
        const index = Math.max(0, items.findIndex(item => item === document.activeElement));
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                : event.key === 'ArrowDown' ? (index + 1) % items.length : (index - 1 + items.length) % items.length;
            items[next]?.focus();
        }
    };
    const menuItem = (action: FormatAction, label: string, Icon: LucideIcon, value?: number) => {
        const selected = action === 'heading' ? format.heading === value : format.active.includes(action);
        return <button key={`${action}-${value ?? ''}`} type="button" className="manuscript-format-menu-item"
            aria-pressed={selected}
            data-selected={selected}
            onMouseDown={event => event.preventDefault()} onClick={() => execute(action, value)}>
            <Icon size={15} strokeWidth={1.8}/>{label}
        </button>;
    };

    const showAllOverflow = toolbarWidth <= 391;
    const showPriorityOverflow = toolbarWidth < 330;

    return <div ref={toolbarRef} className="manuscript-format-toolbar" role="group" aria-label="书稿格式工具栏">
        <IconButton label="标题级别" icon={Heading} dropdown disabled={disabled} expanded={popup === 'heading'}
            active={format.heading > 0} onClick={event => open('heading', event)}><ChevronDown size={10}/></IconButton>
        <IconButton label="加粗" icon={Bold} disabled={disabled} active={format.active.includes('bold')} onClick={() => execute('bold')}/>
        <IconButton label="斜体" icon={Italic} disabled={disabled} active={format.active.includes('italic')} onClick={() => execute('italic')}/>
        {tools.map(({action, label, icon, priority}) => <IconButton key={action} label={label} icon={icon} extra priority={priority} disabled={disabled}
            active={format.active.includes(action)} onClick={() => execute(action)}/>)}
        <IconButton label="链接" icon={Link} disabled={disabled} active={format.active.includes('link')} expanded={popup === 'link'}
            onClick={event => open('link', event)}/>
        <IconButton label={busy ? '正在保存图片' : '插入图片'} icon={Image} disabled={disabled || busy} onClick={() => input.current?.click()}/>
        <IconButton label="插入表格" icon={Table} extra disabled={disabled} onClick={() => execute('table')}/>
        <IconButton label="更多格式" icon={Ellipsis} disabled={disabled} expanded={popup === 'more'} onClick={event => open('more', event)}/>
        <input ref={input} type="file" accept="image/*" multiple hidden onChange={event => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = '';
            if (files.length) onImage(files);
        }}/>
        {popup && createPortal(<div ref={panel} className={`manuscript-format-popover${popup === 'link' ? ' manuscript-link-popover' : ''}`}
            style={position} role="dialog" onKeyDown={handlePopoverKeyDown}
            aria-label={popup === 'link' ? '编辑链接' : popup === 'heading' ? '标题级别' : '更多格式'}>
            {popup === 'heading' && <>
                {menuItem('heading', '正文', Heading, 0)}
                {[1, 2, 3, 4, 5, 6].map(level => menuItem('heading', `标题 ${level}`, Heading, level))}
            </>}
            {popup === 'more' && <>
                {showAllOverflow && tools
                    .filter(tool => showPriorityOverflow || !tool.priority)
                    .map(({action, label, icon}) => menuItem(action, label, icon))}
                {menuItem('codeBlock', '代码块', SquareCode)}
                {showAllOverflow && menuItem('table', '插入表格', Table)}
                {format.inTable && <>
                    {menuItem('tableRow', '在下方插入行', Table)}
                    {menuItem('tableColumn', '在右侧插入列', Table)}
                    {menuItem('deleteTable', '删除表格', Table)}
                </>}
                <div className="manuscript-format-menu-divider" />
                {menuItem('undo', '撤销', Undo)}
                {menuItem('redo', '重做', Redo)}
            </>}
            {popup === 'link' && <form className="manuscript-link-form" onSubmit={submitLink}>
                <label htmlFor="manuscript-link-url">链接地址</label>
                <input id="manuscript-link-url" value={link} onChange={event => {setLink(event.target.value); setLinkError(false);}}
                    placeholder="https:// 或相对路径" aria-invalid={linkError}/>
                {linkError && <span role="alert">请输入有效的链接地址。</span>}
                <div className="manuscript-link-actions">
                    {format.link && <button type="button" onClick={() => execute('removeLink')}>移除链接</button>}
                    <button type="button" onClick={() => {setPopup(null); anchor.current?.focus();}}>取消</button>
                    <button type="submit" className="primary-action">确定</button>
                </div>
            </form>}
        </div>, document.body)}
    </div>;
}

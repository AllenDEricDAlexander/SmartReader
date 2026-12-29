import {ArrowUpRight, Copy} from 'lucide-react';
import {useEffect, useRef} from 'react';
import {createPortal} from 'react-dom';
import {messageOf, type BookSession} from './bookSession';
import {orderedPages} from './bookStructure';

export function BookLink({link, session, onNavigate, onClose, onError}: {
    link: {url: string; rect: DOMRect};
    session: BookSession;
    onNavigate(path: string, heading?: string): Promise<void>;
    onClose(): void;
    onError(message: string): void;
}) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const pointer = (event: PointerEvent) => {if (!ref.current?.contains(event.target as Node)) onClose();};
        const key = (event: KeyboardEvent) => {if (event.key === 'Escape') onClose();};
        document.addEventListener('pointerdown', pointer);
        document.addEventListener('keydown', key);
        return () => {
            document.removeEventListener('pointerdown', pointer);
            document.removeEventListener('keydown', key);
        };
    }, [onClose]);

    async function open() {
        try {
            const {linkedChapter, bookAnchor} = await import('./render/bookRender');
            await session.capture();
            const {project, path, text} = session.getSnapshot();
            const target = linkedChapter(path, link.url, project.files);
            if (!target) throw new Error('找不到链接指向的章节：' + link.url);
            let anchor: string | undefined;
            if (target.fragment) {
                const pages = orderedPages(project);
                const current = pages.find(item => item.path === path);
                if (current) current.markdown = text;
                if (!pages.some(item => item.path === target.path)) throw new Error('目标章节尚未收录，无法定位标题。');
                anchor = bookAnchor(pages, target.path, target.fragment);
                if (!anchor) throw new Error('找不到链接指向的标题：' + target.fragment);
            }
            await onNavigate(target.path, anchor);
        } catch (error) {onError(messageOf(error));}
        onClose();
    }
    const internal = !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(link.url);
    return createPortal(<div className="book-link-popover" ref={ref} style={{
        left: Math.max(8, Math.min(window.innerWidth - 324, link.rect.left)),
        top: Math.max(8, link.rect.bottom > window.innerHeight - 64 ? link.rect.top - 49 : link.rect.bottom + 5),
    }}>
        <span title={link.url}>{link.url}</span>
        {internal && <button type="button" onClick={() => void open()}>打开章节<ArrowUpRight size={14}/></button>}
        <button type="button" className="book-icon" title="复制链接" aria-label="复制链接" onClick={() => {
            void navigator.clipboard.writeText(link.url).catch(() => onError('无法复制链接，请检查剪贴板权限。'));
            onClose();
        }}><Copy size={15}/></button>
    </div>, document.body);
}

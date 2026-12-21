import type {BookFormat} from './bookFiles';
import type {BookSession} from './bookSession';

export type RecentBook = {location: string; title: string; format: BookFormat; chapter: string; openedAt: number};
const KEY = 'smartreader.recent-manuscripts.v1';

export function recentBooks(): RecentBook[] {
    try {
        const items = JSON.parse(localStorage.getItem(KEY) ?? '[]');
        return Array.isArray(items) ? items.filter(item => item && typeof item.location === 'string'
            && typeof item.title === 'string' && typeof item.chapter === 'string'
            && ['markdown', 'gitbook', 'mdbook'].includes(item.format) && Number.isFinite(item.openedAt)) : [];
    } catch {return [];}
}

function store(items: RecentBook[]) {
    try {
        localStorage.setItem(KEY, JSON.stringify(items.slice(0, 30)));
    } catch {
        // Recent locations are optional. Never block access to the local files.
    }
}

export function forgetBook(location: string) {
    store(recentBooks().filter(book => book.location !== location));
}

export function rememberBook(session: BookSession, opened = false) {
    const {project, path} = session.getSnapshot();
    const previous = recentBooks();
    const index = previous.findIndex(book => book.location === session.id);
    if (index < 0 && !opened) return;
    const item = {location: session.id, title: project.title, format: project.format, chapter: path,
        openedAt: opened ? Date.now() : previous[index].openedAt};
    if (index >= 0) previous.splice(index, 1);
    previous.splice(opened ? 0 : index, 0, item);
    store(previous);
}

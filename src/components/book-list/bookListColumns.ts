import {useEffect, useState} from 'react';

export type BookListColumn =
    'selection'
    | 'name'
    | 'authors'
    | 'journal'
    | 'path'
    | 'opened'
    | 'progress'
    | 'page'
    | 'tags'
    | 'actions';

export const bookListColumnLabels: Record<BookListColumn, string> = {
    selection: '选择', name: '文件名', authors: '作者', journal: '来源期刊／会议', path: '本地路径',
    opened: '最近打开', progress: '阅读进度', page: '上次页码', tags: '标签', actions: '操作',
};

export const optionalBookListColumns = ['authors', 'journal', 'path', 'opened', 'progress', 'page', 'tags'] as const;
export const bookListColumnsStorageKey = 'smartreader.book-list.hidden-columns.v1';
const columnsChangedEvent = 'smartreader:book-list-columns-changed';

function knownHiddenColumns(value: unknown): BookListColumn[] {
    if (!Array.isArray(value)) return [];
    return optionalBookListColumns.filter((column) => value.includes(column));
}

function parseHiddenColumns(value: string | null): BookListColumn[] {
    try {
        return knownHiddenColumns(value === null ? [] : JSON.parse(value));
    } catch {
        return [];
    }
}

function readHiddenColumns(): BookListColumn[] {
    try {
        return parseHiddenColumns(window.localStorage.getItem(bookListColumnsStorageKey));
    } catch {
        // A restricted or unavailable preference store falls back to the default columns.
        return [];
    }
}

function saveHiddenColumns(columns: readonly BookListColumn[]): boolean {
    try {
        window.localStorage.setItem(bookListColumnsStorageKey, JSON.stringify(columns));
        return true;
    } catch {
        // Column changes still work for the current session when persistence is unavailable.
        return false;
    }
}

export function useBookListColumns(enabled: boolean) {
    const [hiddenColumns, setHiddenColumns] = useState<BookListColumn[]>(() => enabled ? readHiddenColumns() : []);

    useEffect(() => {
        if (!enabled) return;
        setHiddenColumns(readHiddenColumns());
        const onColumnsChanged = (event: Event) => {
            setHiddenColumns(knownHiddenColumns((event as CustomEvent<unknown>).detail));
        };
        const onStorage = (event: StorageEvent) => {
            if (event.key === bookListColumnsStorageKey || event.key === null) {
                setHiddenColumns(parseHiddenColumns(event.newValue));
            }
        };
        window.addEventListener(columnsChangedEvent, onColumnsChanged);
        window.addEventListener('storage', onStorage);
        return () => {
            window.removeEventListener(columnsChangedEvent, onColumnsChanged);
            window.removeEventListener('storage', onStorage);
        };
    }, [enabled]);

    const updateColumns = (columns: readonly BookListColumn[]) => {
        const next = knownHiddenColumns(columns);
        setHiddenColumns(next);
        saveHiddenColumns(next);
        window.dispatchEvent(new CustomEvent(columnsChangedEvent, {detail: next}));
    };

    return {
        hiddenColumns: enabled ? hiddenColumns : [],
        toggleColumn: (column: BookListColumn) => updateColumns(hiddenColumns.includes(column)
            ? hiddenColumns.filter((hidden) => hidden !== column) : [...hiddenColumns, column]),
        resetColumns: () => updateColumns([]),
    };
}

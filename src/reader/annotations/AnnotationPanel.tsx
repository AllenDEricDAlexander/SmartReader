import {BookMarked} from 'lucide-react';
import {useLayoutEffect, useMemo, useState} from 'react';
import {annotationKey, isNote, type AnnotationKey, type AnnotationTarget, type Bookmark, type ReaderAnnotation} from '../../annotations/annotationModels';
import type {Tag} from '../../tags/tagModels';
import {AnnotationList} from './AnnotationList';
import {AnnotationToolbar} from './AnnotationToolbar';
import {BookmarkActions} from './BookmarkActions';

type AnnotationPanelProps = {
    bookmarks: Bookmark[];
    annotations: ReaderAnnotation[];
    target: AnnotationTarget | null;
    currentPage: number;
    tags: Tag[];
    onSelectAnnotation(id: AnnotationKey | null): void;
    onJumpToPage(page: number): void;
    onAddBookmark(): void | Promise<void>;
    onDeleteBookmark(bookmark: Bookmark): void | Promise<void>;
    onRenameBookmark(bookmark: Bookmark, title: string): void | Promise<void>;
    onAddNote(): void | Promise<void>;
    onDeleteAnnotation(annotationId: AnnotationKey): void | Promise<void>;
    onImportAnnotations(json: string): Promise<void>;
    onSaveNote(annotation: ReaderAnnotation, text: string): void | Promise<void>;
    onToggleTag(annotation: ReaderAnnotation, tag: Tag, selected: boolean): void | Promise<void>;
};

function matchesFilter(item: ReaderAnnotation, filter: string) {
    return filter === 'all' || item.type === filter || (filter === 'note' && isNote(item)) ||
        (filter.startsWith('tag:') && item.tagIds?.includes(Number(filter.slice(4))));
}

export function AnnotationPanel({
    bookmarks, annotations, target, currentPage, tags, onSelectAnnotation, onJumpToPage, onSaveNote, onToggleTag,
    onAddBookmark, onDeleteBookmark, onRenameBookmark, onAddNote, onDeleteAnnotation, onImportAnnotations,
}: AnnotationPanelProps) {
    const [bookmarksOpen, setBookmarksOpen] = useState(false);
    const [filter, setFilter] = useState('all');
    const selected = annotations.find(item => annotationKey(item) === target?.id);
    const options = useMemo<Record<string, string>>(() => ({
        all: '全部', note: '笔记', highlight: '高亮', underline: '下划线',
        ...Object.fromEntries(tags.map(tag => [`tag:${tag.id}`, `标签 · ${tag.name}`])),
    }), [tags]);

    // A note opened from the PDF should never be hidden behind the bookmarks
    // tab or an incompatible filter. Keep compatible filters intact.
    useLayoutEffect(() => {
        if (!target || !selected) return;
        setBookmarksOpen(false);
        setFilter(current => matchesFilter(selected, current) ? current : 'all');
    }, [target, selected?.type, selected?.text]);

    const filtered = useMemo(() => annotations.filter(item => matchesFilter(item, filter))
        .sort((a, b) => a.page - b.page
            || (a.areas[0]?.top ?? 0) - (b.areas[0]?.top ?? 0)
            || (a.areas[0]?.left ?? 0) - (b.areas[0]?.left ?? 0)
            || a.createdAt.localeCompare(b.createdAt)), [annotations, filter]);

    return (
        <section className="annotation-panel" aria-label="书签与批注">
            <div className="annotation-nav">
                <div className="annotation-tabs" role="tablist" aria-label="Annotation panel tabs">
                    <button type="button" role="tab" aria-selected={!bookmarksOpen} onClick={() => setBookmarksOpen(false)}>
                        批注 <span>{annotations.length}</span>
                    </button>
                    <button type="button" role="tab" aria-selected={bookmarksOpen} onClick={() => {
                        setBookmarksOpen(true);
                        onSelectAnnotation(null);
                    }}>
                        书签 <span>{bookmarks.length}</span>
                    </button>
                </div>
                <AnnotationToolbar annotations={annotations} bookmarksOpen={bookmarksOpen}
                                   filter={filter} filters={options} onFilterChange={value => {
                                       setFilter(value);
                                       if (selected && !matchesFilter(selected, value)) onSelectAnnotation(null);
                                   }}
                                   onAddBookmark={onAddBookmark} onAddNote={onAddNote}
                                   onImportAnnotations={onImportAnnotations}/>
            </div>
            <div className="annotation-scroll" role="tabpanel" aria-label={bookmarksOpen ? '书签列表' : '批注列表'}>
                {bookmarksOpen ? (
                    <div className="bookmark-list" role="list">
                        {bookmarks.length ? bookmarks.map(bookmark => (
                            <article key={bookmark.id ?? `${bookmark.page}-${bookmark.title}`} className="bookmark-card"
                                     role="listitem">
                                <button type="button" className="side-list-item bookmark-row"
                                        onClick={() => onJumpToPage(bookmark.page)}>
                                    <BookMarked size={14}/>
                                    <span className="bookmark-row-copy">
                                        <strong>{bookmark.title}</strong>
                                        <span>第 {bookmark.page} 页</span>
                                    </span>
                                </button>
                                <BookmarkActions bookmark={bookmark} onDelete={onDeleteBookmark} onRename={onRenameBookmark}/>
                            </article>
                        )) : <p className="muted-copy">暂无书签。点击上方加号收藏当前页。</p>}
                    </div>
                ) : (
                    <AnnotationList annotations={filtered} target={target} tags={tags}
                                    filterLabel={filter === 'all' ? undefined : options[filter]} onClearFilter={() => setFilter('all')}
                                    onSelectAnnotation={onSelectAnnotation}
                                    onJumpToPage={page => {if (page !== currentPage) onJumpToPage(page);}}
                                    onDeleteAnnotation={onDeleteAnnotation} onSaveNote={onSaveNote}
                                    onToggleTag={onToggleTag}/>
                )}
            </div>
        </section>
    );
}

import {ChevronUp, Copy, LocateFixed, Trash2} from 'lucide-react';
import {type CSSProperties, useLayoutEffect, useRef, useState} from 'react';
import type {AnnotationKey, AnnotationTarget, ReaderAnnotation} from '../../annotations/annotationModels';
import {TagPicker} from '../../tags/TagPicker';
import type {Tag} from '../../tags/tagModels';
import {needsDeleteConfirmation, useNoteDrafts} from './NoteDrafts';

export type AnnotationActions = {
    tags: Tag[];
    onSelectAnnotation(id: AnnotationKey | null): void;
    onJumpToPage(page: number): void;
    onDeleteAnnotation(id: AnnotationKey): void | Promise<void>;
    onSaveNote(annotation: ReaderAnnotation, text: string): void | Promise<void>;
    onToggleTag(annotation: ReaderAnnotation, tag: Tag, selected: boolean): void | Promise<void>;
};

type AnnotationDetailProps = AnnotationActions & {annotation: ReaderAnnotation; target: AnnotationTarget};

export function AnnotationDetail({
    annotation, target, tags, onSelectAnnotation, onJumpToPage, onDeleteAnnotation, onSaveNote, onToggleTag,
}: AnnotationDetailProps) {
    const drafts = useNoteDrafts();
    const draft = drafts.read(annotation);
    const text = draft?.text ?? annotation.text ?? '';
    const pending = annotation.id === null;
    const dirty = pending ? Boolean(text.trim()) : text !== (annotation.text ?? '');
    const note = annotation.type === 'note' || pending;
    const saveLabel = note ? '保存笔记' : '保存备注';
    const copyText = text || annotation.quote;
    const busy = Boolean(draft?.busy);
    const [confirmDelete, setConfirmDelete] = useState(false);
    const error = draft?.error;
    const [notice, setNotice] = useState('');
    const saveStatus = dirty ? '未保存' : pending ? '草稿' : note || annotation.text ? '已保存' : '';
    const status = busy ? '处理中…' : notice || saveStatus;
    const editor = useRef<HTMLTextAreaElement>(null);
    const detail = useRef<HTMLDivElement>(null);
    const label = annotation.type === 'note' ? (annotation.quote ? '笔记' : '页面笔记') : annotation.type === 'underline' ? '下划线' : '高亮';

    useLayoutEffect(() => {
        setConfirmDelete(false);
        detail.current?.scrollIntoView?.({block: 'nearest'});
        if (target.focusEditor !== false) editor.current?.focus({preventScroll: true});
    }, [target]);

    useLayoutEffect(() => {
        if (error || confirmDelete) detail.current?.lastElementChild?.scrollIntoView?.({block: 'nearest'});
    }, [error, confirmDelete]);

    // A multiline textarea grows with its content. Keep the save row in view
    // when typing at the bottom of a long annotation list.
    useLayoutEffect(() => {
        const element = detail.current;
        if (!element || typeof ResizeObserver === 'undefined') return;
        const resize = new ResizeObserver(() => {
            if (document.activeElement === editor.current) {
                element.lastElementChild?.scrollIntoView?.({block: 'nearest'});
            }
        });
        resize.observe(element);
        return () => resize.disconnect();
    }, []);

    function perform(operation: () => void | Promise<void>, failure: string) {
        setNotice('');
        return drafts.perform(annotation, operation, failure);
    }

    function save() {
        if (!dirty || busy || confirmDelete) return;
        void perform(async () => {
            await onSaveNote(annotation, text);
            drafts.change(annotation, undefined, text);
            setNotice('已保存');
        }, note ? '笔记保存失败，内容已保留，请重试。' : '备注保存失败，内容已保留，请重试。');
    }

    function remove() {
        void perform(async () => {
            await onDeleteAnnotation(target.id);
            drafts.change(annotation, undefined);
        }, '删除失败，请重试。');
    }

    function collapse() {
        if (pending && !text.trim() && !busy) drafts.change(annotation, undefined);
        onSelectAnnotation(null);
    }

    function locate() {
        onSelectAnnotation(target.id);
        onJumpToPage(annotation.page);
    }

    return (
        <div ref={detail} className="annotation-detail" tabIndex={-1} aria-busy={busy}
             style={{'--note-ink': annotation.color} as CSSProperties}>
            <div className="annotation-detail-heading">
                <span className="annotation-location">
                    第 {annotation.page} 页 · {label}
                </span>
                <button type="button" aria-label="定位原文" title="定位原文" onClick={locate}><LocateFixed size={15}/></button>
                <button type="button" aria-label="收起批注" title="收起批注" onClick={collapse}>
                    <ChevronUp size={16}/>
                </button>
            </div>
            {annotation.quote && <blockquote className="annotation-quote" tabIndex={0}>{annotation.quote}</blockquote>}
            <textarea ref={editor} className="annotation-note-field" aria-label={note ? 'Annotation note' : '标记备注'}
                      readOnly={pending && busy} value={text} placeholder={note ? '记下你的想法…' : '为这段原文添加备注…'} rows={3}
                      onChange={event => {
                          const value = event.target.value;
                          drafts.change(annotation, !busy && value === (annotation.text ?? '') ? undefined : value);
                          setNotice('');
                      }}
                      onKeyDown={event => {
                          if (event.nativeEvent.isComposing) return;
                          if ((event.metaKey || event.ctrlKey) && (event.key === 'Enter' || event.key.toLowerCase() === 's')) {
                              event.stopPropagation();
                              event.preventDefault();
                              save();
                          } else if (event.key === 'Escape') {
                              event.stopPropagation();
                              collapse();
                          }
                      }}/>
            {tags.length > 0 && <TagPicker tags={tags} selectedTagIds={annotation.tagIds ?? []} disabled={busy}
                                         onToggleTag={(tag, selected) => perform(() => onToggleTag(annotation, tag, selected),
                                             '标签更新失败，请重试。')}/>}
            {confirmDelete ? (
                <div className="annotation-confirm">
                    <span>{pending ? '放弃草稿？' : note ? `删除此${label}？` : '删除标记及其备注？'}</span>
                    <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}>取消</button>
                    <button type="button" className="danger-action" disabled={busy} onClick={remove}>
                        {pending ? '确认放弃' : '确认删除'}
                    </button>
                </div>
            ) : (
                <div className="annotation-actions">
                    <button type="button" title="复制文本" aria-label="复制文本" disabled={!copyText || busy}
                            onClick={() => void perform(async () => {
                                await navigator.clipboard.writeText(copyText ?? '');
                                setNotice('已复制');
                            }, '复制失败，请检查剪贴板权限。')}><Copy size={14}/></button>
                    <button type="button" title={pending ? '放弃草稿' : '删除批注'}
                            aria-label={pending ? '放弃草稿' : '删除批注'} disabled={busy}
                            onClick={() => {
                                if (needsDeleteConfirmation(annotation, draft?.text)) setConfirmDelete(true);
                                else if (pending) collapse();
                                else remove();
                            }}><Trash2 size={14}/></button>
                    <span role="status">{status}</span>
                    <button type="button" className="primary-action" title={`${saveLabel} (⌘ / Ctrl + Enter)`}
                            disabled={!dirty || busy} onClick={save}>{saveLabel}</button>
                </div>
            )}
            {error && <p className="annotation-error" role="alert">{error}</p>}
        </div>
    );
}

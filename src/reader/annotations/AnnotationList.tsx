import {NotebookPen, X} from 'lucide-react';
import {annotationKey, type AnnotationTarget, type ReaderAnnotation} from '../../annotations/annotationModels';
import {AnnotationDetail, type AnnotationActions} from './AnnotationDetail';
import {useNoteDrafts} from './NoteDrafts';

type AnnotationListProps = AnnotationActions & {
    annotations: ReaderAnnotation[];
    target: AnnotationTarget | null;
    filterLabel?: string;
    onClearFilter(): void;
};

const dateFormat = new Intl.DateTimeFormat('zh-CN', {month: 'short', day: 'numeric'});
const typeLabels = {note: '笔记', highlight: '高亮', underline: '下划线'};

export function AnnotationList({
    annotations, target, filterLabel, onClearFilter, ...actions
}: AnnotationListProps) {
    const drafts = useNoteDrafts();
    return (
        <>
            {filterLabel && <button type="button" className="annotation-clear-filter" onClick={onClearFilter}>
                <span>{filterLabel} · {annotations.length}</span>
                <X size={13} aria-hidden="true"/><span>清除筛选</span>
            </button>}
            {!annotations.length ? (
                <div className="annotation-empty">
                    <NotebookPen size={24} strokeWidth={1.5} aria-hidden="true"/>
                    {filterLabel ? <p>没有这类批注</p> : <>
                        <strong>还没有批注</strong>
                        <p>选中原文写笔记，或点击上方加号记录整页想法。</p>
                    </>}
                </div>
            ) : (
                <div className="annotation-list" role="list">
                    {annotations.map(annotation => {
                        const {id, page, quote, color, text, type, updatedAt} = annotation;
                        const draft = drafts.read(annotation)?.text;
                        const title = quote || text || (type === 'note' ? '页面笔记' : typeLabels[type]);
                        const labels = actions.tags.filter(tag => annotation.tagIds?.includes(tag.id)).map(tag => tag.name).join('、');
                        const key = annotationKey(annotation);
                        const selected = target && target.id === key;
                        return (
                            <article key={key} role="listitem"
                                     className={selected ? 'annotation-card selected' : 'annotation-card'}>
                                {selected ? (
                                    <AnnotationDetail annotation={annotation} target={target} {...actions}/>
                                ) : (
                                    <button type="button" className="annotation-card-main" onClick={() => {
                                        actions.onSelectAnnotation(key);
                                        actions.onJumpToPage(page);
                                    }}>
                                        <span className="color-dot" style={{backgroundColor: color}}/>
                                        <span className="annotation-card-copy">
                                            <strong>{title}</strong>
                                            {(draft || (quote && text)) && <span>{draft ?? text}</span>}
                                            <small>
                                                <span>第 {page} 页 · {typeLabels[type]}</span>
                                                {labels && <span className="annotation-tag-names" title={labels}>{labels}</span>}
                                                {id === null || draft !== undefined ? <em>未保存</em> :
                                                    <time dateTime={updatedAt}>{Number.isFinite(Date.parse(updatedAt))
                                                        ? dateFormat.format(new Date(updatedAt)) : ''}</time>}
                                            </small>
                                        </span>
                                    </button>
                                )}
                            </article>
                        );
                    })}
                </div>
            )}
        </>
    );
}

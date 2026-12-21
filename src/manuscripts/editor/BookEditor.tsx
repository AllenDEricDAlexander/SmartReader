import {forwardRef, useCallback, useImperativeHandle, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {EditorToolbar} from './EditorToolbar';
import {RichEditor} from './RichEditor';
import {SourceEditor} from './SourceEditor';
import {emptyFormat, type BookEditorHandle, type BookEditorProps, type EditorAdapter, type EditorFormat, type SavedImage} from './editorTypes';
import {isLocalImagePath, supportsRichEditing} from './markdownSupport';
import './bookEditor.css';

export type {BookEditorHandle, BookEditorProps} from './editorTypes';
export {supportsRichEditing} from './markdownSupport';

export const BookEditor = forwardRef<BookEditorHandle, BookEditorProps>(function BookEditor(props, ref) {
    const latest = useRef(props);
    latest.current = props;
    const adapter = useRef<EditorAdapter | null>(null);
    const markdown = useRef(props.initialMarkdown);
    const [ready, setReady] = useState(false);
    const [format, setFormat] = useState<EditorFormat>(emptyFormat);
    const [richFailed, setRichFailed] = useState(false);
    const [compatible] = useState(() => props.mode === 'source' || supportsRichEditing(props.initialMarkdown));
    const [savingImages, setSavingImages] = useState(0);
    const rich = props.mode === 'rich' && compatible && !richFailed;

    const onReady = useCallback((next: EditorAdapter) => {
        adapter.current = next;
        setReady(true);
    }, []);
    const onDispose = useCallback((previous: EditorAdapter) => {
        if (adapter.current !== previous) return;
        adapter.current = null;
        setReady(false);
        setFormat(emptyFormat);
    }, []);
    const onChange = useCallback((value: string) => {
        if (value === markdown.current) return;
        markdown.current = value;
        latest.current.onChange(value);
    }, []);
    const onFormat = useCallback((value: EditorFormat) => {
        setFormat(previous => previous.heading === value.heading && previous.link === value.link && previous.inTable === value.inTable &&
            previous.active.join() === value.active.join() ? previous : value);
    }, []);
    const onError = useCallback((message: string) => latest.current.onError(message), []);
    const saveImages = useCallback(async (files: File[]): Promise<SavedImage[]> => {
        const save = latest.current.onImage;
        setSavingImages(count => count + 1);
        try {
            const saved: SavedImage[] = [];
            for (const file of files) {
                if (!file.type.startsWith('image/')) { onError('请选择图片文件。'); continue; }
                try {
                    const url = await save(file);
                    if (!isLocalImagePath(url)) throw new Error('图片地址必须为相对路径。');
                    saved.push({url, name: file.name || '图片'});
                } catch (error) {
                    onError(`无法保存图片 ${file.name || ''}：${error instanceof Error ? error.message : String(error)}`);
                }
            }
            return saved;
        } finally {
            setSavingImages(count => Math.max(0, count - 1));
        }
    }, [onError]);
    useImperativeHandle(ref, () => ({
        getMarkdown: () => adapter.current?.getMarkdown() ?? markdown.current,
        focus: () => adapter.current?.focus(),
        scrollToHeading: index => adapter.current?.scrollToHeading(index),
        awaitPendingImages: async () => { await adapter.current?.awaitPendingImages(); },
    }), []);

    const Engine = rich ? RichEditor : SourceEditor;
    return <>
        {props.toolbar && createPortal(<EditorToolbar disabled={!ready || Boolean(props.readOnly)} busy={savingImages > 0}
            format={format} run={(action, value) => adapter.current?.format(action, value)}
            onImage={files => adapter.current?.insertImages(saveImages(files))}/>, props.toolbar)}
        <Engine initialMarkdown={markdown.current} readOnly={Boolean(props.readOnly)} onChange={onChange}
            onReady={onReady} onDispose={onDispose} onFormat={onFormat} onError={onError} saveImages={saveImages}
            resolveImage={url => latest.current.resolveImage(url)} onInitializationError={() => {
                setRichFailed(true);
                onError('可视化编辑器无法加载此章节，已切换到源码。');
            }}/>
    </>;
});

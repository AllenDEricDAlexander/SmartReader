import {useEffect, useRef} from 'react';
import {Editor, commandsCtx, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, parserCtx, preserveSourceCtx, rootCtx} from '@milkdown/kit/core';
import {commonmark, createCodeBlockCommand, imageSchema, removeLinkCommand, setLinkCommand, toggleBlockquoteCommand,
    toggleBulletListCommand, toggleEmphasisCommand, toggleInlineCodeCommand, toggleOrderedListCommand, toggleStrongCommand,
    turnIntoTextCommand, wrapInHeadingCommand} from '@milkdown/kit/preset/commonmark';
import {addColAfterCommand, addRowAfterCommand, getGfmFormat, gfm, insertTableCommand, taskCheckboxPlugin,
    toggleStrikethroughCommand, toggleTaskListCommand} from '@milkdown/kit/preset/gfm';
import {history, redoCommand, undoCommand} from '@milkdown/kit/plugin/history';
import {listener, listenerConfigCtx, listenerCtx} from '@milkdown/kit/plugin/listener';
import {Fragment, Slice, type Node as ProseNode} from '@milkdown/kit/prose/model';
import {Plugin} from '@milkdown/kit/prose/state';
import {deleteTable, isInTable} from '@milkdown/kit/prose/tables';
import type {EditorView, NodeView} from '@milkdown/kit/prose/view';
import {$prose} from '@milkdown/kit/utils';
import {Milkdown, MilkdownProvider, useEditor} from '@milkdown/react';
import type {EditorAdapter, EditorFormat, EngineProps, FormatAction} from './editorTypes';
import {isLocalImagePath, supportsRichEditing} from './markdownSupport';
import {validateDataImage} from '../render/bookMedia';
import '@milkdown/kit/prose/view/style/prosemirror.css';

// Never emit an image with its manuscript URL as a DOM src, including copy and drag serialization.
const safeImageSchema = imageSchema.extendSchema(previous => ctx => {
    const base = previous(ctx);
    return {
        ...base,
        toDOM: node => ['span', {'data-book-image': '', 'data-src': node.attrs.src, 'data-alt': node.attrs.alt,
            'data-title': node.attrs.title}, node.attrs.alt || '图片'],
        parseDOM: [{tag: 'span[data-book-image]', getAttrs: dom => ({
            src: (dom as HTMLElement).dataset.src ?? '', alt: (dom as HTMLElement).dataset.alt ?? '',
            title: (dom as HTMLElement).dataset.title ?? '',
        })}],
    };
});

function imageView(initial: ProseNode, resolve: (url: string) => Promise<string>): NodeView {
    const dom = document.createElement('span');
    dom.className = 'manuscript-image';
    dom.contentEditable = 'false';
    const image = document.createElement('img');
    const status = document.createElement('span');
    status.className = 'manuscript-image-status';
    dom.append(status);
    let request = 0;
    let current = initial;

    const showMessage = (message: string) => {
        image.remove();
        image.removeAttribute('src');
        status.hidden = false;
        status.textContent = message;
    };
    const load = (node: ProseNode) => {
        current = node;
        image.alt = node.attrs.alt || '图片';
        image.title = node.attrs.title;
        const id = ++request;
        const url = String(node.attrs.src);
        const display = (value: string) => {
            if (id !== request) return;
            const validated = validateDataImage(value);
            if (!validated) {
                showMessage(`${image.alt} · 无法显示图片`);
                return;
            }
            image.src = validated;
            dom.prepend(image);
            status.hidden = true;
        };
        if (/^data:/i.test(url)) {
            display(url);
            return;
        }
        if (!isLocalImagePath(url)) {
            showMessage(`${image.alt} · 外部图片未加载`);
            return;
        }
        showMessage(`${image.alt} · 加载中`);
        void resolve(url).then(display).catch(() => {
            if (id === request) showMessage(`${image.alt} · 无法加载图片`);
        });
    };
    image.addEventListener('error', () => showMessage(`${image.alt} · 无法显示图片`));
    load(initial);
    return {
        dom,
        update: node => {
            if (node.type !== current.type) return false;
            if (node.attrs.src !== current.attrs.src) load(node);
            else {
                image.alt = node.attrs.alt || '图片';
                image.title = node.attrs.title;
                current = node;
            }
            return true;
        },
        ignoreMutation: () => true,
        destroy: () => { request++; image.removeAttribute('src'); },
    };
}

function richFormat(editor: Editor, view: EditorView, action: FormatAction, value?: string | number): void {
    if (!view.editable) return;
    editor.action(ctx => {
        const commands = ctx.get(commandsCtx);
        switch (action) {
            case 'heading': commands.call(wrapInHeadingCommand.key, Number(value)); break;
            case 'bold': commands.call(toggleStrongCommand.key); break;
            case 'italic': commands.call(toggleEmphasisCommand.key); break;
            case 'strike': commands.call(toggleStrikethroughCommand.key); break;
            case 'inlineCode': commands.call(toggleInlineCodeCommand.key); break;
            case 'codeBlock':
                if (getGfmFormat(ctx).block === 'code_block') commands.call(turnIntoTextCommand.key);
                else commands.call(createCodeBlockCommand.key);
                break;
            case 'quote': commands.call(toggleBlockquoteCommand.key); break;
            case 'bullet': commands.call(toggleBulletListCommand.key); break;
            case 'ordered': commands.call(toggleOrderedListCommand.key); break;
            case 'task': commands.call(toggleTaskListCommand.key); break;
            case 'link': commands.call(setLinkCommand.key, {href: String(value)}); break;
            case 'removeLink': commands.call(removeLinkCommand.key); break;
            case 'table': commands.call(insertTableCommand.key, {row: 3, col: 2}); break;
            case 'tableRow': commands.call(addRowAfterCommand.key); break;
            case 'tableColumn': commands.call(addColAfterCommand.key); break;
            case 'deleteTable': deleteTable(view.state, transaction => view.dispatch(transaction)); break;
            case 'undo': commands.call(undoCommand.key); break;
            case 'redo': commands.call(redoCommand.key); break;
        }
    });
    view.focus();
}

function readFormat(editor: Editor, view: EditorView): EditorFormat {
    const format = editor.action(ctx => getGfmFormat(ctx, view.state));
    const active: FormatAction[] = [];
    if (format.strong) active.push('bold');
    if (format.emphasis) active.push('italic');
    if (format.strikethrough) active.push('strike');
    if (format.inlineCode) active.push('inlineCode');
    if (format.block === 'code_block') active.push('codeBlock');
    if (format.blockquote) active.push('quote');
    if (format.list) active.push(format.list);
    if (format.link) active.push('link');
    return {active, heading: format.headingLevel ?? 0, link: format.link?.href, inTable: isInTable(view.state)};
}

function RichEditorSurface(props: EngineProps) {
    const latest = useRef(props);
    latest.current = props;
    const currentView = useRef<EditorView | null>(null);
    useEditor(root => {
        let alive = true;
        let adapter: EditorAdapter | undefined;
        let lastMarkdown = latest.current.initialMarkdown;
        const insertions = new Set<{position: number}>();
        const uploads = new Set<Promise<void>>();
        const trackInsertions = $prose(() => new Plugin({state: {
            init: () => null,
            apply: transaction => {
                if (transaction.docChanged) insertions.forEach(insertion => {
                    insertion.position = transaction.mapping.map(insertion.position, 1);
                });
                return null;
            },
        }}));
        const editor = Editor.make().config(ctx => {
            ctx.set(rootCtx, root);
            ctx.set(defaultValueCtx, lastMarkdown);
            ctx.set(preserveSourceCtx, true);
            ctx.set(listenerConfigCtx, {debounce: 0});
            ctx.update(editorViewOptionsCtx, options => ({
                ...options,
                editable: () => !latest.current.readOnly,
                attributes: {'aria-label': '书稿正文', 'aria-multiline': 'true', spellcheck: 'false'},
                nodeViews: {image: node => imageView(node, url => latest.current.resolveImage(url))},
                handleDOMEvents: {
                    paste: (view, event) => {
                        if (!view.editable || !event.clipboardData) return false;
                        event.preventDefault();
                        const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
                        if (files.length) {
                            adapter?.insertImages(latest.current.saveImages(files));
                            return true;
                        }
                        const text = event.clipboardData.getData('text/plain');
                        if (!text) return true;
                        if (view.state.selection.$from.parent.type.spec.code) {
                            view.dispatch(view.state.tr.insertText(text));
                            return true;
                        }
                        if (!supportsRichEditing(text)) {
                            latest.current.onError('剪贴板包含特殊 Markdown 结构，请在源码模式粘贴。');
                            return true;
                        }
                        try {
                            const parsed = ctx.get(parserCtx)(text);
                            if (parsed) view.dispatch(view.state.tr.replaceSelection(Slice.maxOpen(parsed.content)).scrollIntoView());
                        } catch {
                            latest.current.onError('无法粘贴此内容，请尝试源码模式。');
                        }
                        return true;
                    },
                    drop: (view, event) => {
                        if (!view.editable) return false;
                        const files = Array.from(event.dataTransfer?.files ?? []).filter(file => file.type.startsWith('image/'));
                        if (files.length) {
                            event.preventDefault();
                            adapter?.insertImages(latest.current.saveImages(files));
                            return true;
                        }
                        // The editor may internally move selected nodes, but external HTML must never be interpreted.
                        if (!view.dragging) { event.preventDefault(); return true; }
                        return false;
                    },
                    click: (_view, event) => {
                        if (event.target instanceof Element && event.target.closest('a')) event.preventDefault();
                        return false;
                    },
                },
            }));
            ctx.get(listenerCtx)
                .markdownUpdated((_ctx, value) => {
                    if (!alive || value === lastMarkdown) return;
                    lastMarkdown = value;
                    latest.current.onChange(value);
                })
                .stateUpdated(() => {
                    const view = currentView.current;
                    if (alive && view) latest.current.onFormat(readFormat(editor, view));
                })
                .mounted(() => {
                    if (!alive) return;
                    const view = ctx.get(editorViewCtx);
                    currentView.current = view;
                    adapter = {
                        getMarkdown: () => {
                            ctx.get(listenerCtx).flush();
                            return lastMarkdown;
                        },
                        focus: () => view.focus(),
                        awaitPendingImages: async () => { while (uploads.size) await Promise.all(uploads); },
                        scrollToHeading: index => view.dom.querySelectorAll('h1,h2,h3,h4,h5,h6')[index]?.scrollIntoView({block: 'start'}),
                        format: (action, value) => richFormat(editor, view, action, value),
                        insertImages: images => {
                            const insertion = {position: view.state.selection.to};
                            insertions.add(insertion);
                            const pending = images.then(saved => {
                                if (!alive || view.isDestroyed || !saved.length) return;
                                const imageType = view.state.schema.nodes.image;
                                const nodes = saved.map(({url, name}) => imageType.create({src: url, alt: name.replace(/\.[^.]+$/, ''), title: ''}));
                                view.dispatch(view.state.tr.insert(insertion.position, Fragment.fromArray(nodes)).scrollIntoView());
                            }).catch(() => { /* The host reports file persistence errors. */ })
                                .finally(() => { insertions.delete(insertion); uploads.delete(pending); });
                            uploads.add(pending);
                        },
                    };
                    latest.current.onReady(adapter);
                    latest.current.onFormat(readFormat(editor, view));
                });
        }).use(commonmark).use(gfm).use(safeImageSchema).use(taskCheckboxPlugin).use(history).use(listener).use(trackInsertions);
        return {
            create: () => editor.create().catch(error => {
                if (alive) latest.current.onInitializationError(error);
                throw error;
            }),
            destroy: () => {
                alive = false;
                insertions.clear();
                if (adapter) latest.current.onDispose(adapter);
                currentView.current = null;
                return editor.destroy();
            },
        };
    }, []);
    useEffect(() => {
        const view = currentView.current;
        view?.setProps({editable: () => !latest.current.readOnly});
    }, [props.readOnly]);
    return <div className="manuscript-rich-editor"><Milkdown /></div>;
}

export function RichEditor(props: EngineProps) {
    return <MilkdownProvider><RichEditorSurface {...props} /></MilkdownProvider>;
}

import {useLayoutEffect, useRef, useState} from 'react';
import {basicSetup} from 'codemirror';
import {undo, redo} from '@codemirror/commands';
import {markdown} from '@codemirror/lang-markdown';
import {HighlightStyle, syntaxHighlighting} from '@codemirror/language';
import {Compartment, EditorState, EditorSelection} from '@codemirror/state';
import {EditorView, keymap} from '@codemirror/view';
import {tags} from '@lezer/highlight';
import type {EditorAdapter, EngineProps, FormatAction, SavedImage} from './editorTypes';
import {headingOffsets, markdownImage} from './markdownSupport';

const highlight = HighlightStyle.define([
    {tag: [tags.heading, tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6], color: 'var(--sr-primary)', fontWeight: '700'},
    {tag: [tags.link, tags.url], color: 'var(--sr-primary)'},
    {tag: [tags.processingInstruction, tags.meta, tags.comment], color: 'var(--sr-text-muted)'},
    {tag: tags.quote, color: 'var(--sr-text-secondary)', fontStyle: 'italic'},
    {tag: tags.strong, fontWeight: '700'},
    {tag: tags.emphasis, fontStyle: 'italic'},
    {tag: tags.strikethrough, textDecoration: 'line-through'},
    {tag: [tags.monospace, tags.string, tags.atom, tags.number], color: 'var(--sr-primary-text)'},
]);

function replaceSelection(view: EditorView, before: string, after: string, emptyText = '') {
    const {from, to} = view.state.selection.main;
    const selected = view.state.sliceDoc(from, to);
    const outsideFrom = from - before.length;
    const outsideTo = to + after.length;
    if (selected && outsideFrom >= 0 && outsideTo <= view.state.doc.length &&
        view.state.sliceDoc(outsideFrom, from) === before && view.state.sliceDoc(to, outsideTo) === after) {
        view.dispatch({changes: {from: outsideFrom, to: outsideTo, insert: selected},
            selection: EditorSelection.single(outsideFrom, outsideFrom + selected.length), userEvent: 'input.format'});
        return;
    }
    if (selected && selected.startsWith(before) && selected.endsWith(after) && selected.length >= before.length + after.length) {
        const text = selected.slice(before.length, selected.length - after.length);
        view.dispatch({changes: {from, to, insert: text}, selection: EditorSelection.single(from, from + text.length), userEvent: 'input.format'});
        return;
    }
    const text = selected || emptyText;
    const start = from + before.length;
    view.dispatch({changes: {from, to, insert: before + text + after},
        selection: EditorSelection.single(start, start + text.length), userEvent: 'input.format'});
}

function formatLines(view: EditorView, prefix: string, matchPrefix: RegExp, toggle: boolean) {
    const {from, to} = view.state.selection.main;
    const start = view.state.doc.lineAt(from).from;
    const end = view.state.doc.lineAt(to > from && view.state.doc.lineAt(to).from === to ? to - 1 : to).to;
    const lines = view.state.sliceDoc(start, end).split('\n');
    const remove = toggle && lines.every(line => prefix === '1. ' ? /^\d+[.)]\s+/.test(line) : line.startsWith(prefix));
    let position = start;
    const changes = lines.map((line, index) => {
        const current = line.match(matchPrefix)?.[0] ?? '';
        const next = remove ? '' : prefix === '1. ' ? `${index + 1}. ` : prefix;
        const change = {from: position, to: position + current.length, insert: next};
        position += line.length + 1;
        return change;
    });
    view.dispatch({changes, userEvent: 'input.format'});
}

function applySourceFormat(view: EditorView, action: FormatAction, value?: string | number): void {
    if (view.state.readOnly) return;
    const listPrefix = /^\s*(?:[-+*](?:\s+\[[ xX]\])?|\d+[.)])\s+/;
    switch (action) {
        case 'heading': {
            const level = typeof value === 'number' ? value : 1;
            formatLines(view, level ? '#'.repeat(level) + ' ' : '', /^ {0,3}#{1,6}\s+/, false);
            break;
        }
        case 'bold': replaceSelection(view, '**', '**'); break;
        case 'italic': replaceSelection(view, '*', '*'); break;
        case 'strike': replaceSelection(view, '~~', '~~'); break;
        case 'inlineCode': replaceSelection(view, '`', '`'); break;
        case 'codeBlock': replaceSelection(view, '\n```\n', '\n```\n'); break;
        case 'quote': formatLines(view, '> ', /^\s*>\s?/, true); break;
        case 'bullet': formatLines(view, '- ', listPrefix, true); break;
        case 'ordered': formatLines(view, '1. ', listPrefix, true); break;
        case 'task': formatLines(view, '- [ ] ', listPrefix, true); break;
        case 'link': replaceSelection(view, '[', `](<${String(value).replace(/[<>]/g, encodeURIComponent)}>)`, '链接'); break;
        case 'table': replaceSelection(view, '\n| 列 1 | 列 2 |\n| --- | --- |\n| ', ' |  |\n', ''); break;
        case 'undo': undo(view); break;
        case 'redo': redo(view); break;
        default: break;
    }
    view.focus();
}

export function SourceEditor(props: EngineProps) {
    const container = useRef<HTMLDivElement>(null);
    const currentView = useRef<EditorView | null>(null);
    const [readOnlyConfig] = useState(() => new Compartment());
    const latest = useRef(props);
    latest.current = props;

    useLayoutEffect(() => {
        if (!container.current) return;
        let disposed = false;
        const insertions = new Set<{position: number}>();
        const uploads = new Set<Promise<void>>();
        let lastMarkdown = latest.current.initialMarkdown;
        const pasteImage = (event: ClipboardEvent) => {
            const files = Array.from(event.clipboardData?.files ?? []).filter(file => file.type.startsWith('image/'));
            if (!files.length || latest.current.readOnly) return false;
            event.preventDefault();
            adapter.insertImages(latest.current.saveImages(files));
            return true;
        };
        const view = new EditorView({
            parent: container.current,
            state: EditorState.create({
                doc: lastMarkdown,
                extensions: [
                    keymap.of([
                        {key: 'Mod-b', run: view => { applySourceFormat(view, 'bold'); return true; }},
                        {key: 'Mod-i', run: view => { applySourceFormat(view, 'italic'); return true; }},
                    ]),
                    basicSetup, markdown(), syntaxHighlighting(highlight), EditorView.lineWrapping,
                    readOnlyConfig.of([EditorState.readOnly.of(latest.current.readOnly), EditorView.editable.of(!latest.current.readOnly)]),
                    EditorView.contentAttributes.of({'aria-label': 'Markdown 源码', spellcheck: 'false'}),
                    EditorView.domEventHandlers({paste: pasteImage}),
                    EditorView.updateListener.of(update => {
                        if (!update.docChanged) return;
                        insertions.forEach(insertion => {
                            insertion.position = update.changes.mapPos(insertion.position, 1);
                        });
                        const value = update.state.doc.toString();
                        if (value === lastMarkdown) return;
                        lastMarkdown = value;
                        latest.current.onChange(value);
                    }),
                ],
            }),
        });
        currentView.current = view;
        const adapter: EditorAdapter = {
            getMarkdown: () => lastMarkdown,
            focus: () => view.focus(),
            awaitPendingImages: async () => { while (uploads.size) await Promise.all(uploads); },
            scrollToHeading: index => {
                const offset = headingOffsets(view.state.doc.toString())[index];
                if (offset !== undefined) view.dispatch({effects: EditorView.scrollIntoView(offset, {y: 'start', yMargin: 12})});
            },
            format: (action, value) => applySourceFormat(view, action, value),
            insertImages: (images: Promise<SavedImage[]>) => {
                const insertion = {position: view.state.selection.main.to};
                insertions.add(insertion);
                const pending = images.then(saved => {
                    if (disposed || !saved.length) return;
                    const text = saved.map(({url, name}) => markdownImage(url, name)).join('\n\n');
                    const from = insertion.position;
                    view.dispatch({changes: {from, insert: text}, userEvent: 'input.paste'});
                }).catch(() => {
                    // The host reports file persistence errors.
                }).finally(() => { insertions.delete(insertion); uploads.delete(pending); });
                uploads.add(pending);
            },
        };
        latest.current.onReady(adapter);
        return () => {
            disposed = true;
            insertions.clear();
            latest.current.onDispose(adapter);
            currentView.current = null;
            view.destroy();
        };
    }, [readOnlyConfig]);
    useLayoutEffect(() => {
        currentView.current?.dispatch({effects: readOnlyConfig.reconfigure([
            EditorState.readOnly.of(props.readOnly), EditorView.editable.of(!props.readOnly),
        ])});
    }, [props.readOnly, readOnlyConfig]);

    return <div ref={container} className="manuscript-source-editor" />;
}

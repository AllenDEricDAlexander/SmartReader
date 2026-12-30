import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import {type ComponentProps, useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {paperFixture} from '../library/libraryUiTestUtils';
import {MAX_PDF_BYTES} from '../library/libraryService';
import {ComparePaperPicker} from './ComparePaperPicker';

type PickerProps = ComponentProps<typeof ComparePaperPicker>;

function props(overrides: Partial<PickerProps> = {}): PickerProps {
    return {
        papers: [paperFixture('first', '认知研究'), paperFixture('second', '教育研究')],
        currentId: 'first', otherId: 'second', onSelect: vi.fn(), onSelectFile: vi.fn(), onClose: vi.fn(), ...overrides,
    };
}

function search(value: string) {
    fireEvent.change(screen.getByRole('searchbox', {name: '搜索对比文献'}), {target: {value}});
}

function choose(title: string) {
    return screen.getByRole('button', {name: `选择 ${title}`});
}

function list() {
    return screen.getByRole('table', {name: '对比文献列表'});
}

function fileInput() {
    return screen.getByLabelText('选择本地对照 PDF') as HTMLInputElement;
}

function pickFile(file: File) {
    fireEvent.change(fileInput(), {target: {files: [file]}});
}

function localPdf(name: string) {
    return new File(['%PDF-1.7'], name, {type: 'application/pdf'});
}

function delayedPdf(name: string) {
    let complete!: (bytes: ArrayBuffer) => void;
    const pending = new Promise<ArrayBuffer>(resolve => { complete = resolve; });
    const file = localPdf(name);
    const header = new Blob();
    vi.spyOn(header, 'arrayBuffer').mockReturnValue(pending);
    vi.spyOn(file, 'slice').mockReturnValue(header);
    return {
        file, resolve: async () => {
            const bytes = await new Blob(['%PDF-1.7']).arrayBuffer();
            await act(async () => complete(bytes));
        },
    };
}

describe('ComparePaperPicker', () => {
    it('opens with search focus, ranks open papers first and permits selecting the main paper for comparison', () => {
        const input = props({openIds: ['second']});
        render(<ComparePaperPicker {...input}/>);
        const dialog = screen.getByRole('dialog', {name: '选择对照文献'});
        expect(within(dialog).getByRole('searchbox', {name: '搜索对比文献'})).toHaveFocus();
        const rows = within(list()).getAllByRole('row');
        expect(within(rows[0]).getByRole('button', {name: '选择 教育研究'})).toBeEnabled();
        expect(within(rows[0]).getByText('当前阅读')).toBeInTheDocument();
        expect(within(rows[0]).getByText('可对照本篇不同页')).toBeInTheDocument();
        expect(within(rows[0]).queryByText('已打开')).not.toBeInTheDocument();
        expect(within(rows[1]).getByText('已选对照')).toBeInTheDocument();
        expect(within(dialog).queryByRole('button', {name: /清空/})).not.toBeInTheDocument();

        fireEvent.click(choose('教育研究'));
        expect(input.onSelect).toHaveBeenCalledExactlyOnceWith('second');
        expect(input.onClose).not.toHaveBeenCalled();
        expect(dialog).toBeInTheDocument();
        fireEvent.click(rows[1]);
        expect(input.onSelect).toHaveBeenLastCalledWith('first');
        expect(input.onClose).not.toHaveBeenCalled();
    });

    it('filters the title, file name, author, journal, year and DOI without searching private full text', () => {
        const primary = paperFixture('alpha-file', '神经网络分析');
        primary.metadata.authors = ['张三', 'Researcher Watson'];
        primary.metadata.journal = '科学研究';
        primary.metadata.year = '2024';
        primary.metadata.doi = '10.5678/NEURO';
        const input = props({papers: [primary, paperFixture('beta-file', '另一篇论文')]});
        render(<ComparePaperPicker {...input}/>);
        for (const term of ['神经网络', 'alpha-file.pdf', 'Watson', '科学研究', '2024', '10.5678/neuro', '张三 2024']) {
            search(term);
            expect(choose('神经网络分析')).toBeInTheDocument();
            expect(screen.queryByRole('button', {name: '选择 另一篇论文'})).not.toBeInTheDocument();
        }
        search('Unique synapse evidence.');
        expect(screen.getByRole('status')).toHaveTextContent('未找到匹配的文献');
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: '打开本地 PDF'})).toBeEnabled();
        search('');
        expect(choose('另一篇论文')).toBeInTheDocument();
    });

    it('uses shared pagination for a large library, bounds rendered rows and resets the current page on search', () => {
        const papers = Array.from({length: 53}, (_, index) => paperFixture(`paper-${index + 1}`, `论文 ${index + 1}`));
        render(<ComparePaperPicker {...props({papers, currentId: '', otherId: '', openIds: ['paper-53']})}/>);
        expect(within(list()).getAllByRole('row')).toHaveLength(10);
        expect(within(within(list()).getAllByRole('row')[0]).getByRole('button', {name: '选择 论文 53'})).toBeInTheDocument();
        expect(screen.getByText('共 53 条记录')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: '下一页'}));
        expect(screen.getByRole('button', {name: '第 2 页'})).toHaveAttribute('aria-current', 'page');
        expect(screen.queryByRole('button', {name: '选择 论文 53'})).not.toBeInTheDocument();
        fireEvent.change(screen.getByRole('combobox', {name: '每页条数'}), {target: {value: '50'}});
        expect(within(list()).getAllByRole('row')).toHaveLength(50);
        fireEvent.click(screen.getByRole('button', {name: '最后一页'}));
        expect(within(list()).getAllByRole('row')).toHaveLength(3);
        search('论文');
        expect(screen.getByRole('button', {name: '第 1 页'})).toHaveAttribute('aria-current', 'page');
        expect(within(list()).getAllByRole('row')).toHaveLength(50);
        search('paper-34.pdf');
        expect(within(list()).getAllByRole('row')).toHaveLength(1);
        expect(choose('论文 34')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '下一页'})).toBeDisabled();
    });

    it('removes inaccessible papers immediately and returns focus to search if a focused row is removed', () => {
        const input = props();
        const {rerender} = render(<ComparePaperPicker {...input}/>);
        const row = choose('认知研究');
        row.focus();
        expect(row).toHaveFocus();
        rerender(<ComparePaperPicker {...input} papers={[input.papers[1]]}/>);
        expect(screen.queryByRole('button', {name: '选择 认知研究'})).not.toBeInTheDocument();
        expect(screen.getByRole('searchbox', {name: '搜索对比文献'})).toHaveFocus();
        expect(choose('教育研究')).toBeInTheDocument();
        rerender(<ComparePaperPicker {...input} papers={[]}/>);
        expect(screen.getByRole('status')).toHaveTextContent('暂无可访问的文献');
        expect(screen.queryByRole('table')).not.toBeInTheDocument();
        expect(input.onSelect).not.toHaveBeenCalled();
    });

    it('preserves focus cycling, leaves IME escape in the search field and restores focus on dismissal', () => {
        const onSelect = vi.fn();
        function Host() {
            const [open, setOpen] = useState(false);
            return <>
                <button type="button" onClick={() => setOpen(true)}>打开选篇</button>
                {open && <ComparePaperPicker {...props({onSelect, onClose: () => setOpen(false)})}/>}
            </>;
        }
        render(<Host/>);
        const trigger = screen.getByRole('button', {name: '打开选篇'});
        trigger.focus();
        fireEvent.click(trigger);
        const dialog = screen.getByRole('dialog', {name: '选择对照文献'});
        const input = within(dialog).getByRole('searchbox', {name: '搜索对比文献'});
        const close = within(dialog).getByRole('button', {name: '关闭选择对照文献'});
        const pageSize = within(dialog).getByRole('combobox', {name: '每页条数'});
        expect(input).toHaveFocus();
        fireEvent.keyDown(input, {key: 'Escape', isComposing: true});
        fireEvent.keyDown(input, {key: 'Escape', keyCode: 229});
        expect(dialog).toBeInTheDocument();
        expect(input).toHaveFocus();
        pageSize.focus();
        fireEvent.keyDown(pageSize, {key: 'Tab'});
        expect(close).toHaveFocus();
        fireEvent.keyDown(close, {key: 'Tab', shiftKey: true});
        expect(pageSize).toHaveFocus();
        const paper = choose('教育研究');
        paper.focus();
        expect(paper).toHaveFocus();
        fireEvent.click(paper, {detail: 0});
        expect(onSelect).toHaveBeenCalledExactlyOnceWith('second');
        fireEvent.keyDown(paper, {key: 'Escape'});
        expect(dialog).not.toBeInTheDocument();
        expect(trigger).toHaveFocus();
    });

    it('does not forward modal keyboard shortcuts to the workbench or register global preference listeners', () => {
        const onKeyDown = vi.fn();
        window.addEventListener('keydown', onKeyDown);
        const register = vi.spyOn(window, 'addEventListener');
        try {
            render(<ComparePaperPicker {...props()}/>);
            const input = screen.getByRole('searchbox', {name: '搜索对比文献'});
            fireEvent.keyDown(input, {key: 'Tab', ctrlKey: true});
            fireEvent.keyDown(input, {key: 'Escape', isComposing: true});
            const close = screen.getByRole('button', {name: '关闭选择对照文献'});
            fireEvent.keyDown(close, {key: 'w', metaKey: true});
            expect(onKeyDown).not.toHaveBeenCalled();
            const registeredEvents = register.mock.calls.map(([event]) => String(event));
            expect(registeredEvents).not.toContain('storage');
            expect(registeredEvents).not.toContain('smartreader:book-list-columns-changed');
        } finally {
            register.mockRestore();
            window.removeEventListener('keydown', onKeyDown);
        }
    });

    it('offers a local PDF in an empty library and passes the original file after reading only the first 1 KiB', async () => {
        const input = props({papers: []});
        render(<ComparePaperPicker {...input}/>);
        const open = screen.getByRole('button', {name: '打开本地 PDF'});
        expect(open).toBeEnabled();
        const click = vi.spyOn(fileInput(), 'click');
        fireEvent.click(open);
        expect(click).toHaveBeenCalledOnce();
        const dialog = screen.getByRole('dialog', {name: '选择对照文献'});
        open.focus();
        fireEvent.keyDown(open, {key: 'Tab'});
        expect(within(dialog).getByRole('button', {name: '关闭选择对照文献'})).toHaveFocus();

        const file = new File([new Uint8Array(1019), '%PDF-1.7'], 'local.PDF');
        const slice = vi.spyOn(file, 'slice');
        const read = vi.spyOn(file, 'arrayBuffer');
        pickFile(file);
        await waitFor(() => expect(input.onSelectFile).toHaveBeenCalledExactlyOnceWith(file));
        expect(slice).toHaveBeenCalledExactlyOnceWith(0, 1024);
        expect(read).not.toHaveBeenCalled();
        expect(input.onSelect).not.toHaveBeenCalled();
        expect(input.onClose).not.toHaveBeenCalled();
    });

    it('rejects an unsupported type, empty or oversized file and a missing PDF signature, then permits retry', async () => {
        const input = props();
        render(<ComparePaperPicker {...input}/>);
        const oversized = localPdf('too-large.pdf');
        Object.defineProperty(oversized, 'size', {value: MAX_PDF_BYTES + 1});
        const invalidFiles = [new File(['%PDF-1.7'], 'wrong.txt', {type: 'text/plain'}), new File([], 'empty.pdf'), oversized];
        for (const file of invalidFiles) {
            const slice = vi.spyOn(file, 'slice');
            pickFile(file);
            expect(screen.getByRole('alert')).toHaveTextContent('请选择非空且不超过 128 MB 的 PDF 文件');
            expect(slice).not.toHaveBeenCalled();
        }
        pickFile(new File([new Uint8Array(1024), '%PDF-1.7'], 'invalid.pdf'));
        expect(await screen.findByRole('alert')).toHaveTextContent('不是有效的 PDF');
        expect(input.onSelectFile).not.toHaveBeenCalled();
        expect(screen.getByRole('button', {name: '打开本地 PDF'})).toBeEnabled();
        const valid = localPdf('retry.pdf');
        pickFile(valid);
        await waitFor(() => expect(input.onSelectFile).toHaveBeenCalledExactlyOnceWith(valid));
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('reports a read failure safely and allows a later valid selection', async () => {
        const input = props();
        render(<ComparePaperPicker {...input}/>);
        const file = localPdf('read-failure.pdf');
        const header = new Blob();
        vi.spyOn(header, 'arrayBuffer').mockRejectedValue(new Error('synthetic private path'));
        vi.spyOn(file, 'slice').mockReturnValue(header);
        pickFile(file);
        const alert = await screen.findByRole('alert');
        expect(alert).toHaveTextContent('无法读取所选 PDF');
        expect(alert).not.toHaveTextContent('synthetic private path');
        expect(input.onSelectFile).not.toHaveBeenCalled();
        const valid = localPdf('retry.pdf');
        pickFile(valid);
        await waitFor(() => expect(input.onSelectFile).toHaveBeenCalledExactlyOnceWith(valid));
    });

    it('only accepts the newest file when an earlier signature check resolves late', async () => {
        const input = props();
        render(<ComparePaperPicker {...input}/>);
        const delayed = delayedPdf('previous.pdf');
        pickFile(delayed.file);
        expect(screen.getByText('正在检查 PDF 文件…')).toBeInTheDocument();
        const newest = localPdf('newest.pdf');
        pickFile(newest);
        await waitFor(() => expect(input.onSelectFile).toHaveBeenCalledExactlyOnceWith(newest));
        await delayed.resolve();
        expect(input.onSelectFile).toHaveBeenCalledExactlyOnceWith(newest);
    });

    it('ignores a delayed check when switching to library selection, cancelling, changing the main document or unmounting', async () => {
        const input = props();
        const view = render(<ComparePaperPicker {...input}/>);
        const pending = delayedPdf('before-library.pdf');
        pickFile(pending.file);
        fireEvent.click(choose('教育研究'));
        await pending.resolve();
        expect(input.onSelect).toHaveBeenCalledExactlyOnceWith('second');
        expect(input.onSelectFile).not.toHaveBeenCalled();

        const reopening = delayedPdf('before-reopen.pdf');
        pickFile(reopening.file);
        fireEvent.click(screen.getByRole('button', {name: '打开本地 PDF'}));
        // The newly opened native chooser is cancelled; the previous check
        // must not select its file just because no new change event arrived.
        await reopening.resolve();
        expect(input.onSelectFile).not.toHaveBeenCalled();

        const closing = delayedPdf('before-close.pdf');
        pickFile(closing.file);
        fireEvent.keyDown(screen.getByRole('searchbox', {name: '搜索对比文献'}), {key: 'Escape'});
        await closing.resolve();
        expect(input.onClose).toHaveBeenCalledOnce();
        expect(input.onSelectFile).not.toHaveBeenCalled();

        const changing = delayedPdf('before-change.pdf');
        pickFile(changing.file);
        view.rerender(<ComparePaperPicker {...input} otherId="another-main"/>);
        await changing.resolve();
        expect(input.onSelectFile).not.toHaveBeenCalled();
        expect(screen.queryByText('正在检查 PDF 文件…')).not.toBeInTheDocument();

        const unmounting = delayedPdf('before-unmount.pdf');
        pickFile(unmounting.file);
        view.unmount();
        await unmounting.resolve();
        expect(input.onSelectFile).not.toHaveBeenCalled();
    });
});

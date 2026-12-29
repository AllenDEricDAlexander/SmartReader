import {FileDown} from 'lucide-react';

type ReaderEmptyStateProps = {
    onOpenPdf(): void | Promise<void>;
};

export function ReaderEmptyState({onOpenPdf}: ReaderEmptyStateProps) {
    return (
        <section className="reader-empty" aria-label="阅读器空状态">
            <FileDown size={28}/>
            <h2>打开 PDF 开始阅读</h2>
            <p>可从首页选择文献、拖入 PDF 文件，或直接从本地打开。</p>
            <button type="button" onClick={onOpenPdf}>
                打开本地 PDF
            </button>
        </section>
    );
}

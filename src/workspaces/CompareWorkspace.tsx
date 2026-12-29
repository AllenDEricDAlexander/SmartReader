import {Columns2, X} from 'lucide-react';
import type {PersistedDocument} from '../persistence/persistenceApi';
import {BookList} from '../components/book-list/BookList';
import {documentBookItem} from '../components/book-list/bookListAdapters';

type CompareWorkspaceProps = {
    recentDocuments: PersistedDocument[];
    onClose(): void;
    onOpenDocument(document: PersistedDocument): void | Promise<void>;
};

export function CompareWorkspace({
                                     recentDocuments,
                                     onClose,
                                     onOpenDocument,
                                 }: CompareWorkspaceProps) {
    return (
        <section className="tool-workspace" aria-label="对比阅读工作区">
            <header className="workspace-header">
                <h1>对比阅读</h1>
                <button type="button" aria-label="返回首页" onClick={onClose}>
                    <X size={14}/>
                </button>
            </header>
            <div className="tool-workspace-content">
                <section className="tool-panel">
                    <div className="panel-title">
                        <Columns2 size={18}/>
                        <h2>从最近文件打开阅读</h2>
                    </div>
                    <p className="muted-copy">导入本地文献库后可启用左右双栏独立缩放对比；在浏览器壳中可直接打开最近 PDF。</p>
                    <DocumentPickList documents={recentDocuments} onOpenDocument={onOpenDocument}/>
                </section>
            </div>
        </section>
    );
}

function DocumentPickList({
                              documents,
                              onOpenDocument,
                          }: {
    documents: PersistedDocument[];
    onOpenDocument(document: PersistedDocument): void | Promise<void>;
}) {
    if (documents.length === 0) {
        return <p className="muted-copy">暂无最近文件。先打开 PDF 后可从这里选择。</p>;
    }

    return <BookList compact showHeader={false} label="选择对比文献"
                     items={documents.slice(0, 8).map((document) => ({
                         ...documentBookItem(document),
                         subtitle: document.path ?? '浏览器选择的本地文件'
                     }))}
                     columns={['name', 'progress', 'page']} rowOpens
                     openDisabled={(item) => item.source.missing || !item.source.path}
                     onOpen={(item) => void onOpenDocument(item.source)}/>;
}

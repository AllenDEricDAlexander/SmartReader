import type {ReactNode} from 'react';

type ReaderWorkspaceProps = {
    toolbar: ReactNode;
    outlineDrawer: ReactNode;
    leftPanel: ReactNode;
    viewer: ReactNode;
    documentInfoDrawer: ReactNode;
    aiDrawer?: ReactNode;
    statusBar: ReactNode;
};

export function ReaderWorkspace({
                                    toolbar,
                                    outlineDrawer,
                                    leftPanel,
                                    viewer,
                                    documentInfoDrawer,
                                    aiDrawer,
                                    statusBar,
                                }: ReaderWorkspaceProps) {
    return (
        <section className="reader-workspace" aria-label="阅读工作区">
            {toolbar}
            <div className="reader-body">
                {outlineDrawer}
                {leftPanel}
                <section className="viewer-pane">{viewer}</section>
                {documentInfoDrawer}
                {aiDrawer}
            </div>
            {statusBar}
        </section>
    );
}

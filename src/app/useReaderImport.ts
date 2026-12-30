import {type Dispatch, type DragEvent, type SetStateAction, useCallback, useRef, useState} from 'react';
import type {HomeSidebarPage} from '../home/HomeSidebar';
import {errorMessage, type LibraryService} from '../library/libraryService';
import {hasDroppedDirectory, readDroppedPdfs} from '../platform/dropZone';
import type {TauriBridge} from '../platform/tauriBridge';

type ReaderImportInput = {
    bridge: TauriBridge;
    library?: LibraryService;
    openDesktopPath(path: string): Promise<void>;
    handleDrop(event: DragEvent<HTMLElement>): Promise<void>;
    setAppError(message: string): void;
    setHomeSidebarPage: Dispatch<SetStateAction<HomeSidebarPage>>;
};

/** Dialog and drop entry points share a single import in flight. Read and
 * index files sequentially so large PDFs do not accumulate in memory. */
export function useReaderImport({bridge, library, openDesktopPath, handleDrop, setAppError, setHomeSidebarPage}: ReaderImportInput) {
    const [importing, setImporting] = useState(false);
    const [importProgress, setImportProgress] = useState('');
    const importingRef = useRef(false);
    const homeDropPendingRef = useRef(false);
    const importPdfs = useCallback(async (folderId?: string, chooseDirectory = false, droppedFiles?: Array<string | File>) => {
        if (!library || importingRef.current) return [];
        const importedIds: string[] = [];
        importingRef.current = true;
        setImporting(true);
        setImportProgress(droppedFiles ? '正在准备导入 PDF…' : '请选择要导入的 PDF…');
        try {
            const paths = droppedFiles ?? (chooseDirectory ? await bridge.selectNativePdfFolder?.() : await bridge.selectNativePdfPaths?.());
            let imported = 0;
            const failures: string[] = [];
            if (paths) {
                for (let index = 0; index < paths.length; index += 1) {
                    setImportProgress(`正在导入并建立索引 ${index + 1} / ${paths.length}`);
                    try {
                        const source = paths[index];
                        const opened = typeof source === 'string' ? await bridge.readDesktopPdf(source)
                            : {bytes: new Uint8Array(await source.arrayBuffer()), source: {name: source.name}};
                        const paper = await library.importPdf(opened.bytes, opened.source.name, {
                            folderId, ...('path' in opened.source ? {sourcePath: opened.source.path} : {}),
                        });
                        importedIds.push(paper.id);
                        imported += 1;
                    } catch (error) {
                        failures.push(errorMessage(error));
                    }
                }
            } else {
                const opened = await bridge.openNativePdf();
                if (opened) {
                    const paper = await library.importPdf(opened.bytes, opened.source.name, {
                        folderId,
                        sourcePath: opened.source.path
                    });
                    importedIds.push(paper.id);
                    imported = 1;
                }
            }
            setImportProgress(imported ? `已导入 ${imported} 份 PDF，相同内容会自动合并。${failures.length ? ` ${failures.length} 份失败。` : ''}`
                : droppedFiles?.length === 0 ? '拖入的文件夹中没有 PDF。'
                    : chooseDirectory && paths?.length === 0 ? '所选文件夹没有 PDF，或已取消选择。' : '未导入文件。');
            if (failures.length) setAppError(`部分文件导入失败：${[...new Set(failures)].join('；')}`);
            if (imported) setHomeSidebarPage(page => page === 'home' ? 'myDocuments' : page);
        } catch (error) {
            setAppError(errorMessage(error));
            setImportProgress('导入失败，可重新选择文件。');
        } finally {
            importingRef.current = false;
            setImporting(false);
        }
        return [...new Set(importedIds)];
    }, [bridge, library, setAppError, setHomeSidebarPage]);

    const handleHomeDrop = useCallback(async (event: DragEvent<HTMLElement>) => {
        event.preventDefault();
        event.stopPropagation();
        if (importingRef.current || homeDropPendingRef.current) return;
        homeDropPendingRef.current = true;
        try {
            if (!hasDroppedDirectory(event.dataTransfer)) {
                await handleDrop(event);
                return;
            }
            if (!library) throw new Error('文件夹批量导入仅在桌面客户端可用。');
            const {files} = await readDroppedPdfs(event.dataTransfer);
            if (!files.length) throw new Error('拖入的文件夹中没有 PDF。');
            await importPdfs(undefined, false, files);
        } catch (error) {
            setAppError(errorMessage(error));
        } finally {
            homeDropPendingRef.current = false;
        }
    }, [handleDrop, importPdfs, library, setAppError]);

    const handleHomePathDrop = useCallback(async (paths: string[]) => {
        if (importingRef.current || homeDropPendingRef.current) return;
        homeDropPendingRef.current = true;
        try {
            if (!bridge.resolveDroppedPdfPaths) throw new Error('当前环境无法读取拖入的文件或文件夹。');
            const resolved = await bridge.resolveDroppedPdfPaths(paths);
            if (!resolved.pdfPaths.length) throw new Error(resolved.hasDirectories ? '拖入的文件夹中没有 PDF。' : '仅支持 PDF 文件或文件夹');
            if (resolved.hasDirectories) {
                if (!library) throw new Error('文件夹批量导入仅在桌面客户端可用。');
                await importPdfs(undefined, false, resolved.pdfPaths);
            } else {
                for (const path of resolved.pdfPaths) {
                    try {
                        await openDesktopPath(path);
                    } catch (error) {
                        setAppError(errorMessage(error));
                    }
                }
            }
        } catch (error) {
            setAppError(errorMessage(error));
        } finally {
            homeDropPendingRef.current = false;
        }
    }, [bridge, importPdfs, openDesktopPath, library, setAppError]);

    const isImportInProgress = useCallback(() => importingRef.current || homeDropPendingRef.current, []);

    return {importing, importProgress, importPdfs, handleHomeDrop, handleHomePathDrop, isImportInProgress};
}

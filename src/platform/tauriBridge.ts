import {invoke as tauriInvoke} from '@tauri-apps/api/core';
import {open as tauriOpen} from '@tauri-apps/plugin-dialog';
import {createDesktopPdfReader, type DesktopPdfInvoke, type OpenedDesktopPdf} from './desktopPdfReader';
import {isTauriRuntimeAvailable} from './tauriRuntime';

type OpenDialog = typeof tauriOpen;
export {toPdfBytes, type OpenedDesktopPdf} from './desktopPdfReader';

export type DroppedPdfPaths = {
    pdfPaths: string[];
    hasDirectories: boolean;
};

export type TauriBridge = {
    canOpenNativePdf?(): boolean;
    openNativePdf(): Promise<OpenedDesktopPdf | null>;
    readDesktopPdf(path: string): Promise<OpenedDesktopPdf>;
    selectNativePdfPaths?(): Promise<string[]>;
    selectNativePdfFolder?(): Promise<string[]>;
    resolveDroppedPdfPaths?(paths: string[]): Promise<DroppedPdfPaths>;
    setWindowBackgroundColor?(color: string, theme?: 'light' | 'dark'): Promise<void>;
    showWindow?(): Promise<void>;
    revealFile?(path: string): Promise<void>;
};

export function createTauriBridge(
    dependencies: {
        open?: OpenDialog;
        invoke?: DesktopPdfInvoke;
    } = {},
): TauriBridge {
    const open = dependencies.open ?? tauriOpen;
    const invoke = dependencies.invoke ?? tauriInvoke;
    const readDesktopPdf = createDesktopPdfReader(invoke, !dependencies.invoke);
    const hasInjectedDependencies = Boolean(dependencies.open && dependencies.invoke);
    let backgroundUpdates: Promise<void> = Promise.resolve();

    return {
        canOpenNativePdf() {
            return hasInjectedDependencies || isTauriRuntimeAvailable();
        },
        async openNativePdf() {
            const selected = await open({
                multiple: false,
                filters: [{name: 'PDF', extensions: ['pdf']}],
            });

            if (!selected || Array.isArray(selected)) {
                return null;
            }

            return readDesktopPdf(selected);
        },
        readDesktopPdf(path) {
            return readDesktopPdf(path);
        },
        async selectNativePdfPaths() {
            const selected = await open({multiple: true, filters: [{name: 'PDF', extensions: ['pdf']}]});
            return selected ? (Array.isArray(selected) ? selected : [selected]) : [];
        },
        async selectNativePdfFolder() {
            const selected = await open({directory: true, multiple: false});
            if (!selected || Array.isArray(selected)) return [];
            return invoke<string[]>('list_desktop_pdfs', {directory: selected});
        },
        resolveDroppedPdfPaths(paths) {
            return invoke<DroppedPdfPaths>('resolve_dropped_pdf_paths', {paths});
        },
        setWindowBackgroundColor(color, theme) {
            if (!dependencies.invoke && !isTauriRuntimeAvailable()) {
                return Promise.resolve();
            }

            const update = backgroundUpdates.then(() => invoke<void>('set_window_background_color', {color, ...(theme ? {theme} : {})}));
            backgroundUpdates = update.catch(() => undefined);
            return update;
        },
        showWindow() {
            return dependencies.invoke || isTauriRuntimeAvailable()
                ? invoke<void>('show_main_window') : Promise.resolve();
        },
        revealFile(path) {
            if (!dependencies.invoke && !isTauriRuntimeAvailable()) {
                return Promise.reject(new Error('请在桌面客户端中定位本地文件。'));
            }
            return invoke<void>('reveal_desktop_file', {path});
        },
    };
}

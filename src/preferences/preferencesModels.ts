import type {CommandId} from '../commands/commandRegistry';

export type DefaultZoomMode = 'actual-size' | 'fit-width' | 'fit-page';
export type SessionRestoreScope = 'active' | 'all';
export type ReaderTheme = 'light' | 'dark' | 'eye-care';
export type HomeRecentViewMode = 'list' | 'cards';

export type ReaderPreferences = {
    theme: ReaderTheme;
    homeWelcomeEnabled: boolean;
    homeQuickTipsEnabled: boolean;
    homeDesktopIntegrationEnabled: boolean;
    homeZoom: number;
    homeRecentViewMode: HomeRecentViewMode;
    checkUpdatesOnStartup: boolean;
    sessionRestoreEnabled: boolean;
    restoreScope: SessionRestoreScope;
    defaultZoomMode: DefaultZoomMode;
    shortcuts: Record<CommandId, string | null>;
};

export type PartialReaderPreferences = Partial<
    Omit<ReaderPreferences, 'shortcuts'> & {
    shortcuts: Partial<Record<CommandId, string | null>>;
}
>;

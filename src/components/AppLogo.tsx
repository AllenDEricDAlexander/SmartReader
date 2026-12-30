import logoUrl from '../../src-tauri/icons/128x128@2x.png';

/** Shared with the HTML icon so the webview only decodes one small brand asset. */
export function AppLogo({size}: {size: number}) {
    return <img className="app-logo" src={logoUrl} width={size} height={size} alt=""/>;
}

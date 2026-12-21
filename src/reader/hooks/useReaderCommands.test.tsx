import {fireEvent, renderHook} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {defaultReaderPreferences} from '../../preferences/preferencesStore';
import {ViewerController} from '../../viewer/viewerController';
import {useReaderCommands} from './useReaderCommands';

describe('reader tab shortcuts', () => {
    it('allows tab commands in manuscripts without sending editing or IME keys to the PDF reader', () => {
        const props = {
            activeSession: null, activeViewerController: new ViewerController(), writing: true,
            addBookmarkForActivePage: vi.fn(), addPageNote: vi.fn(), closeActiveTab: vi.fn(),
            focusSearchInput: vi.fn(), openGlobalSearch: vi.fn(), openPdf: vi.fn(),
            selectNextSession: vi.fn(), selectPreviousSession: vi.fn(), setPreferencesOpen: vi.fn(),
            setSidebarOpen: vi.fn(), shortcuts: {...defaultReaderPreferences.shortcuts,
                'find.open': 'Meta+F', 'tab.close': 'Meta+W'},
            stepHistoryBack: vi.fn(), stepHistoryForward: vi.fn(),
        };
        renderHook(() => useReaderCommands(props));
        fireEvent.keyDown(window, {key:'f', metaKey:true});
        fireEvent.keyDown(window, {key:'w', metaKey:true, isComposing:true});
        expect(props.focusSearchInput).not.toHaveBeenCalled();
        expect(props.closeActiveTab).not.toHaveBeenCalled();
        fireEvent.keyDown(window, {key:'w', metaKey:true});
        expect(props.closeActiveTab).toHaveBeenCalledOnce();
    });

    it('runs the default reverse-tab shortcut and respects an overridden shortcut', () => {
        const previous = vi.fn();
        const props = {
            activeSession: null, activeViewerController: new ViewerController(),
            addBookmarkForActivePage: vi.fn(), addPageNote: vi.fn(), closeActiveTab: vi.fn(),
            focusSearchInput: vi.fn(), openGlobalSearch: vi.fn(), openPdf: vi.fn(),
            selectNextSession: vi.fn(), selectPreviousSession: previous, setPreferencesOpen: vi.fn(),
            setSidebarOpen: vi.fn(), shortcuts: defaultReaderPreferences.shortcuts,
            stepHistoryBack: vi.fn(), stepHistoryForward: vi.fn(),
        };
        const {rerender} = renderHook((input) => useReaderCommands(input), {initialProps: props});
        fireEvent.keyDown(window, {key: 'Tab', ctrlKey: true, shiftKey: true});
        expect(previous).toHaveBeenCalledOnce();
        rerender({...props, shortcuts: {...props.shortcuts, 'tab.previous': 'Meta+P'}});
        fireEvent.keyDown(window, {key: 'Tab', ctrlKey: true, shiftKey: true});
        expect(previous).toHaveBeenCalledOnce();
        fireEvent.keyDown(window, {key: 'p', metaKey: true});
        expect(previous).toHaveBeenCalledTimes(2);
    });
});

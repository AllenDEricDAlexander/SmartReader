import {fireEvent, render, screen, within} from '@testing-library/react';
import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {CommandRegistry, defaultShortcuts} from '../commands/commandRegistry';
import {defaultReaderPreferences} from '../preferences/preferencesStore';
import {ShortcutSettings} from './ShortcutSettings';

function renderShortcuts() {
    const registry = new CommandRegistry();
    registry.register({id: 'file.open', label: 'Open File', shortcut: defaultShortcuts.openFile, run: vi.fn()});
    registry.register({
        id: 'global.search.open',
        label: 'Global Search',
        shortcut: defaultShortcuts.globalSearch,
        run: vi.fn()
    });
    const onChange = vi.fn();

    function Harness() {
        const [preferences, setPreferences] = useState(defaultReaderPreferences);
        return <ShortcutSettings commandRegistry={registry} preferences={preferences} onChange={(next) => {
            onChange(next);
            setPreferences(next);
        }}/>;
    }

    render(<Harness/>);
    return {onChange};
}

describe('ShortcutSettings', () => {
    it('reports conflicts with the default previous-tab alias in the current draft', () => {
        const registry = new CommandRegistry();
        registry.register({
            id: 'tab.previous',
            label: 'Previous Tab',
            shortcut: defaultShortcuts.previousTab,
            run: vi.fn()
        });
        registry.register({id: 'file.open', label: 'Open File', shortcut: 'Meta+O', run: vi.fn()});
        const preferences = {
            ...defaultReaderPreferences,
            shortcuts: {...defaultReaderPreferences.shortcuts, 'file.open': 'Control+Shift+Tab'}
        };
        const {rerender} = render(<ShortcutSettings commandRegistry={registry} preferences={preferences}
                                                    onChange={vi.fn()}/>);
        expect(screen.getByRole('status')).toHaveTextContent('Control+Shift+Tab: Previous Tab、Open File');
        expect(screen.getByText('1 处冲突')).toBeInTheDocument();
        expect(screen.getAllByText('冲突')).toHaveLength(2);
        rerender(<ShortcutSettings commandRegistry={registry} preferences={{
            ...preferences,
            shortcuts: {...preferences.shortcuts, 'tab.previous': 'Meta+P'}
        }} onChange={vi.fn()}/>);
        expect(screen.getByText('当前没有快捷键冲突。')).toBeInTheDocument();
    });

    it('reports conflicts with the default global-search alias', () => {
        const registry = new CommandRegistry();
        registry.register({
            id: 'global.search.open',
            label: 'Global Search',
            shortcut: defaultShortcuts.globalSearch,
            run: vi.fn()
        });
        registry.register({id: 'file.open', label: 'Open File', shortcut: 'Meta+O', run: vi.fn()});
        const preferences = {
            ...defaultReaderPreferences,
            shortcuts: {...defaultReaderPreferences.shortcuts, 'file.open': 'Control+K'}
        };
        render(<ShortcutSettings commandRegistry={registry} preferences={preferences} onChange={vi.fn()}/>);
        expect(screen.getByRole('status')).toHaveTextContent('Control+K: Global Search、Open File');
    });

    it('filters commands by name, ID and displayed or alternate binding', () => {
        renderShortcuts();
        const search = screen.getByRole('searchbox', {name: '搜索快捷键'});
        const open = screen.getByRole('button', {name: '录制 Open File'});
        const globalSearch = screen.getByRole('button', {name: '录制 Global Search'});
        expect(within(open).getByText('⌘').tagName).toBe('KBD');
        expect(within(open).getByText('O').tagName).toBe('KBD');

        for (const query of ['打开文件', 'OPEN FILE', 'file.open', '⌘O', 'cmd + o']) {
            fireEvent.change(search, {target: {value: query}});
            expect(screen.getByRole('button', {name: '录制 Open File'})).toBeInTheDocument();
            expect(globalSearch).not.toBeInTheDocument();
        }
        fireEvent.change(search, {target: {value: 'Ctrl+K'}});
        expect(screen.getByRole('button', {name: '录制 Global Search'})).toBeInTheDocument();
        expect(open).not.toBeInTheDocument();
        fireEvent.change(search, {target: {value: 'no-matches'}});
        expect(screen.getByRole('status')).toHaveTextContent('未找到匹配的快捷键。');
        fireEvent.change(search, {target: {value: ''}});
        expect(screen.getByRole('button', {name: '录制 Open File'})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: '录制 Global Search'})).toBeInTheDocument();
    });

    it('records a chord from the pencil without dispatching it as a workspace shortcut', () => {
        const {onChange} = renderShortcuts();
        const handleGlobalKeyDown = vi.fn();
        window.addEventListener('keydown', handleGlobalKeyDown);
        try {
            const record = screen.getByRole('button', {name: '录制 Open File'});
            fireEvent.click(screen.getByRole('button', {name: '编辑 Open File'}));
            expect(record).toHaveFocus();
            expect(record).toHaveAttribute('aria-pressed', 'true');
            fireEvent.keyDown(record, {key: 'Control', ctrlKey: true});
            expect(onChange).not.toHaveBeenCalled();

            expect(fireEvent.keyDown(record, {key: 's', ctrlKey: true})).toBe(false);
            fireEvent.keyDown(record, {key: 's', ctrlKey: true, repeat: true});
            expect(handleGlobalKeyDown).not.toHaveBeenCalled();
            expect(onChange).toHaveBeenCalledOnce();
            expect(onChange).toHaveBeenCalledWith({
                ...defaultReaderPreferences,
                shortcuts: {...defaultReaderPreferences.shortcuts, 'file.open': 'Control+S'},
            });
            expect(record).toHaveAttribute('aria-pressed', 'false');
            expect(within(record).getByText('Ctrl')).toBeInTheDocument();
        } finally {
            window.removeEventListener('keydown', handleGlobalKeyDown);
        }
    });

    it('cancels and clears recording, then restores the command default from edit mode', () => {
        const {onChange} = renderShortcuts();
        const record = screen.getByRole('button', {name: '录制 Open File'});
        fireEvent.click(record);
        fireEvent.keyDown(record, {key: 'Escape'});
        expect(record).toHaveAttribute('aria-pressed', 'false');
        expect(onChange).not.toHaveBeenCalled();
        expect(within(record).getByText('O')).toBeInTheDocument();

        fireEvent.click(record);
        expect(fireEvent.keyDown(record, {key: 'Tab'})).toBe(true);
        fireEvent.blur(record);
        expect(record).toHaveAttribute('aria-pressed', 'false');
        expect(onChange).not.toHaveBeenCalled();

        fireEvent.click(record);
        fireEvent.keyDown(record, {key: 'Backspace'});
        expect(record).toHaveTextContent('未设置');
        expect(onChange.mock.lastCall?.[0].shortcuts['file.open']).toBeNull();

        fireEvent.click(screen.getByRole('checkbox', {name: '手动输入'}));
        fireEvent.click(screen.getByRole('button', {name: '恢复 Open File 默认快捷键'}));
        expect(screen.getByLabelText('Open File shortcut')).toHaveValue('Meta+O');
        fireEvent.click(screen.getByRole('button', {name: '清除 Open File'}));
        expect(screen.getByLabelText('Open File shortcut')).toHaveValue('');
    });
});

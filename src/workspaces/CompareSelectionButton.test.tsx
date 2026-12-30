import {fireEvent, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {renderApp} from '../test/renderApp';
import {CompareSelectionButton} from './CompareSelectionButton';

describe('CompareSelectionButton', () => {
    const lookup = new Map([['first', 'paper-1'], ['second', 'paper-2'], ['alias', 'paper-1']]);
    const getPaperId = (key: string) => lookup.get(key);

    it('exposes a button for two accessible papers in selection order', () => {
        const onCompare = vi.fn();
        renderApp(<CompareSelectionButton selectedKeys={new Set(['second', 'first'])}
                                          getPaperId={getPaperId} onCompare={onCompare}/>);

        const button = screen.getByRole('button', {name: '对比所选'});
        expect(button).toHaveAttribute('title', '按勾选顺序左右对比');
        expect(button).toBeEnabled();
        fireEvent.click(button);
        expect(onCompare).toHaveBeenCalledExactlyOnceWith(['paper-2', 'paper-1']);
    });

    it.each([
        {label: 'empty', keys: []},
        {label: 'one item', keys: ['first']},
        {label: 'three items', keys: ['first', 'second', 'alias']},
        {label: 'unavailable paper', keys: ['first', 'missing']},
        {label: 'duplicate paper ID', keys: ['first', 'alias']},
    ])('does not offer comparison for $label', ({keys}) => {
        const onCompare = vi.fn();
        renderApp(<CompareSelectionButton selectedKeys={new Set(keys)}
                                          getPaperId={getPaperId} onCompare={onCompare}/>);
        expect(screen.queryByRole('button', {name: '对比所选'})).not.toBeInTheDocument();
        expect(onCompare).not.toHaveBeenCalled();
    });

    it('does not render without a comparison callback', () => {
        renderApp(<CompareSelectionButton selectedKeys={new Set(['first', 'second'])}
                                          getPaperId={getPaperId}/>);
        expect(screen.queryByRole('button', {name: '对比所选'})).not.toBeInTheDocument();
    });

    it('disables the action during other active operations and rechecks access on activation', () => {
        const onCompare = vi.fn();
        const papers = new Map(lookup);
        const props = {
            selectedKeys: new Set(['first', 'second']),
            getPaperId: (key: string) => papers.get(key),
            onCompare,
        };
        const {rerender} = renderApp(<CompareSelectionButton {...props} disabled/>);

        let button = screen.getByRole('button', {name: '对比所选'});
        expect(button).toBeDisabled();
        fireEvent.click(button);
        expect(onCompare).not.toHaveBeenCalled();

        rerender(<CompareSelectionButton {...props}/>);
        button = screen.getByRole('button', {name: '对比所选'});
        papers.delete('second');
        fireEvent.click(button);
        expect(onCompare).not.toHaveBeenCalled();

        rerender(<CompareSelectionButton {...props}/>);
        expect(screen.queryByRole('button', {name: '对比所选'})).not.toBeInTheDocument();
    });
});

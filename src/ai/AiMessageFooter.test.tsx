import {act, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {AiMessageFooter} from './AiMessageFooter';

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('AiMessageFooter', () => {
    it('shows available usage during streaming without allowing a partial answer to be copied', () => {
        render(<AiMessageFooter streaming text="Partial answer" usage={{
            promptTokens: 1200, completionTokens: 200, totalTokens: 1400,
        }}/>);
        expect(screen.getByRole('group', {name: /合计 1,400 Token/})).toBeInTheDocument();
        expect(screen.queryByRole('button', {name: '复制回答'})).not.toBeInTheDocument();
    });

    it('copies the full answer and resets the feedback after a short delay', async () => {
        vi.useFakeTimers();
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', {clipboard: {writeText}});
        render(<AiMessageFooter text="完整回答 [S1]"/>);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', {name: '复制回答'}));
        });
        expect(writeText).toHaveBeenCalledExactlyOnceWith('完整回答 [S1]');
        expect(screen.getByRole('button', {name: '已复制'})).toBeInTheDocument();
        act(() => vi.advanceTimersByTime(2500));
        expect(screen.getByRole('button', {name: '复制回答'})).toBeInTheDocument();
    });

    it('allows retrying when the clipboard rejects a write', async () => {
        const writeText = vi.fn().mockRejectedValueOnce(new Error('Denied')).mockResolvedValueOnce(undefined);
        vi.stubGlobal('navigator', {clipboard: {writeText}});
        render(<AiMessageFooter text="完整回答"/>);
        fireEvent.click(screen.getByRole('button', {name: '复制回答'}));
        const retry = await screen.findByRole('button', {name: '复制失败，重试'});
        fireEvent.click(retry);
        expect(await screen.findByRole('button', {name: '已复制'})).toBeInTheDocument();
    });
});

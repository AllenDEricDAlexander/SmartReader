import {act, fireEvent, render, screen} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {createThinkingTimer, ThinkingBlock} from './ThinkingBlock';

afterEach(() => vi.useRealTimers());

describe('ThinkingBlock', () => {
    it('opens during reasoning, updates elapsed time, and closes when the duration freezes', () => {
        vi.useFakeTimers();
        const startTime = Date.now();
        const {rerender} = render(<ThinkingBlock reasoning="逐段检查 PDF 摘录" isThinking
                                                 thinkingStartedAt={startTime}/>);
        const thinking = screen.getByText('正在思考… 0.0s').closest('details')!;
        expect(thinking.open).toBe(true);
        act(() => vi.advanceTimersByTime(2400));
        expect(screen.getByText('正在思考… 2.4s')).toBeInTheDocument();

        rerender(<ThinkingBlock reasoning="逐段检查 PDF 摘录" thinkingDurationMs={2500}/>);
        expect(thinking.open).toBe(false);
        act(() => vi.advanceTimersByTime(3000));
        expect(screen.getByText('已思考 2.5s')).toBeInTheDocument();
        fireEvent.click(screen.getByText('已思考 2.5s'));
        expect(thinking.open).toBe(true);
    });

    it('retains a manual expansion through completion and supports legacy reasoning without a duration', () => {
        const {rerender} = render(<ThinkingBlock reasoning="展开查看" isThinking/>);
        const summary = screen.getByText(/正在思考/);
        const thinking = summary.closest('details')!;
        fireEvent.click(summary);
        expect(thinking.open).toBe(false);
        fireEvent.click(summary);
        expect(thinking.open).toBe(true);
        rerender(<ThinkingBlock reasoning="展开查看" thinkingDurationMs={1000}/>);
        expect(thinking.open).toBe(true);

        render(<ThinkingBlock reasoning="旧记录"/>);
        expect(screen.getByText('模型思考过程').closest('details')!.open).toBe(false);
    });

    it('does not start timing reasoning received after the answer has already begun', () => {
        const timer = createThinkingTimer();
        timer.finish();
        timer.start();
        expect(timer.startedAt).toBeUndefined();
        expect(timer.durationMs).toBeUndefined();
    });
});

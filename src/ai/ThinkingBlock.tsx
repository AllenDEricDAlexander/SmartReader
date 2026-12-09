import {ChevronRight, LoaderCircle} from 'lucide-react';
import {useEffect, useState} from 'react';
import './aiMessageMeta.css';

export {createThinkingTimer} from './thinkingTiming';

type ThinkingBlockProps = {
    reasoning: string;
    isThinking?: boolean;
    thinkingStartedAt?: number;
    thinkingDurationMs?: number;
};

function formatSeconds(ms: number): string {
    return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

export function ThinkingBlock({
                                  reasoning,
                                  isThinking = false,
                                  thinkingStartedAt,
                                  thinkingDurationMs
                              }: ThinkingBlockProps) {
    const [manualOpen, setManualOpen] = useState<boolean | null>(null);
    const [elapsed, setElapsed] = useState<number>();
    const hasReasoning = Boolean(reasoning);

    useEffect(() => {
        if (!isThinking || !hasReasoning) return;
        const startedAt = thinkingStartedAt ?? Date.now();
        const tick = () => setElapsed(Math.max(0, Date.now() - startedAt));
        tick();
        const interval = window.setInterval(tick, 100);
        return () => window.clearInterval(interval);
    }, [hasReasoning, isThinking, thinkingStartedAt]);

    if (!hasReasoning) return null;
    const label = isThinking ? `正在思考… ${formatSeconds(elapsed ?? 0)}`
        : thinkingDurationMs === undefined ? '模型思考过程' : `已思考 ${formatSeconds(thinkingDurationMs)}`;

    return (
        <details className="ai-thinking-block" open={manualOpen ?? isThinking} aria-live="off">
            <summary className="ai-thinking-summary" onClick={(event) => {
                event.preventDefault();
                const details = event.currentTarget.parentElement as HTMLDetailsElement;
                setManualOpen(!details.open);
            }}>
                {isThinking ? <LoaderCircle size={13} aria-hidden="true" className="ai-thinking-spinner"/>
                    : <ChevronRight size={13} aria-hidden="true" className="ai-thinking-chevron"/>}
                {label}
            </summary>
            <div className="ai-thinking-content">{reasoning}</div>
        </details>
    );
}

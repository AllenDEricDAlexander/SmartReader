import {useLayoutEffect, useRef} from 'react';
import type {ViewerActions} from '../viewer/viewerController';

export type PageControl = {
    page: number;
    pageCount: number | null;
    ready: boolean;
    controller: ViewerActions;
};

type PendingJump = {toFirst: boolean; page: number};

// Keep the offset in document order, independent of which pane is on the left.
// PDF.js reports jumps and user scrolls through the same pagechanging event.
export function useLinkedPages(first: PageControl, second: PageControl, offset: number | null) {
    const last = useRef<[number, number] | null>(null);
    const pending = useRef<PendingJump | null>(null);
    const ready = first.ready && second.ready;

    useLayoutEffect(() => {
        const before = last.current;
        last.current = ready ? [first.page, second.page] : null;
        if (!ready || offset === null || !before) {
            pending.current = null;
            return;
        }
        const firstMoved = first.page !== before[0];
        const secondMoved = second.page !== before[1];
        let toFirst = secondMoved;
        const request = pending.current;
        if (request) {
            // Allow one jump in flight. Once it arrives, catch up to the newest
            // source page instead of sending an older position back to the user.
            if (!(request.toFirst ? firstMoved : secondMoved)) return;
            const reported = request.toFirst ? first.page : second.page;
            toFirst = reported === request.page ? request.toFirst : !request.toFirst;
            pending.current = null;
        } else if (firstMoved === secondMoved) {
            return;
        }
        const peer = toFirst ? first : second;
        const target = toFirst ? second.page - offset : first.page + offset;
        const page = Math.max(1, Math.min(target, peer.pageCount ?? 1));
        if (page === peer.page) return;
        pending.current = {toFirst, page};
        peer.controller.jumpToPage(page);
    }, [first.controller, first.page, first.pageCount, second.controller, second.page, second.pageCount, offset, ready]);

    return ready;
}

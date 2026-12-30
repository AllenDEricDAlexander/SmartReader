import {expect, it, vi} from 'vitest';
import {createDebouncedFlush} from './debounce';

it('discards a cancelled payload even on explicit flush and remains reusable', async () => {
    const write = vi.fn(async (_key: string) => undefined);
    const queue = createDebouncedFlush(write, 500);
    queue.schedule('revoked');
    queue.cancel();
    await queue.flushNow();
    expect(write).not.toHaveBeenCalled();
    queue.schedule('current');
    await queue.flushNow();
    await queue.flushNow();
    expect(write.mock.calls).toEqual([['current']]);
});

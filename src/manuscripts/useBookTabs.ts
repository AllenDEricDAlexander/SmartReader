import {useEffect, useState} from 'react';
import {useStableCallback} from '../reader/hooks/useStableCallback';
import type {AppWorkspace} from '../app/appTypes';
import type {BookSession} from './bookSession';
import {registerBookWriter} from './bookLifetime';
import {rememberBook} from './recentBooks';

export function useBookTabs(workspace: AppWorkspace, activate: () => void, showShelf: () => void) {
    const [tabs, setTabs] = useState<BookSession[]>([]);
    const [selected, setSelected] = useState<string>();
    const current = tabs.find(tab => tab.id === selected);
    const select = useStableCallback((session: BookSession) => {
        setSelected(session.id);
        rememberBook(session, true);
        activate();
    });
    const open = useStableCallback((session: BookSession) => {
        const existing = tabs.find(tab => tab.id === session.id);
        if (!existing) setTabs(list => list.some(tab => tab.id === session.id) ? list : [...list, session]);
        select(existing ?? session);
    });
    const close = useStableCallback(async (session: BookSession) => {
        try {
            await session.finish();
            remove(session);
        } catch {
            select(session);
        }
    });
    const remove = useStableCallback((session: BookSession) => {
        const index = tabs.indexOf(session);
        if (index < 0) return;
        setTabs(list => list.filter(tab => tab !== session));
        if (session !== current) return;
        const next = tabs[index + 1] ?? tabs[index - 1];
        setSelected(next?.id);
        if (workspace === 'manuscript' && !next) showShelf();
    });
    const flush = useStableCallback(async () => {
        for (const tab of tabs) {
            try {
                await tab.finish();
            } catch (error) {
                select(tab);
                throw error;
            }
        }
    });
    useEffect(() => registerBookWriter(flush), [flush]);
    useEffect(() => {
        const subscriptions = tabs.map(tab => {
            let title = tab.getSnapshot().project.title;
            return tab.subscribe(() => {
                const next = tab.getSnapshot().project.title;
                if (title !== next) {
                    title = next;
                    rememberBook(tab);
                    setTabs(currentTabs => [...currentTabs]);
                }
            });
        });
        return () => subscriptions.forEach(unsubscribe => unsubscribe());
    }, [tabs]);
    return {tabs, current, open, select, close};
}

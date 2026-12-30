import {Grid2X2, List} from 'lucide-react';
import type {HomeRecentViewMode} from '../preferences/preferencesModels';

const modes = [
    {id: 'list', label: '列表视图', Icon: List},
    {id: 'cards', label: '卡片视图', Icon: Grid2X2},
] as const;

export function HomeViewSwitcher({label, value, disabled, onChange}: {
    label: string;
    value: HomeRecentViewMode;
    disabled?: boolean;
    onChange(value: HomeRecentViewMode): void;
}) {
    return <div className="segmented-control" role="group" aria-label={label}>
        {modes.map(({id, label, Icon}) => (
            <button key={id} type="button" aria-label={label} title={label} aria-pressed={value === id}
                    disabled={disabled} className={value === id ? 'active' : undefined}
                    onClick={() => {
                        if (value !== id) onChange(id);
                    }}>
                <Icon size={16} aria-hidden="true"/><span>{label}</span>
            </button>
        ))}
    </div>;
}

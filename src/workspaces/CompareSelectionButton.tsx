import {Columns2} from 'lucide-react';

type CompareSelectionButtonProps = {
    selectedKeys: ReadonlySet<string>;
    getPaperId(key: string): string | undefined;
    disabled?: boolean;
    onCompare?(ids: [string, string]): void;
};

function selectedPaperIds(
    selectedKeys: ReadonlySet<string>,
    getPaperId: CompareSelectionButtonProps['getPaperId'],
): [string, string] | undefined {
    if (selectedKeys.size !== 2) return undefined;
    const [left, right] = Array.from(selectedKeys, getPaperId);
    if (!left || !right || left === right) return undefined;
    return [left, right];
}

export function CompareSelectionButton({selectedKeys, getPaperId, disabled, onCompare}: CompareSelectionButtonProps) {
    if (!onCompare || !selectedPaperIds(selectedKeys, getPaperId)) return null;

    return (
        <button type="button" className="secondary-button" title="按勾选顺序左右对比" disabled={disabled}
                onClick={() => {
                    const ids = selectedPaperIds(selectedKeys, getPaperId);
                    if (ids) onCompare(ids);
                }}>
            <Columns2 size={16} aria-hidden="true"/>
            对比所选
        </button>
    );
}

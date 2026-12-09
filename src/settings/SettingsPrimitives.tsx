import {cloneElement, type InputHTMLAttributes, isValidElement, type ReactNode, useId,} from 'react';

export function SettingsGroup({
                                  title,
                                  description,
                                  children,
                                  action,
                                  className = '',
                              }: {
    title: string;
    description?: ReactNode;
    children: ReactNode;
    action?: ReactNode;
    className?: string;
}) {
    const id = useId();
    return (
        <section className={`settings-group ${className}`} aria-labelledby={id}>
            <div className="settings-group-heading">
                <div>
                    <h2 id={id}>{title}</h2>
                    {description ? <p>{description}</p> : null}
                </div>
                {action}
            </div>
            <div className="settings-group-surface">{children}</div>
        </section>
    );
}

export function SettingsRow({
                                title,
                                description,
                                children,
                                muted = false,
                                className = '',
                            }: {
    title: ReactNode;
    description?: ReactNode;
    children: ReactNode;
    muted?: boolean;
    className?: string;
}) {
    const generatedId = useId();
    const toggle =
        isValidElement<InputHTMLAttributes<HTMLInputElement>>(children) &&
        children.type === SettingsSwitch
            ? children
            : null;
    const controlId = toggle?.props.id ?? `${generatedId}-control`;
    const descriptionId = `${generatedId}-description`;
    return (
        <div className={`settings-row ${muted ? 'is-muted' : ''} ${className}`}>
            <div className="settings-row-copy">
                <div className="settings-row-title">
                    {toggle ? <label htmlFor={controlId}>{title}</label> : title}
                </div>
                {description ? (
                    <div id={descriptionId} className="settings-row-description">
                        {description}
                    </div>
                ) : null}
            </div>
            <div className="settings-row-control">
                {toggle
                    ? cloneElement(toggle, {
                        id: controlId,
                        'aria-describedby':
                            [
                                toggle.props['aria-describedby'],
                                description ? descriptionId : undefined,
                            ]
                                .filter(Boolean)
                                .join(' ') || undefined,
                    })
                    : children}
            </div>
        </div>
    );
}

export function SettingsSwitch({
                                   className = '',
                                   ...props
                               }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
    return (
        <input
            {...props}
            type="checkbox"
            className={`settings-switch ${className}`}
        />
    );
}

export function SettingsBadge({
                                  children,
                                  tone = 'neutral',
                              }: {
    children: ReactNode;
    tone?: 'neutral' | 'primary' | 'success' | 'warning';
}) {
    return (
        <span className={`settings-badge settings-badge-${tone}`}>{children}</span>
    );
}

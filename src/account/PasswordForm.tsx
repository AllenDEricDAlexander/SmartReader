import {Eye, EyeOff} from 'lucide-react';
import {type FormEvent, useState} from 'react';

function PasswordField({label, value, onChange, disabled}: {
    label: string;
    value: string;
    onChange(value: string): void;
    disabled: boolean;
}) {
    const [visible, setVisible] = useState(false);
    return <div className="account-password-field">
        <label>
            <span>{label}</span>
            <input type={visible ? 'text' : 'password'} autoComplete="new-password" value={value}
                   disabled={disabled} required onChange={event => onChange(event.currentTarget.value)}/>
        </label>
        <button type="button" aria-label={`${visible ? '隐藏' : '显示'}${label}`}
                onClick={() => setVisible(!visible)}>
            {visible ? <EyeOff size={16}/> : <Eye size={16}/>}
        </button>
    </div>;
}

export function PasswordForm({configured, busy, onSave}: {
    configured: boolean;
    busy: boolean;
    onSave(password: string): void;
}) {
    const [password, setPassword] = useState('');
    const [confirmation, setConfirmation] = useState('');
    const [error, setError] = useState('');
    function submit(event: FormEvent) {
        event.preventDefault();
        if (busy) return;
        if (password.trim() !== password) return setError('密码首尾不能包含空白字符。');
        if (Array.from(password).length < 8) return setError('新密码至少需要 8 个字符。');
        if (new TextEncoder().encode(password).length > 72) return setError('密码过长，请缩短至 72 字节以内。');
        if (password !== confirmation) return setError('两次输入的密码不一致。');
        onSave(password);
    }
    return <form className="account-password" onSubmit={submit} onChange={() => setError('')}>
        <p className="account-description">
            {configured ? '已设置登录密码。修改后，下次请使用新密码登录。' : '设置密码后，你可以用密码或验证码登录。'}
        </p>
        <PasswordField label="新密码" value={password} onChange={setPassword} disabled={busy}/>
        <PasswordField label="确认新密码" value={confirmation} onChange={setConfirmation} disabled={busy}/>
        <div className="account-password-actions">
            {error ? <p role="alert" className="account-feedback">{error}</p>
                : <p className="account-description">至少 8 个字符，首尾不能有空格。</p>}
            <button className="library-primary" disabled={busy || !password || !confirmation} type="submit">
                {busy ? '正在保存…' : configured ? '修改密码' : '设置密码'}
            </button>
        </div>
    </form>;
}

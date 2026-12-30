import {FileText, ShieldCheck, Sparkles, X} from 'lucide-react';
import appLogoUrl from '../../favicon.png';

type HomeWelcomeBannerProps = {
    disabled?: boolean;
    compact?: boolean;
    onClose(): void;
};

export function HomeWelcomeBanner({disabled, compact, onClose}: HomeWelcomeBannerProps) {
    return (
        <section className={compact ? 'home-welcome-compact' : 'home-welcome-banner'} aria-label="欢迎使用 SmartReader">
            <button
                type="button"
                className="icon-button welcome-close-button"
                aria-label="关闭欢迎语"
                title="关闭欢迎语，可在设置的外观中重新开启"
                disabled={disabled}
                onClick={onClose}
            >
                <X size={16}/>
            </button>
            {!compact && <div className="welcome-brand-icon" aria-hidden="true">
                <img className="app-logo" src={appLogoUrl} width={78} height={78} alt=""/>
            </div>}
            <div className="welcome-copy">
                <h1>欢迎使用 SmartReader</h1>
                <p className="welcome-subtitle">本地优先 · 隐私安全 · 高效阅读</p>
                {!compact && <p className="welcome-description">
                    所有文件和数据仅存储在您的设备上，完全掌控您的知识。
                </p>}
            </div>
            {!compact && <div className="welcome-illustration" aria-label="本地安全阅读插画">
                <div className="welcome-document-card">
                    <FileText size={34}/>
                    <span className="document-line strong"/>
                    <span className="document-line short"/>
                    <span className="document-line accent"/>
                    <span className="document-line"/>
                </div>
                <div className="welcome-shield">
                    <ShieldCheck size={28}/>
                </div>
                <Sparkles className="welcome-sparkle one" size={16}/>
                <Sparkles className="welcome-sparkle two" size={14}/>
            </div>}
        </section>
    );
}

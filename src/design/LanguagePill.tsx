import React from 'react';
import { useLanguageStore, type Language } from '../store/languageStore';

/**
 * LanguagePill — the small orange EN|BN toggle (design system,
 * Mahadi 2026-12-09). Selected language = white circle with orange
 * text; unselected = white text on orange. Used in the app topbar,
 * on the login screen and on the first-launch intro.
 */
export default function LanguagePill({ className = '' }: { className?: string }) {
  const language = useLanguageStore((s) => s.language);
  const setLanguage = useLanguageStore((s) => s.setLanguage);
  const option = (lang: Language, label: string) => (
    <button
      type="button"
      onClick={() => setLanguage(lang)}
      aria-pressed={language === lang}
      className={`lf-lang-option${language === lang ? ' lf-lang-option--active' : ''}`}
    >
      {label}
    </button>
  );
  return (
    <div className={`lf-lang-pill ${className}`.trim()} role="group" aria-label="Language">
      {option('en', 'EN')}
      {option('bn', 'BN')}
    </div>
  );
}

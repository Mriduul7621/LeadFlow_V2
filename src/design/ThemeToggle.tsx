import React from 'react';
import { Moon, Sun } from 'lucide-react';
import { currentTheme, toggleTheme, type ThemeName } from './theme';

/** Small round theme toggle for the topbar (saves the choice). */
export default function ThemeToggle() {
  const [theme, setTheme] = React.useState<ThemeName>(() => currentTheme());
  return (
    <button
      type="button"
      className="lf-theme-toggle"
      aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
      onClick={() => setTheme(toggleTheme())}
    >
      {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
    </button>
  );
}

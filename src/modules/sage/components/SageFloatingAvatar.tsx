import { Link, useLocation } from 'react-router-dom';
import { SAGE_AVATAR_DATA_URI } from '../sageAvatar';
import { useLanguageStore } from '../../../store/languageStore';

/**
 * SageFloatingAvatar — Sage placement (Mahadi, 2026-12-10):
 * exactly like Agent Hub / Learning Hub. Sage is NOT a
 * quick-action tile and NOT a nav entry — the Sage avatar sits
 * at the side of every app page (above the mobile bottom bar,
 * safe-area aware), and a tap opens the Sage page. Rendered by
 * AppLayout only, so login/intro never show it; embedded
 * (Hub-entered) and standalone both keep it — Sage is
 * LeadFlow's own. Hidden on the Sage page itself.
 */
export default function SageFloatingAvatar() {
  const location = useLocation();
  const language = useLanguageStore((state) => state.language);
  if (location.pathname === '/sage' || location.pathname.startsWith('/sage/')) {
    return null;
  }
  return (
    <Link
      to="/sage"
      className="lf-sage-avatar-btn"
      aria-label={language === 'bn' ? 'Sage-কে জিজ্ঞেস করুন' : 'Ask Sage'}
      title="Sage"
    >
      <img src={SAGE_AVATAR_DATA_URI} alt="" aria-hidden="true" draggable={false} />
    </Link>
  );
}

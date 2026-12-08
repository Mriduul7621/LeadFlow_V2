import React from 'react';
import { ChevronRight } from 'lucide-react';
import { INTRO_IMAGES } from './introImages';
import { useTranslation } from '../modules/shared/utils/translations';
import LanguagePill from './LanguagePill';

/**
 * IntroFlow — first-launch onboarding (design system, Mahadi
 * 2026-12-09): shown once after install, before login; completion
 * is remembered in localStorage. Full-bleed visual, dark gradient
 * at the bottom, glass pill badge, big bold white title, dots
 * (active = orange pill), 64px olive circular next button, small
 * orange EN|BN pill top-right.
 *
 * Imagery: generated Bengali-face photos (2026-12-09), embedded
 * as data URIs in ./introImages.ts (connector push is text-only).
 * Skip finishes the intro and remembers it as seen.
 */
export const INTRO_DONE_KEY = 'leadflow-intro-done-v1';

export function isIntroDone(): boolean {
  try {
    return localStorage.getItem(INTRO_DONE_KEY) === '1';
  } catch {
    return true; // locked storage: never trap the user in the intro
  }
}

const SLIDES = [
  { titleKey: 'intro1Title', subKey: 'intro1Sub' },
  { titleKey: 'intro2Title', subKey: 'intro2Sub' },
  { titleKey: 'intro3Title', subKey: 'intro3Sub' },
  { titleKey: 'intro4Title', subKey: 'intro4Sub' },
] as const;

export default function IntroFlow({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const [index, setIndex] = React.useState(0);
  const slide = SLIDES[index];
  const last = index === SLIDES.length - 1;

  const finish = () => {
    try {
      localStorage.setItem(INTRO_DONE_KEY, '1');
    } catch {
      // Locked storage: intro may show again next launch. Safe.
    }
    onDone();
  };

  return (
    <section className="lf-intro" aria-label="LeadFlow intro">
      <img className="lf-intro-photo" src={INTRO_IMAGES[index]} alt="" aria-hidden="true" />
      <div className="lf-intro-top">
        <span className="lf-intro-badge">LEADFLOW</span>
        <div className="lf-intro-top-right">
          <button type="button" className="lf-intro-skip" onClick={finish}>
            {t('skip')}
          </button>
          <LanguagePill />
        </div>
      </div>
      <div className="lf-intro-spacer" aria-hidden="true" />
      <div className="lf-intro-copy">
        <h1>{t(slide.titleKey)}</h1>
        <p>{t(slide.subKey)}</p>
        <div className="lf-intro-foot">
          <div className="lf-intro-dots" aria-hidden="true">
            {SLIDES.map((s, i) => (
              <span key={s.titleKey} className={i === index ? 'lf-intro-dot lf-intro-dot--active' : 'lf-intro-dot'} />
            ))}
          </div>
          <button
            type="button"
            className="lf-intro-next"
            aria-label={t('next')}
            onClick={() => (last ? finish() : setIndex(index + 1))}
          >
            <ChevronRight aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}

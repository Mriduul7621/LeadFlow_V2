import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useEnterpriseDisplayRole } from '../../../layouts/enterpriseDisplayRole';

/**
 * HomeQuickActions — the Agent Hub prototype's 4x2 quick-action
 * tile grid (design alignment, Mahadi 2026-12-30: all apps ONE
 * design language). Tiles are the SAME access-filtered nav
 * destinations the sidebar shows for the display role (home
 * itself excluded, nav order kept, embedded Hub-owned paths
 * already removed in AppLayout) — no new destination, no access
 * change, nothing dropped: more than 8 actions flow onto swipe
 * page 2+ with dots, exactly like the prototype's .qa-page.
 * Tile: white, radius 22 (18 mobile), soft shadow, olive icon,
 * label under. No subtitle, no heading text added.
 */
const PAGE_SIZE = 8;

export function HomeQuickActions() {
  const { quickActions } = useEnterpriseDisplayRole();
  const pagesRef = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(0);
  const actions = quickActions ?? [];
  if (actions.length === 0) return null;
  const pages: (typeof actions)[] = [];
  for (let i = 0; i < actions.length; i += PAGE_SIZE) {
    pages.push(actions.slice(i, i + PAGE_SIZE));
  }
  const goToPage = (index: number) => {
    const el = pagesRef.current;
    if (el) el.scrollTo({ left: index * el.clientWidth, behavior: 'smooth' });
    setPage(index);
  };
  return (
    <nav className="lf-qa" aria-label="Quick actions">
      <div
        className="lf-qa-pages"
        ref={pagesRef}
        onScroll={e => {
          const el = e.currentTarget;
          if (el.clientWidth > 0) setPage(Math.round(el.scrollLeft / el.clientWidth));
        }}
      >
        {pages.map((items, pageIndex) => (
          <div className="lf-qa-page" key={pageIndex}>
            {items.map(item => {
              const Icon = item.icon;
              return (
                <Link
                  key={`${item.path}:${item.label}`}
                  to={item.path}
                  className="lf-qa-tile"
                  aria-label={item.label}
                >
                  <span className="lf-qa-tile-icon" aria-hidden="true">
                    <Icon strokeWidth={1.9} />
                  </span>
                  <span className="lf-qa-tile-label">{item.label}</span>
                </Link>
              );
            })}
          </div>
        ))}
      </div>
      {pages.length > 1 && (
        <div className="lf-qa-dots">
          {pages.map((_, index) => (
            <button
              key={index}
              type="button"
              className={`lf-qa-dot${index === page ? ' lf-qa-dot--active' : ''}`}
              aria-label={`Quick actions page ${index + 1}`}
              aria-current={index === page ? 'true' : undefined}
              onClick={() => goToPage(index)}
            />
          ))}
        </div>
      )}
    </nav>
  );
}

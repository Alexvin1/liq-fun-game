import { ABOUT, PRIVACY, TERMS, type Block, type PageId } from '../pageCopy.ts';

export { CONTACT, type MenuPage, type PageId } from '../pageCopy.ts';

/*
 * This file imports nothing from `parts.tsx`: `parts` renders the corner that
 * opens these pages, so importing back closes a cycle — and an import cycle in
 * a bundled build is a blank screen (`Cannot access 'st' before
 * initialization`), not a warning. Found exactly that way.
 *
 * The words live in `pageCopy.ts`; this file only draws them.
 */
const PAGES: Record<PageId, { title: string; blocks: Block[] }> = {
  about: { title: 'about', blocks: ABOUT },
  terms: { title: 'terms', blocks: TERMS },
  privacy: { title: 'privacy', blocks: PRIVACY },
};

/*
 * About, Terms and Privacy are one panel with three tabs — 31 Oct 2026, on the
 * owner's call, when the account menu kept only About. Each tab is still its
 * own path (`/terms` opens on Terms), so links and the crawler copy are
 * unchanged; a tab replaces the address rather than pushing it, so Back still
 * leaves the panel in one step.
 */
const TABS: PageId[] = ['about', 'terms', 'privacy'];

export function Page({ id, onClose, onTab }: { id: PageId; onClose: () => void; onTab?: (id: PageId) => void }) {
  const page = PAGES[id];
  return (
    <div className="board page">
      {/*
        * A cross in the corner, the way the sign-in panel closes.
        *
        * These read as panels over the screen behind them rather than as
        * places you walked to, and a panel is dismissed from its own corner —
        * which is also where a hand already is after reaching for it. The
        * `back` button it replaces sat at the bottom, past a page of text, so
        * on anything longer than a phone screen the way out was scrolled off.
        */}
      <button className="panel-close" onClick={onClose} aria-label="Close" title="Close">
        &#10005;
      </button>
      <h2 className="board-title mono">{page.title}</h2>
      {onTab && (
        <div className="hub-seg page-tabs mono" role="tablist" aria-label="About, terms and privacy">
          {TABS.map((t) => (
            <button key={t} type="button" role="tab" aria-selected={t === id} className={t === id ? 'on' : ''} onClick={() => onTab(t)}>
              {PAGES[t].title}
            </button>
          ))}
        </div>
      )}
      <div className="page-body" key={id}>
        {page.blocks.map((b, i) => (
          <div key={i}>
            {b.h && <h3 className="page-h">{b.h}</h3>}
            <p className="page-p">{b.p}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ACTION_NAME, DEFAULT_BINDINGS, GROUPS, bind, keyLabel, type Action, type Bindings } from './keys.ts';

export type Prefs = { sens: number; hfov: number; quality: 'high' | 'low' };

/**
 * LIQ ARENA's settings window — 30 Oct 2026, asked for after a reference: the mouse and the view on top, then every
 * control with two slots, any of which can be changed. Click a slot, then press a key or a mouse button; Backspace
 * clears it, Esc cancels. A key taken from another action is said so under the table. Opened by the lobby's gear and
 * from the pause card; in a match the view's settings are left out, since they are read when a match starts.
 */
export function SettingsModal({ prefs, setPrefs, bindings, setBindings, onClose, inMatch = false }: {
  prefs: Prefs; setPrefs: (p: Prefs) => void; bindings: Bindings; setBindings: (b: Bindings) => void;
  onClose: () => void; inMatch?: boolean;
}) {
  const [listen, setListen] = useState<{ a: Action; slot: 0 | 1 } | null>(null);
  const [note, setNote] = useState('');

  // Everything typed while the window is up is the window's: nothing reaches the lobby or the match behind it.
  useEffect(() => {
    const take = (code: string | null) => {
      if (!listen) return;
      const { next, from } = bind(bindings, listen.a, listen.slot, code);
      setBindings(next);
      setNote(code
        ? `${keyLabel(code)} is now ${ACTION_NAME[listen.a]}${from ? ` (was ${ACTION_NAME[from]})` : ''}.`
        : `${ACTION_NAME[listen.a]}: slot cleared.`);
      setListen(null);
    };
    const key = (e: KeyboardEvent) => {
      e.stopPropagation();
      if (!listen) {
        if (e.code === 'Escape') { e.preventDefault(); onClose(); }
        return;
      }
      e.preventDefault();
      if (e.code === 'Escape') { setListen(null); setNote(''); return; }
      if (e.code === 'Backspace' || e.code === 'Delete') { take(null); return; }
      take(e.code);
    };
    const mouse = (e: MouseEvent) => {
      if (!listen) return;
      e.preventDefault(); e.stopPropagation();
      take(`Mouse${e.button}`);
    };
    const ctx = (e: Event) => { if (listen) e.preventDefault(); };
    const stop = (e: Event) => e.stopPropagation();
    addEventListener('keydown', key, true);
    addEventListener('keyup', stop, true);
    addEventListener('mousedown', mouse, true);
    addEventListener('contextmenu', ctx, true);
    return () => {
      removeEventListener('keydown', key, true);
      removeEventListener('keyup', stop, true);
      removeEventListener('mousedown', mouse, true);
      removeEventListener('contextmenu', ctx, true);
    };
  }, [listen, bindings, setBindings, onClose]);

  const full = () => {
    if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
    else document.documentElement.requestFullscreen?.().catch(() => {});
  };

  // Into the body, so neither the lobby's stacking (everything over the grid is lifted in place) nor the match's
  // layers can take it out of its fixed place over the whole screen.
  return createPortal(
    <div className="st-veil" onMouseDown={(e) => { if (e.target === e.currentTarget && !listen) onClose(); }}>
      <div className="st-card" role="dialog" aria-modal="true" aria-labelledby="st-title">
        <p className="st-tag mono">Settings</p>
        <h2 className="st-title" id="st-title">Controls</h2>
        <p className="st-lead">
          Click a key, then press the new one or a mouse button. <kbd>Backspace</kbd> clears it, <kbd>Esc</kbd> cancels.
          Esc always pauses the match.
        </p>

        <div className="st-cols">
          <section className="st-sec">
            {GROUPS.filter((g) => g.title !== 'Combat').map((g) => <Group key={g.title} g={g} bindings={bindings} listen={listen} setListen={setListen} />)}
          </section>
          <section className="st-sec">
            <h3 className="st-head mono">Mouse{inMatch ? '' : ' & view'}</h3>
            <label className="st-slider">
              <span>Sensitivity</span>
              <input type="range" min={0.2} max={3} step={0.05} value={prefs.sens} onChange={(e) => setPrefs({ ...prefs, sens: Number(e.target.value) })} />
              <b className="mono">{prefs.sens.toFixed(2)}</b>
            </label>
            {!inMatch && (
              <>
                <label className="st-slider">
                  <span>Field of view</span>
                  <input type="range" min={80} max={120} step={1} value={prefs.hfov} onChange={(e) => setPrefs({ ...prefs, hfov: Number(e.target.value) })} />
                  <b className="mono">{prefs.hfov}°</b>
                </label>
                <div className="st-row">
                  <span>Quality</span>
                  <div className="st-pair">
                    {(['high', 'low'] as const).map((q) => (
                      <button key={q} type="button" className={`st-key${prefs.quality === q ? ' on' : ''}`} onClick={() => setPrefs({ ...prefs, quality: q })}>{q}</button>
                    ))}
                  </div>
                </div>
                <div className="st-row">
                  <span>Full screen</span>
                  <div className="st-pair"><button type="button" className="st-key wide" onClick={full}>Toggle</button></div>
                </div>
              </>
            )}
            {GROUPS.filter((g) => g.title === 'Combat').map((g) => <Group key={g.title} g={g} bindings={bindings} listen={listen} setListen={setListen} />)}
          </section>
        </div>

        <p className="st-note" aria-live="polite">{listen ? `Press a key or a mouse button for ${ACTION_NAME[listen.a]}…` : note}</p>
        <div className="st-foot">
          <button type="button" className="st-reset mono" onClick={() => { setBindings(structuredClone(DEFAULT_BINDINGS)); setListen(null); setNote('Every key is back to its default.'); }}>
            Reset to defaults
          </button>
          <button type="button" className="st-done" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Group({ g, bindings, listen, setListen }: {
  g: (typeof GROUPS)[number]; bindings: Bindings;
  listen: { a: Action; slot: 0 | 1 } | null; setListen: (l: { a: Action; slot: 0 | 1 } | null) => void;
}) {
  return (
    <>
      <h3 className="st-head mono">{g.title}</h3>
      {g.actions.map(({ id, name }) => (
        <div className="st-row" key={id}>
          <span>{name}</span>
          <div className="st-pair">
            {([0, 1] as const).map((slot) => {
              const on = listen?.a === id && listen.slot === slot;
              const code = bindings[id][slot];
              return (
                <button
                  key={slot} type="button" className={`st-key${on ? ' listening' : ''}${code ? '' : ' empty'}`}
                  onClick={() => setListen(on ? null : { a: id, slot })} aria-label={`${name}, slot ${slot + 1}: ${keyLabel(code)}`}
                >
                  {on ? '…' : keyLabel(code)}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </>
  );
}

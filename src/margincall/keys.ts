/**
 * Key bindings for LIQ ARENA — 30 Oct 2026, asked for as a settings window where any control can be changed, after
 * a reference with two slots an action. A binding is a `KeyboardEvent.code` (`KeyW`, `ShiftLeft`, `Digit1`) or a mouse
 * button written `Mouse0`-`Mouse4`; each action has two slots, either of which may be empty. Kept per browser, shared
 * by both modes. Esc is not here: the browser takes it to let go of the pointer, which is what pauses the match.
 */

export type Action =
  | 'fwd' | 'back' | 'left' | 'right' | 'jump' | 'sprint' | 'crouch'
  | 'fire' | 'aim' | 'swing' | 'gun' | 'saber' | 'last'
  | 'scores';

export type Bindings = Record<Action, [string | null, string | null]>;

export const DEFAULT_BINDINGS: Bindings = {
  fwd: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  jump: ['Space', null],
  sprint: ['ShiftLeft', 'ShiftRight'],
  crouch: ['KeyC', 'ControlLeft'],
  fire: ['Mouse0', null],
  aim: ['Mouse2', null],
  swing: ['KeyV', 'KeyF'],
  gun: ['Digit1', null],
  saber: ['Digit2', null],
  last: ['KeyQ', null],
  scores: ['Tab', null],
};

/** The window's groups, in the order they are read. */
export const GROUPS: { title: string; actions: { id: Action; name: string }[] }[] = [
  {
    title: 'Movement',
    actions: [
      { id: 'fwd', name: 'Move forward' },
      { id: 'back', name: 'Move back' },
      { id: 'left', name: 'Strafe left' },
      { id: 'right', name: 'Strafe right' },
      { id: 'jump', name: 'Jump' },
      { id: 'sprint', name: 'Sprint' },
      { id: 'crouch', name: 'Crouch' },
    ],
  },
  {
    title: 'Combat',
    actions: [
      { id: 'fire', name: 'Shoot / swing' },
      { id: 'aim', name: 'Aim' },
      { id: 'swing', name: 'Quick saber swing' },
      { id: 'gun', name: 'Gun' },
      { id: 'saber', name: 'Saber' },
      { id: 'last', name: 'Switch weapon' },
    ],
  },
  { title: 'Other', actions: [{ id: 'scores', name: 'Scoreboard' }] },
];

export const ACTION_NAME = Object.fromEntries(GROUPS.flatMap((g) => g.actions.map((a) => [a.id, a.name]))) as Record<Action, string>;

const STORE = 'liq.arena.keys';

/** What was saved, laid over the defaults: an action added later keeps its default, junk is dropped. */
export function loadBindings(): Bindings {
  const out = structuredClone(DEFAULT_BINDINGS);
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) ?? 'null');
    if (raw && typeof raw === 'object') {
      for (const a of Object.keys(out) as Action[]) {
        const v = raw[a];
        if (Array.isArray(v) && v.length === 2 && v.every((x) => x === null || (typeof x === 'string' && x.length < 32))) out[a] = [v[0], v[1]];
      }
    }
  } catch { /* private mode, or nothing saved */ }
  return out;
}

export function saveBindings(b: Bindings): void {
  try { localStorage.setItem(STORE, JSON.stringify(b)); } catch { /* private mode */ }
}

/**
 * Binds `code` to one slot of `action`, taking it off any other action that had it — one key, one meaning. Returns
 * the new bindings and the action it was taken from, if any, so the window can say so.
 */
export function bind(b: Bindings, action: Action, slot: 0 | 1, code: string | null): { next: Bindings; from: Action | null } {
  const next = structuredClone(b);
  let from: Action | null = null;
  if (code) {
    for (const a of Object.keys(next) as Action[]) {
      for (const i of [0, 1] as const) {
        if (next[a][i] === code && !(a === action && i === slot)) { next[a][i] = null; if (a !== action) from = a; }
      }
    }
  }
  next[action][slot] = code;
  return { next, from };
}

/** Which actions a code is bound to — usually one. */
export function actionsOf(b: Bindings, code: string): Action[] {
  return (Object.keys(b) as Action[]).filter((a) => b[a][0] === code || b[a][1] === code);
}

const NAMED: Record<string, string> = {
  Space: 'Space', Tab: 'Tab', Enter: 'Enter', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
  Backslash: '\\', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', CapsLock: 'Caps',
  ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl', AltLeft: 'L-Alt', AltRight: 'R-Alt',
  MetaLeft: 'Cmd', MetaRight: 'R-Cmd', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Mouse0: 'LMB', Mouse1: 'MMB', Mouse2: 'RMB', Mouse3: 'Mouse 4', Mouse4: 'Mouse 5',
};

/** A binding as a key cap reads it: `KeyW` → `W`, `Digit1` → `1`, `Mouse2` → `RMB`. */
export function keyLabel(code: string | null): string {
  if (!code) return '—';
  if (NAMED[code]) return NAMED[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}

/** The first slot that is set, for a one-line legend. */
export function firstLabel(b: Bindings, a: Action): string {
  return keyLabel(b[a][0] ?? b[a][1]);
}

/** WASD reads as one cap when it is WASD. */
export function moveLabel(b: Bindings): string {
  const k = (['fwd', 'left', 'back', 'right'] as const).map((a) => b[a][0]);
  return k.join() === 'KeyW,KeyA,KeyS,KeyD' ? 'WASD' : k.map(keyLabel).join('');
}

/**
 * What ARENA's bots say in the room's chat between rounds — 10 Nov 2026, asked for: a word or a line, in traders'
 * slang, gloating over the others in the room. Pure: the host says how the bot's round went and who in the room
 * had it worse, and a line comes back.
 *
 * Kept mild on purpose. It is banter about a round of a game — no slurs, nothing about a person, and none of the
 * words this site does not use for itself.
 */

/** How the speaker's round went: top of the room and up, up, down, liquidated, out at this bell, or did not trade. */
export type Mood = 'top' | 'won' | 'lost' | 'liq' | 'out' | 'idle';

const LINES: Record<Mood, readonly string[]> = {
  top: [
    'ez', 'ez money', 'too easy', 'top of the room. as expected', 'thanks for the liquidity', 'skill issue, all of you',
    'who is next', 'cry more', 'i do this for a living', 'you are all my exit liquidity', 'first. stay mad',
    'imagine not being first', 'call me the liquidator', 'gm to everyone below me', 'free money room',
  ],
  won: [
    'up only', 'wagmi', 'printing', 'we are so back', 'lfg', 'green is my colour', 'easy round', 'still here. still up',
    'number go up', 'told you', 'not even trying', 'another round, another bag',
  ],
  lost: [
    'rigged', 'pain', 'it is over', 'down bad', 'this is fine', 'who sold', 'scam wick', 'stop hunting my stops',
    'i meant to do that', 'just a flesh wound', 'bro', 'next round i send it all', 'unlucky', 'wen bounce',
  ],
  liq: [
    'rekt', 'liquidated. again', 'that wick was personal', 'ngmi (me)', 'f', 'one candle. one', 'i felt that',
    'my stake is in a better place', 'liq hunters in this room', 'ok that hurt',
  ],
  out: [
    'gg', 'gg wp', 'see you next match', 'i was early', 'rugged by a candle', 'gg. you got lucky', 'back in ten',
    'enjoy it while it lasts', 'that is me done', 'gg degens',
  ],
  idle: [
    'did not even trade lol', 'sat that one out', 'watching you degens', 'patience', 'cash is a position',
    'you fight, i watch',
  ],
};

/** About somebody in the room who had it worse; `{v}` is their name. */
const TAUNTS: readonly string[] = [
  'rip {v}', '{v} got cooked', '{v} ngmi', 'thanks for the exit liquidity {v}', 'hold this L {v}', '{v} down bad',
  'f for {v}', '{v} wrong side again', 'someone check on {v}', '{v} buying tops since forever', 'nice entry {v} lol',
  '{v} have fun staying poor', 'press F for {v}', '{v} is my favourite counterparty', 'skill issue {v}',
  '{v} long at the top, classic', 'who let {v} trade', 'ty for the stake {v}',
];

/** About the round to come; `{lev}` is its leverage. */
const NEXT: readonly string[] = [
  '{lev} next. say your prayers', '{lev} next, good luck degens', 'all in next round. no cap', '{lev}. this is where you all go',
  'next round someone here gets wiped', '{lev} separates the room',
];

/** To something a person has just written. */
const REPLIES: readonly string[] = [
  'lol', 'cope', 'ok anon', 'skill issue', 'ngmi', 'based', 'who asked', 'say less', 'touch grass', 'cap', 'real',
  'sure buddy', 'screenshot this', 'we will see at the bell', 'talk is cheap', 'bold words', 'lmao',
];

/** How likely a mood is to turn on somebody else rather than talk about itself. */
const TAUNT_CHANCE: Record<Mood, number> = { top: 0.6, won: 0.55, idle: 0.5, lost: 0.25, liq: 0.12, out: 0.12 };

/** The name as somebody would type it: a wallet's first four, a guest's tag. */
export const tagOf = (name: string): string => (name.includes('...') ? name.split('...')[0]! : name);

function pick(list: readonly string[], rnd: () => number, used: Set<string>, fill: (s: string) => string): string | null {
  for (let i = 0; i < 8; i++) {
    const line = fill(list[Math.floor(rnd() * list.length)]!);
    if (!used.has(line)) { used.add(line); return line; }
  }
  return null;
}

/**
 * One line for a bot. `victim` is somebody else in the room who was liquidated, went out or is last, or null;
 * `used` the lines this room has already heard in this break, so nothing is said twice.
 */
export function banterLine(o: { mood: Mood; victim: string | null; nextLev: string | null; rnd: () => number; used: Set<string> }): string | null {
  const r = o.rnd();
  if (o.victim && r < TAUNT_CHANCE[o.mood]) return pick(TAUNTS, o.rnd, o.used, (s) => s.replace('{v}', tagOf(o.victim!)));
  if (o.nextLev && o.mood !== 'out' && o.rnd() < 0.14) return pick(NEXT, o.rnd, o.used, (s) => s.replace('{lev}', o.nextLev!));
  return pick(LINES[o.mood], o.rnd, o.used, (s) => s);
}

export const replyLine = (rnd: () => number, used: Set<string>): string | null => pick(REPLIES, rnd, used, (s) => s);

/** Every line a bot can say, for the test that reads them. */
export const ALL_LINES: readonly string[] = [...Object.values(LINES).flat(), ...TAUNTS, ...NEXT, ...REPLIES];

/**
 * A line as the room will see it: one line of plain text, control characters and runs of space gone, cut to `max`.
 * Empty when nothing is left.
 */
export function cleanChat(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (const ch of raw) {
    const c = ch.codePointAt(0)!;
    // Control characters, zero-width marks and the ones that turn text around all become a space.
    const odd = c < 0x20 || (c >= 0x7f && c <= 0x9f) || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069);
    out += odd ? ' ' : ch;
  }
  return out.replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

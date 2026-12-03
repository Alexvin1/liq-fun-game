/**
 * Operator alerts — 12 Oct 2026. A Telegram message when the payout wallet
 * runs low or a withdrawal is turned away for want of funds, so the operator
 * hears it from the relay rather than from a player.
 *
 * Off unless `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are in the relay's
 * `.env`. One message per kind per `COOLDOWN_MS`, so a run of failed requests
 * is one alert and not a hundred. Sending never throws: an alert that cannot
 * go out is logged, and the thing it was about carries on.
 */
const COOLDOWN_MS = 60 * 60_000;
const last = new Map<string, number>();

export const alertsConfigured = () => !!(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);

/** Send, unless the same kind went out within the cooldown. `force` skips it (the admin's test). */
export async function alert(kind: string, text: string, force = false): Promise<boolean> {
  console.log(`[alert] ${kind}: ${text}`);
  if (!alertsConfigured()) return false;
  const now = Date.now();
  if (!force && now - (last.get(kind) ?? 0) < COOLDOWN_MS) return false;
  last.set(kind, now);
  try {
    const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: process.env.TELEGRAM_CHAT_ID, text: `liq.fun · ${text}`, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) { console.log(`[alert] Telegram answered ${res.status}`); return false; }
    return true;
  } catch (e) {
    console.log(`[alert] could not reach Telegram: ${e instanceof Error ? e.message : String(e)}`);
    return false;
  }
}

import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ADMIN_HTML } from '../server/admin.ts';

/*
 * The admin page is a string, so its script is never compiled by anything
 * before a browser sees it. A `\n` written inside the TypeScript template
 * becomes a real line break inside a JavaScript string, the whole script
 * fails to parse, and the page's buttons silently do nothing — which is how
 * the Open button died on 17 Oct 2026. Parse it here instead.
 */
test('the admin page script parses', () => {
  const scripts = [...ADMIN_HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]!);
  assert.ok(scripts.length > 0, 'there is a script');
  for (const src of scripts) assert.doesNotThrow(() => new Function(src));
});

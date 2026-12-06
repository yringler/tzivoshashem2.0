import { describe, expect, it } from 'vitest';
import { ALL_ICON_NAMES, ICONS, ICON_ALIASES, MVP_ICON_NAMES, iconBody, isIconName, resolveIcon } from './icons.js';

/** Minimal well-formedness check: only tags with quoted attributes, balanced, no text nodes. */
function checkXml(body: string): string | null {
  const tag = /<(\/?)([a-zA-Z]+)((?:\s+[a-zA-Z:-]+="[^"<>]*")*)\s*(\/?)>/y;
  const stack: string[] = [];
  let i = 0;
  while (i < body.length) {
    if (body[i] !== '<') {
      const next = body.indexOf('<', i);
      const text = body.slice(i, next === -1 ? undefined : next);
      if (text.trim() !== '') return `text node: ${text.slice(0, 20)}`;
      i = next === -1 ? body.length : next;
      continue;
    }
    tag.lastIndex = i;
    const m = tag.exec(body);
    if (!m) return `bad tag at ${i}: ${body.slice(i, i + 30)}`;
    const [all, close, name, , selfClose] = m;
    if (close) {
      if (stack.pop() !== name) return `unbalanced </${name}>`;
    } else if (!selfClose) stack.push(name ?? '');
    i += all.length;
  }
  return stack.length ? `unclosed <${stack.join(',')}>` : null;
}

describe('icons', () => {
  it('has the MVP set (about 67 drawings)', () => {
    expect(MVP_ICON_NAMES.length).toBeGreaterThanOrEqual(65);
    for (const n of ['washing-cup', 'pushka', 'sefer', 'menorah', 'bedtime', 'mission-generic', 'section-generic', 'cloud-off', 'grown-up', 'resting'] as const) {
      expect(ICONS[n].length).toBeGreaterThan(20);
    }
  });

  it.each(MVP_ICON_NAMES)('%s is well-formed and safe', (name) => {
    const body = ICONS[name];
    expect(checkXml(body)).toBeNull();
    expect(body).not.toMatch(/<\s*(script|image|foreignObject|text|a|use|style)\b/i);
    expect(body).not.toMatch(/\son[a-z]+\s*=/i);
    expect(body).not.toMatch(/\s(href|xlink:href|style)\s*=/i);
    expect(body).not.toMatch(/url\(/i);
    // every filled shape carries class="f" (so the state CSS can dim or remove fills)
    for (const m of body.matchAll(/<[a-z]+\b[^>]*>/gi)) {
      const t = m[0];
      if (/\sfill="(?!none)[^"]+"/.test(t)) expect(t, `${name}: ${t}`).toMatch(/class="f"/);
    }
  });

  it('every alias points at a drawn icon and does not shadow one', () => {
    for (const [alias, target] of Object.entries(ICON_ALIASES)) {
      expect(MVP_ICON_NAMES).toContain(target);
      expect(MVP_ICON_NAMES).not.toContain(alias);
    }
  });

  it('every name resolves; unknown → mission-generic', () => {
    for (const n of ALL_ICON_NAMES) {
      expect(isIconName(n)).toBe(true);
      expect(MVP_ICON_NAMES).toContain(resolveIcon(n));
    }
    expect(resolveIcon('no-such-icon')).toBe('mission-generic');
    expect(resolveIcon('constructor')).toBe('mission-generic');
    expect(iconBody('tehillim')).toBe(ICONS.harp);
  });
});

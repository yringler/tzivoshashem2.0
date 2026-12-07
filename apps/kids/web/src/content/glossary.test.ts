import { parsedSample } from '@th/testing/samples';
import { describe, expect, it } from 'vitest';
import { ALL_ICON_NAMES, resolveIcon } from '../icons/icons.js';
import { ITEMS, SECTIONS, campaignIcon, lookupItem, lookupPossuk, lookupSection, normalise, textDir } from './glossary.js';

describe('normalise', () => {
  it('strips nikud and teamim', () => {
    expect(normalise('וַיֵּשֶׁב')).toBe('וישב');
    expect(normalise('מוֹדֶה אֲנִי')).toBe('מודה אני');
  });
  it('drops geresh/gershayim and quotes, trailing * and colons', () => {
    expect(normalise('י"ב פסוקים')).toBe('יב פסוקים');
    expect(normalise('י״ב פסוקים')).toBe('יב פסוקים');
    expect(normalise("כינוס צבאות ה׳")).toBe('כינוס צבאות ה');
    expect(normalise('Say the 12 Pessukim:')).toBe('say the 12 pessukim');
    expect(normalise('Shacharis*')).toBe('shacharis');
    expect(normalise("Rebbe’s  Kapitel")).toBe('rebbes kapitel');
  });
  it('NFKC + case + spaces', () => {
    expect(normalise('  DAILY Tehillim ')).toBe('daily tehillim');
    expect(normalise('והלכת בדרכיו - יצחק אבינו')).toBe('והלכת בדרכיו יצחק אבינו');
  });
});

describe('lookup', () => {
  const sample = parsedSample();

  it('every fillable item of the sample week has a glossary entry', () => {
    const misses = sample.missions
      .filter((m) => !(m.kind === 'weeklyCheckbox' && (m.disabled || m.mechunachId != null)))
      .filter((m) => lookupItem(m.name, m.campaign).kind !== 'glossary')
      .map((m) => m.name);
    expect(misses).toEqual([]);
  });

  it('every section of the sample week has an entry; the report section is hidden', () => {
    for (const s of sample.sections) expect(lookupSection(s).kind, s).toBe('glossary');
    expect(lookupSection('Report Your Missions Daily').hidden).toBe(true);
    expect(lookupSection('Waking up like a Chayol')).toMatchObject({ he: '', en: 'Morning', icon: 'sunrise' });
  });

  it('Hebrew only for Torah / Yiddish terms: everyday missions and every question are English only', () => {
    expect(lookupItem('נעגל וואסער', null)).toMatchObject({ he: 'נעגל וואסער', en: 'Negel Vasser' });
    expect(lookupItem('Sing Niggun', null)).toMatchObject({ he: 'ניגון', en: 'Niggun' });
    for (const name of ['Homework', 'Bedtime', 'Rebbe Video', 'Weekly Job', 'Learning with Parents', 'Pamphlet Report']) {
      expect(lookupItem(name, null), name).toMatchObject({ kind: 'glossary', he: '' });
    }
    for (const e of ITEMS) {
      expect(e.en, e.names[0]).toBeTruthy();
      expect(e.ask?.he ?? '', e.names[0]).toBe('');
    }
  });

  it('prefix families', () => {
    expect(lookupItem('והלכת בדרכיו - משה רבינו', 'Footsteps')).toMatchObject({ kind: 'glossary', icon: 'footsteps' });
    expect(lookupItem('Learn: Possuk Shema-Words', null)).toMatchObject({ kind: 'glossary', icon: 'medal-scroll' });
  });

  it('name + campaign beats name only', () => {
    expect(lookupItem('Preparations', 'Mivtzoim')).toMatchObject({ kind: 'glossary', icon: 'menorah-box' });
    expect(lookupItem('Preparations', 'Tefilla')).toMatchObject({ kind: 'fallback', icon: 'siddur' });
  });

  it('unknown name → the site text, its direction, and the campaign icon', () => {
    expect(lookupItem('Brand new mission:', 'Chitas')).toEqual({ kind: 'fallback', text: 'Brand new mission', dir: 'ltr', icon: 'three-seforim', ask: null });
    expect(lookupItem('משימה חדשה', 'Unknown-Campaign')).toMatchObject({ kind: 'fallback', dir: 'rtl', icon: 'mission-generic' });
    expect(lookupItem('Something', null).icon).toBe('mission-generic');
    expect(lookupSection('Pesach').icon).toBe('section-generic');
    expect(campaignIcon('Cheshbon-Hanefesh')).toBe('checklist');
  });

  it('text direction from the first strong character', () => {
    expect(textDir('Prepare נעגל וואסער')).toBe('ltr');
    expect(textDir('12 פסוקים')).toBe('rtl');
    expect(textDir('123')).toBe('ltr');
  });

  it('every glossary icon resolves to a drawn icon', () => {
    for (const e of [...ITEMS, ...SECTIONS]) {
      expect(ALL_ICON_NAMES).toContain(e.icon);
      expect(resolveIcon(e.icon)).not.toBe(e.icon === 'mission-generic' ? '' : 'mission-generic');
    }
  });
});

describe('pesukim', () => {
  it('pesukim: Hebrew opening words for the site transliterations, site English kept', () => {
    expect(lookupPossuk('Torah')).toEqual({ he: 'תורה צוה', en: 'Torah' });
    expect(lookupPossuk('Shema')?.he).toBe('שמע ישראל');
    expect(lookupPossuk('Bechol Dor')?.he).toBe('בכל דור ודור');
    expect(lookupPossuk('Something Else')).toBeNull();
  });
});

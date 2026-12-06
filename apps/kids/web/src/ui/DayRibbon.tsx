/** The continuous day strip over the window (design §4.2). */
import { useEffect, useRef } from 'preact/hooks';
import { hebrewDayOfMonth, stripNikud, weekdayLetter } from '../calendar/hebrew.js';
import { S } from '../content/strings.js';
import { Icon } from '../icons/Icon.js';
import { type RibbonChip, buildRibbon, progressFraction } from '../model/ribbon.js';
import { type AppState, dayProgress, moveDay, setDay, useApp, weekKey } from '../store/app.js';
import { Label } from './bits.js';

function Ring(props: { f: number }) {
  const c = 2 * Math.PI * 9;
  return (
    <svg class="ring" viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" fill="none" stroke="#E6E3EE" stroke-width="4" />
      {props.f > 0 ? (
        <circle cx="12" cy="12" r="9" fill="none" stroke="var(--child)" stroke-width="4" stroke-dasharray={`${(c * props.f).toFixed(1)} ${c.toFixed(1)}`} transform="rotate(-90 12 12)" stroke-linecap="round" />
      ) : null}
    </svg>
  );
}

function Chip(props: { c: RibbonChip }) {
  const c = props.c;
  const cls = ['chip', c.isToday ? 'is-today' : '', c.isFuture ? 'is-future' : '', c.isSelected ? 'is-selected' : '', c.isPastWeek ? 'is-past-week' : '', c.isShabbos ? 'is-shabbos' : '']
    .filter(Boolean)
    .join(' ');
  return (
    <button type="button" class={cls} aria-current={c.isSelected ? 'date' : undefined} aria-disabled={c.isFuture} onClick={() => setDay(c.jdn)} data-jdn={c.jdn}>
      <span class="chip__letter" lang="he">
        {weekdayLetter(c.jdn)}
      </span>
      <span class="chip__date" lang="he">
        {hebrewDayOfMonth(c.jdn)}
      </span>
      <span class="chip__mark">
        {c.isFuture ? <Icon name="lock-small" size={20} state="locked" /> : c.isShabbos ? <Icon name="candles" size={22} state={c.progress && c.progress.done ? 'done' : 'empty'} /> : <Ring f={progressFraction(c.progress)} />}
      </span>
      {c.isToday ? <Label t={S.today} class="chip__today" /> : null}
    </button>
  );
}

export function DayRibbon() {
  const weeks = useApp((s: AppState) => {
    const childId = s.childId ?? 0;
    return JSON.stringify(
      buildRibbon(s.window, s.dayJdn, (jdn) => dayProgress(s, childId, jdn)).map((w) => ({
        ...w,
        parsha: s.weeks[weekKey(childId, w.weekStartJdn)]?.week?.parsha ?? null,
      })),
    );
  });
  const list = JSON.parse(weeks) as (ReturnType<typeof buildRibbon>[number] & { parsha: string | null })[];
  const strip = useRef<HTMLDivElement>(null);
  const selected = useApp((s) => s.dayJdn);
  useEffect(() => {
    const el = strip.current?.querySelector<HTMLElement>(`[data-jdn="${selected}"]`);
    el?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [selected]);
  return (
    <div class="ribbon">
      <button type="button" class="icon-btn ribbon__arrow" aria-label={S.prevDay.en} onClick={() => moveDay(-1)}>
        <Icon name="prev" size={32} />
      </button>
      <div class="ribbon__strip" ref={strip}>
        <span class="ribbon__end">
          <Label t={S.thatsAll} />
        </span>
        {list.map((w) => (
          <div class={`ribbon__week ${w.position > 0 ? 'is-past-week' : ''}`} key={w.weekStartJdn}>
            <div class="ribbon__parsha">{w.parsha ? <bdi dir="auto">{stripNikud(w.parsha)}</bdi> : ' '}</div>
            <div class="ribbon__days">
              {w.chips.map((c) => (
                <Chip c={c} key={c.jdn} />
              ))}
            </div>
          </div>
        ))}
      </div>
      <button type="button" class="icon-btn ribbon__arrow" aria-label={S.nextDay.en} onClick={() => moveDay(1)}>
        <Icon name="next" size={32} />
      </button>
    </div>
  );
}

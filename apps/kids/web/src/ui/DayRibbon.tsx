/** The continuous day strip over the window (design §4.2). */
import { useEffect, useRef } from 'preact/hooks';
import { englishDate, englishWeekday, hebrewDate, hebrewDayOfMonth, parshaOfWeek, stripNikud, weekdayLetter, weekdayNameHe } from '../calendar/hebrew.js';
import { S } from '../content/strings.js';
import { Icon } from '../icons/Icon.js';
import { type RibbonChip, buildRibbon, progressFraction } from '../model/ribbon.js';
import { type AppState, dayProgress, moveDay, setDay, useApp, weekKey } from '../store/app.js';
import { Label, ariaText } from './bits.js';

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
  const p = c.progress;
  const extra = c.isFuture
    ? S.notYet
    : p
      ? { he: `${p.done} ${S.starRowOf.he} ${p.total}`, en: `${p.done} ${S.starRowOf.en} ${p.total} done` }
      : null;
  const name = [
    ariaText({ he: `${weekdayNameHe(c.jdn)} ${hebrewDate(c.jdn)}`, en: `${englishWeekday(c.jdn)} ${englishDate(c.jdn)}` }),
    c.isToday ? ariaText(S.today) : '',
    extra ? ariaText(extra) : '',
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <button type="button" class={cls} aria-label={name} aria-current={c.isSelected ? 'date' : undefined} aria-disabled={c.isFuture} onClick={() => setDay(c.jdn)} data-jdn={c.jdn}>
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
  const first = useRef(true);
  useEffect(() => {
    // Centre the chip by scrolling the strip only: scrollIntoView also scrolled the page under the sticky header.
    const box = strip.current;
    const el = box?.querySelector<HTMLElement>(`[data-jdn="${selected}"]`);
    if (!box || !el) return;
    const a = el.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    box.scrollBy({ left: a.left + a.width / 2 - (b.left + b.width / 2), behavior: first.current ? 'auto' : 'smooth' });
    first.current = false;
  }, [selected]);
  return (
    <div class="ribbon">
      <button type="button" class="icon-btn ribbon__arrow" aria-label={ariaText(S.prevDay)} onClick={() => moveDay(-1)}>
        <Icon name="prev" size={32} />
      </button>
      <div class="ribbon__strip" ref={strip}>
        <span class="ribbon__end">
          <Label t={S.thatsAll} />
        </span>
        {list.map((w) => (
          <div class={`ribbon__week ${w.position > 0 ? 'is-past-week' : ''}`} key={w.weekStartJdn}>
            {/* The current week's parsha is in the label above; past weeks name theirs (hebcal until the site answers). */}
            <div class="ribbon__parsha" aria-hidden="true">
              {w.position > 0 ? <bdi dir="auto">{w.parsha ? stripNikud(w.parsha) : (parshaOfWeek(w.weekStartJdn)?.he ?? '')}</bdi> : null}
            </div>
            <div class="ribbon__days">
              {w.chips.map((c) => (
                <Chip c={c} key={c.jdn} />
              ))}
            </div>
          </div>
        ))}
      </div>
      <button type="button" class="icon-btn ribbon__arrow" aria-label={ariaText(S.nextDay)} onClick={() => moveDay(1)}>
        <Icon name="next" size={32} />
      </button>
    </div>
  );
}

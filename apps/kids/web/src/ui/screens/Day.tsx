/** Day view (design §3.4). */
import { weekStartFriday } from '@th/core/jdn';
import { useRef } from 'preact/hooks';
import { englishDate, englishWeekday, hebrewDate, hebrewRange, parshaOfWeek, weekdayNameHe } from '../../calendar/hebrew.js';
import { S } from '../../content/strings.js';
import { offerYesterday } from '../../model/ribbon.js';
import { type AppState, dayModel, dayProgress, imDone, isDayDone, isWeekClosed, moveDay, retryWeek, setDay, useApp, weekKey } from '../../store/app.js';
import { BigButton, Label, SectionHeader, SiteText, ariaText } from '../bits.js';
import { DayRibbon } from '../DayRibbon.js';
import { AnyTile } from '../Tile.js';

/**
 * "פרשת וישב · Vayeishev" and the date range. The Hebrew phrase is one RTL run (so it never reads backwards in
 * English-first mode); the English line is hebcal's transliteration. Before the site sends the week, hebcal's
 * Hebrew name stands in. Hebrew-only mode shows the Hebrew date range instead of the site's English one.
 */
export function WeekLabel(props: { weekStartJdn: number; parsha: string | null; range: string | null }) {
  const mode = useApp((s) => s.prefs.langMode);
  const hc = parshaOfWeek(props.weekStartJdn);
  const he = props.parsha ?? hc?.he ?? null;
  const range = mode === 'he' ? (props.range !== null ? hebrewRange(props.weekStartJdn) : null) : props.range;
  return (
    <div class="week-label">
      {he ? (
        <span class="week-label__parsha label">
          <span class="label__he" lang="he" dir="rtl">
            {S.parsha.he} <bdi class="serif">{he}</bdi>
          </span>
          {hc?.en ? (
            <span class="label__en" lang="en" dir="ltr">
              {hc.en}
            </span>
          ) : null}
        </span>
      ) : null}
      {range ? <SiteText text={range} class="week-label__range" /> : null}
    </div>
  );
}

export function ClosedRibbon() {
  return (
    <div class="closed-ribbon" role="note">
      <Label t={S.weekClosed} />
    </div>
  );
}

export function SkeletonTiles() {
  return (
    <div class="tiles skeleton" aria-label={ariaText(S.loading)}>
      {Array.from({ length: 6 }, (_, i) => (
        <div class="tile tile--skeleton" key={i} />
      ))}
    </div>
  );
}

export function SlotError(props: { error: string }) {
  const net = props.error === 'network';
  return (
    <div class="card status-card">
      <Label t={net ? S.noInternet : S.resting} tag="h2" />
      {!net ? <Label t={S.restingLater} /> : <Label t={S.keepSafe} />}
      <BigButton onClick={retryWeek} t={S.retry} icon="try-again" kind="secondary" />
    </div>
  );
}

function useSwipe(onStep: (delta: number) => void) {
  const start = useRef<{ x: number; y: number } | null>(null);
  return {
    onTouchStart: (e: TouchEvent) => {
      const t = e.touches[0];
      start.current = t ? { x: t.clientX, y: t.clientY } : null;
    },
    onTouchEnd: (e: TouchEvent) => {
      const s = start.current;
      const t = e.changedTouches[0];
      start.current = null;
      if (!s || !t) return;
      const dx = t.clientX - s.x;
      const dy = t.clientY - s.y;
      if (Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) * 0.6) return;
      const rtl = document.documentElement.dir === 'rtl';
      // Finger moving towards the "earlier" side reveals the next day.
      onStep((dx < 0) !== rtl ? 1 : -1);
    },
  };
}

export function DayView() {
  const childId = useApp((s) => s.childId ?? 0);
  const jdn = useApp((s) => s.dayJdn);
  const ws = weekStartFriday(jdn);
  const slot = useApp((s) => s.weeks[weekKey(childId, ws)]);
  const day = useApp((s: AppState) => dayModel(s, childId, jdn));
  const closed = useApp((s) => isWeekClosed(s, childId, ws));
  const done = useApp((s) => isDayDone(s, childId, jdn));
  const yesterday = useApp((s) => offerYesterday(s.window, s.dayJdn, dayProgress(s, childId, s.dayJdn - 1)));
  const celebrated = useApp((s) => s.celebrated);
  const swipe = useSwipe(moveDay);
  const week = slot?.week ?? null;

  return (
    <div class="day">
      <WeekLabel weekStartJdn={ws} parsha={week?.parsha ?? null} range={null} />
      <DayRibbon />
      <main class="day__content" {...swipe}>
        <h1 class="day-title">
          <span lang="he" dir="rtl" class="day-title__he">
            {weekdayNameHe(jdn)} · {hebrewDate(jdn)}
          </span>
          <span lang="en" dir="ltr" class="day-title__en">
            {englishWeekday(jdn)} · {englishDate(jdn)}
          </span>
        </h1>
        {closed ? <ClosedRibbon /> : null}
        {yesterday && !closed ? (
          <div class="banner">
            <Label t={S.fillYesterday} />
            <BigButton onClick={() => setDay(jdn - 1)} t={S.goYesterday} icon="prev" kind="secondary" />
          </div>
        ) : null}
        {!week && slot?.error ? <SlotError error={slot.error} /> : null}
        {!week && !slot?.error ? <SkeletonTiles /> : null}
        {day && day.sections.length === 0 ? (
          <div class="card empty-card">
            <Label t={S.noMissionsToday} />
          </div>
        ) : null}
        {day?.sections.map((sec) => {
          const key = `${childId}:${jdn}:${sec.sectionIndex}`;
          return (
            <section class="section" key={sec.sectionIndex}>
              <SectionHeader name={sec.name} bounce={!!celebrated[key]} />
              <div class="tiles">
                {sec.tiles.map((t) => (
                  <AnyTile weekStartJdn={ws} t={t} key={t.uiKey} />
                ))}
              </div>
            </section>
          );
        })}
        {day ? (
          <div class="done-wrap">
            <BigButton onClick={imDone} t={done ? S.doneAlready : S.imDone} icon="report" kind="done" class={done ? 'is-done' : ''} disabled={closed} />
          </div>
        ) : null}
      </main>
    </div>
  );
}

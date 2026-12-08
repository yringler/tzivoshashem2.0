/** Week view (design §3.5): 3-position switcher, star strip, weekly items, "My Pesukim". */
import { englishWeekdayLetter, hebrewWeekdayLetter } from '../../calendar/hebrew.js';
import { S } from '../../content/strings.js';
import { Icon } from '../../icons/Icon.js';
import { buildStarStrip, buildWeekSections, pesukimItems } from '../../model/weekItems.js';
import { pesukimDone } from '../../model/pesukim.js';
import { weekPosition } from '../../model/window.js';
import { entryFor, markChecked } from '../../store/queue.js';
import { type AppState, isWeekClosed, retryWeek, setWeekTab, store, useApp, weekKey } from '../../store/app.js';
import { ItemName, Label, SectionHeader, ariaText, itemLabel, plainName } from '../bits.js';
import { AnyTile } from '../Tile.js';
import { ClosedRibbon, SkeletonTiles, SlotError, WeekLabel } from './Day.js';

const POSITIONS = [S.thisWeek, S.lastWeek, S.twoWeeksAgo];

function Switcher(props: { ws: number }) {
  const w = useApp((s) => s.window);
  const pos = weekPosition(w, props.ws);
  return (
    <div class="switcher">
      <button type="button" class="icon-btn" aria-label={ariaText(S.lastWeek)} disabled={pos >= 2} onClick={() => setWeekTab(props.ws - 7)}>
        <Icon name="prev" size={32} />
      </button>
      <Label t={POSITIONS[pos] ?? S.thisWeek} class="switcher__label" />
      <button type="button" class="icon-btn" aria-label={ariaText(POSITIONS[pos - 1] ?? S.thisWeek)} disabled={pos <= 0} onClick={() => setWeekTab(props.ws + 7)}>
        <Icon name="next" size={32} />
      </button>
    </div>
  );
}

function StarStrip(props: { childId: number; ws: number }) {
  const rows = useApp((s: AppState) => {
    const week = s.weeks[weekKey(props.childId, props.ws)]?.week;
    if (!week) return null;
    return buildStarStrip(week, s.window.endJdn, (item, jdn) => {
      const cell = item.cells.find((c) => c.jdn === jdn);
      if (!cell || (cell.state !== 'box' && cell.state !== 'number')) return null;
      const e = entryFor(s.queue, props.childId, cell.taskId, jdn);
      if (!e || e.state === 'failed') return null;
      return markChecked(e.mark) ?? true;
    });
  });
  if (!rows || rows.length === 0) return null;
  return (
    <section class="section">
      <h2 class="section-head accent-week">
        <span class="section-head__icon">
          <Icon name="star-must" state="done" size={40} />
        </span>
        <Label t={S.starMissions} />
      </h2>
      <ul class="stars">
        {rows.map((r) => {
          const name = `${plainName(itemLabel(r.item))}, ${r.count} ${S.starRowOf.en} ${r.dots.length}${r.reached ? ', star' : ''}`;
          return (
          <li key={r.item.key}>
            <button type="button" class="star-row" aria-label={name} onClick={() => store.setState({ overlay: { kind: 'starRow', missionKey: r.item.key, weekStartJdn: props.ws } })}>
              <Icon name={itemLabel(r.item).icon} state="done" size={40} />
              <ItemName label={itemLabel(r.item)} class="star-row__name" />
              <span class="dots" aria-hidden="true">
                {r.dots.map((d, i) => {
                  const jdn = r.item.cells[i]?.jdn;
                  return (
                    <span class="dot-col" key={i}>
                      <span class="dot-col__he" lang="he">{jdn === undefined ? '' : hebrewWeekdayLetter(jdn)}</span>
                      <i class={`dot dot--${d}`} />
                      <span class="dot-col__en">{jdn === undefined ? '' : englishWeekdayLetter(jdn)}</span>
                    </span>
                  );
                })}
              </span>
              <span class="star-row__star">{r.reached ? <Icon name="star-big" state="done" size={30} /> : null}</span>
            </button>
          </li>
          );
        })}
      </ul>
    </section>
  );
}

export function WeekView() {
  const childId = useApp((s) => s.childId ?? 0);
  const ws = useApp((s) => s.weekTabStart);
  const slot = useApp((s) => s.weeks[weekKey(childId, ws)]);
  const closed = useApp((s) => isWeekClosed(s, childId, ws));
  const week = slot?.week ?? null;
  const sections = week ? buildWeekSections(week) : [];
  const pesukim = week ? pesukimItems(week) : [];
  return (
    <div class="week">
      <Switcher ws={ws} />
      <WeekLabel weekStartJdn={ws} range={week?.dateRangeLabel ?? null} />
      <main class="day__content">
        {closed ? <ClosedRibbon /> : null}
        {!week && slot?.error ? <SlotError error={slot.error} /> : null}
        {!week && !slot?.error ? <SkeletonTiles /> : null}
        {week ? <StarStrip childId={childId} ws={ws} /> : null}
        {sections.map((sec) => (
          <section class="section" key={sec.sectionIndex}>
            <SectionHeader name={sec.name} />
            <div class="tiles">
              {sec.tiles.map((t) => (
                <AnyTile weekStartJdn={ws} t={t} key={t.uiKey} />
              ))}
            </div>
          </section>
        ))}
        {week && sections.length === 0 ? (
          <div class="card empty-card">
            <Label t={S.nothingThisWeek} />
          </div>
        ) : null}
        {pesukim.length > 0 ? (
          <button type="button" class="pesukim-row" onClick={() => store.setState({ overlay: { kind: 'pesukim', weekStartJdn: ws } })}>
            <Icon name="medal-scroll" state="done" size={44} />
            <Label t={S.myPesukim} />
            <span class="pesukim-row__count" dir="ltr">
              {pesukimDone(pesukim)} <Icon name="tick" size={22} />
            </span>
            <Icon name="next" size={24} />
          </button>
        ) : null}
        {slot?.error && week ? (
          <button type="button" class="link-btn" onClick={retryWeek}>
            <Label t={S.retry} />
          </button>
        ) : null}
      </main>
    </div>
  );
}

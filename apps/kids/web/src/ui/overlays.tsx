/** Sheets and cards over the child screens: help bubble, number pad, celebrations, award cards, etc. */
import { useEffect, useState } from 'preact/hooks';
import { hebrewDayOfMonth, stripNikud, weekdayLetter } from '../calendar/hebrew.js';
import { type Bilingual, lookupPossuk, lookupRank } from '../content/glossary.js';
import { S } from '../content/strings.js';
import { Icon } from '../icons/Icon.js';
import { dailyTile } from '../model/dayItems.js';
import { parsePesukim, type PossukPart } from '../model/pesukim.js';
import { pesukimItems } from '../model/weekItems.js';
import { type Overlay, closeOverlay, confirmThatMany, stateOfTile, submitPad, syncState, tapTile, useApp, valueOfTile, weekKey } from '../store/app.js';
import { BigButton, ItemName, Label, Sheet, SiteText, ariaText, itemLabel, syncView, useModalFocus } from './bits.js';
import { NumberPad, QuotaBar } from './NumberPad.js';

const sameText = (a: string, b: string): boolean => {
  const n = (x: string) => stripNikud(x).normalize('NFKC').replace(/[\s\-־'"׳״.]+/g, '').toLowerCase();
  return n(a) === n(b);
};

function HelpBubble(props: { o: Extract<Overlay, { kind: 'help' }> }) {
  const label = itemLabel(props.o.tile.item);
  const site = props.o.tile.item.name;
  // The site's own name, small, only when it says something the two labels above do not.
  const showSite = label.kind === 'glossary' && !sameText(site, label.he) && !sameText(site, label.en);
  return (
    <Sheet class="help" label={ariaText(S.help)}>
      <Icon name={label.icon} state="done" size={112} />
      <ItemName label={label} class="help__name" />
      {showSite ? <SiteText text={site} class="muted help__site" /> : null}
      <p class="help__text">
        <SiteText text={props.o.tile.item.description || props.o.tile.item.name} />
      </p>
    </Sheet>
  );
}

/** Soft caps: minutes > 300, counts > 100 ask "That many?" once (design §3.6). */
export function softCap(unit: 'kapitelach' | 'minutes' | null, value: number): boolean {
  return unit === 'minutes' ? value > 300 : value > 100;
}

function PadSheet(props: { o: Extract<Overlay, { kind: 'pad' }> }) {
  const t = props.o.tile;
  const label = itemLabel(t.item);
  const quota = t.item.kind === 'weeklyNumber' ? t.item.quota : null;
  const current = useApp((s) => valueOfTile(s, s.childId ?? 0, t));
  const [v, setV] = useState('');
  const [asked, setAsked] = useState(false);
  const shown = v === '' ? (current ?? 0) : Number(v);
  const ok = () => {
    if (v === '' || Number(v) === 0) return submitPad(null);
    const n = Number(v);
    if (!asked && softCap(quota?.unit ?? null, n)) {
      setAsked(true);
      return;
    }
    submitPad(n);
  };
  return (
    <Sheet class="pad-sheet" label={label.kind === 'glossary' ? label.en : label.text}>
      <div class="pad-sheet__head">
        <Icon name={label.icon} state="done" size={56} />
        <span>
          <ItemName label={label} />
          {label.ask ? <Label t={label.ask} class="ask" /> : null}
        </span>
      </div>
      {quota ? <QuotaBar value={shown} amount={quota.amount} /> : null}
      {t.value ? <Label t={{ he: `${S.savedNow.he}: ${t.value}`, en: `${S.savedNow.en}: ${t.value}` }} class="pad__saved" /> : null}
      {asked ? (
        <div class="confirm">
          <Label t={S.thatMany} tag="h3" />
          <span class="confirm__num" dir="ltr">
            {v}
          </span>
          <div class="confirm__row">
            <BigButton onClick={() => submitPad(Number(v))} t={S.yes} kind="primary" />
            <BigButton
              onClick={() => {
                setAsked(false);
                setV('');
              }}
              t={S.no}
              kind="secondary"
            />
          </div>
        </div>
      ) : (
        <NumberPad value={v} onChange={setV} onOk={ok} />
      )}
    </Sheet>
  );
}

function ThatMany(props: { o: Extract<Overlay, { kind: 'thatMany' }> }) {
  return (
    <Sheet class="confirm" onClose={() => confirmThatMany(false)}>
      <Label t={S.thatMany} tag="h2" />
      <span class="confirm__num" dir="ltr">
        {props.o.value}
      </span>
      <div class="confirm__row">
        <BigButton onClick={() => confirmThatMany(true)} t={S.yes} />
        <BigButton onClick={() => confirmThatMany(false)} t={S.no} kind="secondary" />
      </div>
    </Sheet>
  );
}

function Falling() {
  return (
    <div class="falling" aria-hidden="true">
      {Array.from({ length: 10 }, (_, i) => (
        <span class={`falling__star s${i}`} key={i}>
          <Icon name="star-must" state="done" size={28} />
        </span>
      ))}
    </div>
  );
}

function DayDone(props: { o: Extract<Overlay, { kind: 'dayDone' }> }) {
  const child = useApp((s) => s.children?.find((c) => c.id === s.childId) ?? null);
  const ref = useModalFocus(closeOverlay);
  return (
    <div class="celebrate" role="dialog" aria-modal="true" aria-label={ariaText(S.greatJob)} tabIndex={-1} ref={ref} onClick={closeOverlay}>
      <Falling />
      <div class="celebrate__card">
        <Icon name="star-big" state="done" size={128} class="celebrate__star" />
        <h2 class="label">
          <span class="label__he" lang="he" dir="rtl">
            {S.greatJob.he.replace('!', '')}
            {child?.firstHe ? (
              <>
                , <bdi>{child.firstHe}</bdi>
              </>
            ) : null}
            !
          </span>
          <span class="label__en" lang="en" dir="ltr">
            {S.greatJob.en.replace('!', '')}
            {child?.first ? (
              <>
                , <bdi>{child.first}</bdi>
              </>
            ) : null}
            !
          </span>
        </h2>
        <p class="label">
          <span class="label__he" lang="he" dir="rtl">
            {S.reportedToday.he}{' '}
            {props.o.count === 1 ? (
              S.oneMission.he
            ) : (
              <>
                <span dir="ltr">{props.o.count}</span> {S.missionsWord.he}
              </>
            )}
          </span>
          <span class="label__en" lang="en" dir="ltr">
            {S.reportedToday.en} {props.o.count === 1 ? S.oneMission.en : `${props.o.count} ${S.missionsWord.en}`}
          </span>
        </p>
        <BigButton onClick={closeOverlay} t={S.next} icon="next" />
      </div>
    </div>
  );
}

function AwardCard(props: { kind: 'medal' | 'rank'; rank?: string | null }) {
  const ref = useModalFocus(closeOverlay);
  return (
    <div class="celebrate" role="dialog" aria-modal="true" aria-label={ariaText(props.kind === 'medal' ? S.medalAwarded : S.promoted)} tabIndex={-1} ref={ref} onClick={closeOverlay}>
      <Falling />
      <div class="celebrate__card">
        <Icon name={props.kind === 'medal' ? 'medal' : 'rank-chevrons'} state="done" size={128} class="celebrate__star" />
        <Label t={props.kind === 'medal' ? S.medalAwarded : S.promoted} tag="h2" />
        {props.kind === 'rank' && props.rank ? (
          <p class="award__rank">{lookupRank(props.rank) ? <Label t={lookupRank(props.rank) ?? { he: '', en: '' }} /> : <bdi dir="auto">{props.rank}</bdi>}</p>
        ) : null}
        <BigButton onClick={closeOverlay} t={S.next} icon="next" />
      </div>
    </div>
  );
}

function SavedBubble() {
  useEffect(() => {
    const t = setTimeout(closeOverlay, 2600);
    return () => clearTimeout(t);
  }, []);
  return (
    <Sheet class="bubble" label={ariaText(S.savedAskParent)}>
      <Icon name="grown-up" state="done" size={56} />
      <Label t={S.savedAskParent} />
    </Sheet>
  );
}

function StarRowSheet(props: { o: Extract<Overlay, { kind: 'starRow' }> }) {
  const childId = useApp((s) => s.childId ?? 0);
  const week = useApp((s) => s.weeks[weekKey(childId, props.o.weekStartJdn)]?.week ?? null);
  const states = useApp((s) => {
    if (!week) return '';
    const item = week.items.find((i) => i.key === props.o.missionKey);
    if (item?.kind !== 'daily') return '';
    return item.cells.map((c) => {
      const t = dailyTile(item, c.jdn);
      if (!t || c.jdn > s.window.endJdn) return 'future';
      return stateOfTile(s, childId, props.o.weekStartJdn, t);
    }).join(',');
  });
  const item = week?.items.find((i) => i.key === props.o.missionKey);
  if (!week || item?.kind !== 'daily') return null;
  const st = states.split(',');
  const label = itemLabel(item);
  return (
    <Sheet class="star-sheet" label={label.kind === 'glossary' ? label.en : label.text}>
      <div class="pad-sheet__head">
        <Icon name={label.icon} state="done" size={56} />
        <ItemName label={label} />
      </div>
      <div class="week-days">
        {item.cells.map((c, i) => {
          const t = dailyTile(item, c.jdn);
          const s = st[i] ?? 'locked';
          const disabled = !t || s === 'future' || c.state === 'unavailable';
          return (
            <button type="button" key={c.jdn} class={`week-day tile--${s} ${c.state === 'unavailable' ? 'is-off' : ''}`} disabled={disabled} onClick={() => t && t.kind === 'dailyCheck' && tapTile(props.o.weekStartJdn, t)}>
              <span lang="he" class="chip__letter">
                {weekdayLetter(c.jdn)}
              </span>
              <span lang="he" class="chip__date">
                {hebrewDayOfMonth(c.jdn)}
              </span>
              <span class="week-day__mark">
                {s === 'saved' ? <Icon name="tick" size={28} /> : s === 'held' ? <Icon name="take-back" size={26} /> : s === 'saving' ? <span class="spinner" /> : s === 'failed' ? <Icon name="try-again" size={26} /> : s === 'future' || s === 'locked' ? <Icon name="lock-small" size={22} state="locked" /> : null}
              </span>
            </button>
          );
        })}
      </div>
    </Sheet>
  );
}

const PART_LABEL: Record<PossukPart, Bilingual> = { words: S.pesukimWords, translation: S.pesukimTranslation, explanation: S.pesukimExplanation };

function PesukimSheet(props: { o: Extract<Overlay, { kind: 'pesukim' }> }) {
  const childId = useApp((s) => s.childId ?? 0);
  const week = useApp((s) => s.weeks[weekKey(childId, props.o.weekStartJdn)]?.week ?? null);
  if (!week) return null;
  const items = pesukimItems(week);
  const parsed = parsePesukim(items);
  return (
    <Sheet class="pesukim" label={ariaText(S.myPesukim)}>
      <Label t={S.myPesukim} tag="h2" />
      {parsed ? (
        <ul class="pesukim__list">
          {parsed.map((p) => (
            <li key={p.name} class="possuk">
              {lookupPossuk(p.name) ? (
                <Label t={lookupPossuk(p.name) ?? { he: '', en: p.name }} class="possuk__name" />
              ) : (
                <bdi dir="auto" class="possuk__name">
                  {p.name}
                </bdi>
              )}
              <span class="possuk__stars">
                {(['words', 'translation', 'explanation'] as const).map((part) => (
                  <span key={part} class={`possuk__part ${p.parts[part] ? 'is-done' : ''}`} title={PART_LABEL[part].en}>
                    <Icon name="star-must" state={p.parts[part] ? 'done' : 'locked'} size={26} />
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <ul class="pesukim__list">
          {items.map((i) => (
            <li key={i.key}>
              {i.checked ? <Icon name="tick" size={22} /> : null} <SiteText text={i.name} />
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

function SyncSheet() {
  const st = useApp(syncState);
  const { icon, text: t } = syncView(st);
  return (
    <Sheet class="bubble" label={ariaText(t)}>
      <Icon name={icon} state="done" size={96} />
      <Label t={t} tag="h2" />
      {st === 'off' ? <Label t={S.keepSafe} /> : null}
    </Sheet>
  );
}

function NoInternet() {
  return (
    <Sheet class="bubble" label={ariaText(S.noInternet)}>
      <Icon name="cloud-off" state="done" size={96} />
      <Label t={S.noInternet} tag="h2" />
      <Label t={S.keepSafe} />
      <BigButton onClick={closeOverlay} t={S.okButton} />
    </Sheet>
  );
}

export function Overlays() {
  const o = useApp((s) => s.overlay);
  if (!o) return null;
  switch (o.kind) {
    case 'help':
      return <HelpBubble o={o} />;
    case 'pad':
      return <PadSheet o={o} key={o.tile.uiKey} />;
    case 'thatMany':
      return <ThatMany o={o} />;
    case 'dayDone':
      return <DayDone o={o} />;
    case 'medal':
      return <AwardCard kind="medal" />;
    case 'rank':
      return <AwardCard kind="rank" rank={o.name} />;
    case 'saved':
      return <SavedBubble />;
    case 'starRow':
      return <StarRowSheet o={o} />;
    case 'pesukim':
      return <PesukimSheet o={o} />;
    case 'sync':
      return <SyncSheet />;
    case 'noInternet':
      return <NoInternet />;
  }
}

/** Mission tiles (design §3.4 tile states, §3.6 filling each kind). */
import { S } from '../content/strings.js';
import type { Jdn } from '../contract.js';
import { Icon, type IconState } from '../icons/Icon.js';
import type { DayTile } from '../model/dayItems.js';
import type { TileState } from '../model/tileState.js';
import { type AppState, bumpCounter, openPad, stateOfTile, store, tapTile, tileUiKey, useApp, valueOfTile } from '../store/app.js';
import { ItemName, Label, ariaText, itemLabel, itemText } from './bits.js';

/** "<item>: <action>" in both languages, for a control's accessible name. */
function bothOf(label: ReturnType<typeof itemLabel>, action: { he: string; en: string }): { he: string; en: string } {
  const n = itemText(label);
  return { he: `${n.he}: ${action.he}`, en: n.en ? `${n.en}: ${action.en}` : '' };
}

function iconState(st: TileState): IconState {
  return st === 'saved' ? 'done' : st === 'locked' ? 'locked' : 'empty';
}

function useTile(weekStartJdn: Jdn, t: DayTile) {
  return useApp((s: AppState) => {
    const childId = s.childId ?? 0;
    const key = tileUiKey(childId, t);
    const st = stateOfTile(s, childId, weekStartJdn, t);
    const value = valueOfTile(s, childId, t);
    const pop = s.justSaved[key] ?? 0;
    const wiggle = s.wiggle[key] ?? 0;
    return `${st}|${value ?? ''}|${pop}|${wiggle}`;
  });
}

function parse(sig: string): { st: TileState; value: number | null; pop: number; wiggle: number } {
  const [st, v, pop, wiggle] = sig.split('|');
  return { st: st as TileState, value: v ? Number(v) : null, pop: Number(pop), wiggle: Number(wiggle) };
}

function Badge(props: { st: TileState }) {
  switch (props.st) {
    case 'held':
      return (
        <span class="tile__badge badge--held" title={S.justTapped.en}>
          <Icon name="take-back" size={28} />
        </span>
      );
    case 'saving':
      return (
        <span class="tile__badge badge--saving" title={S.saving.en}>
          <span class="spinner" aria-hidden="true" />
        </span>
      );
    case 'saved':
      return (
        <span class="tile__badge badge--saved" title={S.saved.en}>
          <Icon name="tick" size={30} class="tick-draw" />
        </span>
      );
    case 'failed':
      return (
        <span class="tile__badge badge--failed" title={S.tryAgain.en}>
          <Icon name="try-again" size={30} />
        </span>
      );
    case 'locked':
      return (
        <span class="tile__badge badge--locked">
          <Icon name="lock-small" size={24} />
        </span>
      );
    default:
      return null;
  }
}

function HelpButton(props: { t: DayTile }) {
  const name = itemText(itemLabel(props.t.item));
  return (
    <button
      type="button"
      class="tile__help"
      aria-label={ariaText({ he: `${S.help.he}: ${name.he}`, en: name.en ? `${S.help.en}: ${name.en}` : '' })}
      onClick={(e) => {
        e.stopPropagation();
        store.setState({ overlay: { kind: 'help', tile: props.t } });
      }}
    >
      <span class="tile__help-dot" aria-hidden="true">
        ?
      </span>
    </button>
  );
}

/** The tile's state for screen readers (the badges are pictures only). */
function SrState(props: { st: TileState }) {
  const t = props.st === 'locked' ? S.notYet : stateText(props.st);
  return t ? <span class="sr-only">{ariaText(t)}</span> : null;
}

function stateText(st: TileState) {
  return st === 'held' ? S.justTapped : st === 'saving' ? S.saving : st === 'saved' ? S.saved : st === 'failed' ? S.tryAgain : null;
}

/** Daily box / weekly checkbox: one big tap tile. */
export function CheckTile(props: { weekStartJdn: Jdn; t: DayTile }) {
  const { st, pop, wiggle } = parse(useTile(props.weekStartJdn, props.t));
  const label = itemLabel(props.t.item);
  const sub = stateText(st);
  return (
    <div class={`tile tile--${st} ${pop ? 'is-pop' : ''} ${wiggle ? 'is-wiggle' : ''}`} key={`${pop}-${wiggle}`}>
      <button
        type="button"
        class="tile__main"
        aria-pressed={st === 'saved' || st === 'held' || st === 'saving'}
        onClick={() => tapTile(props.weekStartJdn, props.t)}
      >
        <span class="tile__icon">
          <Icon name={label.icon} state={iconState(st)} size={64} />
        </span>
        <ItemName label={label} class="tile__label" />
        {st === 'failed' && sub ? <Label t={sub} class="tile__state" /> : null}
        {st !== 'failed' ? <SrState st={st} /> : null}
      </button>
      {props.t.item.mandatory ? (
        <span class="tile__star" title={S.mandatory.en}>
          <Icon name="star-must" state="done" size={22} />
        </span>
      ) : null}
      <Badge st={st} />
      <HelpButton t={props.t} />
    </div>
  );
}

function Tally(props: { n: number }) {
  if (props.n <= 0 || props.n > 12) return null;
  return (
    <span class="tally" aria-hidden="true">
      {Array.from({ length: props.n }, (_, i) => (
        <i key={i} />
      ))}
    </span>
  );
}

/** Daily number (12 Pesukim): − / + counter. */
export function CounterTile(props: { weekStartJdn: Jdn; t: DayTile }) {
  const { st, value, pop, wiggle } = parse(useTile(props.weekStartJdn, props.t));
  const label = itemLabel(props.t.item);
  const ask = label.ask ?? S.howManyTimes;
  const v = value ?? 0;
  const locked = st === 'locked';
  return (
    <div class={`tile tile--wide counter tile--${st} ${pop ? 'is-pop' : ''} ${wiggle ? 'is-wiggle' : ''}`} key={`${pop}-${wiggle}`}>
      <div class="counter__head">
        <span class="tile__icon">
          <Icon name={label.icon} state={iconState(v > 0 ? 'saved' : st)} size={56} />
        </span>
        <span>
          <ItemName label={label} class="tile__label" />
          <Label t={ask} class="ask" />
          <SrState st={st} />
        </span>
      </div>
      <div class="counter__row">
        <button type="button" class="round-btn" aria-label={ariaText(bothOf(label, S.less))} disabled={locked} onClick={() => bumpCounter(props.weekStartJdn, props.t, -1)}>
          <Icon name="minus" size={36} />
        </button>
        <span class="counter__value" dir="ltr" aria-live="polite">
          {v}
        </span>
        <button type="button" class="round-btn" aria-label={ariaText(bothOf(label, S.more))} disabled={locked} onClick={() => bumpCounter(props.weekStartJdn, props.t, 1)}>
          <Icon name="plus" size={36} />
        </button>
      </div>
      <Tally n={v} />
      <Badge st={st} />
      <HelpButton t={props.t} />
    </div>
  );
}

/** Weekly number: opens the number pad. */
export function NumberTile(props: { weekStartJdn: Jdn; t: DayTile }) {
  const { st, value, pop, wiggle } = parse(useTile(props.weekStartJdn, props.t));
  const label = itemLabel(props.t.item);
  const quota = props.t.item.kind === 'weeklyNumber' ? props.t.item.quota : null;
  const v = value ?? 0;
  return (
    <div class={`tile tile--wide numtile tile--${st} ${pop ? 'is-pop' : ''} ${wiggle ? 'is-wiggle' : ''}`} key={`${pop}-${wiggle}`}>
      <button type="button" class="tile__main numtile__main" onClick={() => openPad(props.weekStartJdn, props.t)}>
        <span class="tile__icon">
          <Icon name={label.icon} state={iconState(v > 0 ? 'saved' : st)} size={56} />
        </span>
        <ItemName label={label} class="tile__label" />
        <span class="numtile__value" dir="ltr">
          {value ?? '–'}
          {quota ? <small> / {quota.amount}</small> : null}
        </span>
        <SrState st={st} />
      </button>
      {props.t.item.mandatory ? (
        <span class="tile__star">
          <Icon name="star-must" state="done" size={22} />
        </span>
      ) : null}
      <Badge st={st} />
      <HelpButton t={props.t} />
    </div>
  );
}

export function AnyTile(props: { weekStartJdn: Jdn; t: DayTile }) {
  switch (props.t.kind) {
    case 'dailyCheck':
    case 'weeklyCheck':
      return <CheckTile {...props} />;
    case 'dailyNumber':
      return <CounterTile {...props} />;
    case 'weeklyNumber':
      return <NumberTile {...props} />;
  }
}

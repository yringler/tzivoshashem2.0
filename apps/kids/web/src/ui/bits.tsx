/** Small shared components: two-line labels, item/section labels, avatar, sync cloud, header, tabs, sheets. */
import type { ComponentChildren } from 'preact';
import { useEffect, useRef } from 'preact/hooks';
import { type Bilingual, type ItemLabel, type SectionLabel, lookupItem, lookupSection } from '../content/glossary.js';
import { S } from '../content/strings.js';
import type { KidChild, KidsItem } from '../contract.js';
import { Icon } from '../icons/Icon.js';
import { CHILD_COLOURS } from '../prefs.js';
import { type SyncState, closeOverlay, goPicker, openParentGate, setTab, store, syncState, toast, toggleMute, useApp } from '../store/app.js';

/**
 * Hebrew line + English line, each with its own lang/dir; order and size come from CSS (design §5.3). UI strings
 * have only the English line; mission and section names may have both.
 */
export function Label(props: { t: Bilingual; class?: string; tag?: 'div' | 'span' | 'p' | 'h1' | 'h2' | 'h3' }) {
  const Tag = props.tag ?? 'span';
  return (
    <Tag class={`label ${props.class ?? ''}`}>
      {props.t.he ? (
        <span class="label__he" lang="he" dir="rtl">
          {props.t.he}
        </span>
      ) : null}
      {props.t.en ? (
        <span class="label__en" lang="en" dir="ltr">
          {props.t.en}
        </span>
      ) : null}
    </Tag>
  );
}

/** One accessible name from a bilingual string: English, then the Hebrew name if there is one. */
export function ariaText(t: Bilingual): string {
  return [t.en, t.he].filter(Boolean).join(' · ');
}

/** A mission's name as one plain string (English when the glossary has it, otherwise the site's text). */
export function plainName(l: ItemLabel): string {
  return l.kind === 'glossary' ? l.en || l.he : l.text;
}

/** Site text (names, descriptions, parsha) always goes through <bdi dir="auto">. */
export function SiteText(props: { text: string; class?: string }) {
  return (
    <bdi dir="auto" class={props.class}>
      {props.text}
    </bdi>
  );
}

export function itemLabel(item: KidsItem): ItemLabel {
  return lookupItem(item.name, item.campaign);
}

/** Plain bilingual text of an item label (fallback names have only the site's text). */
export function itemText(l: ItemLabel): Bilingual {
  return l.kind === 'glossary' ? { he: l.he, en: l.en } : { he: l.text, en: '' };
}

export function ItemName(props: { label: ItemLabel; class?: string }) {
  const l = props.label;
  if (l.kind === 'glossary') return <Label t={{ he: l.he, en: l.en }} class={props.class} />;
  return (
    <span class={`label label--fallback ${props.class ?? ''}`}>
      <bdi dir={l.dir} class="label__site">
        {l.text}
      </bdi>
    </span>
  );
}

export function SectionHeader(props: { name: string; bounce?: boolean; extra?: ComponentChildren }) {
  const l: SectionLabel = lookupSection(props.name);
  if (l.hidden) return null;
  return (
    <h2 class={`section-head accent-${l.accent} ${props.bounce ? 'is-bounce' : ''}`}>
      <span class="section-head__icon">
        <Icon name={l.icon} state="done" size={40} />
        {props.bounce ? <span class="burst" aria-hidden="true" /> : null}
      </span>
      {l.kind === 'glossary' ? <Label t={{ he: l.he, en: l.en }} /> : <bdi dir={l.dir}>{l.text}</bdi>}
      {props.extra}
    </h2>
  );
}

export function childColour(childId: number): string {
  const i = store.getState().prefs.childColours[String(childId)] ?? 0;
  return CHILD_COLOURS[i] ?? CHILD_COLOURS[0];
}

export function avatarLetter(c: KidChild): string {
  return [...(c.first || c.firstHe || '?')][0]?.toUpperCase() ?? '?';
}

export function Avatar(props: { child: KidChild; size?: 'big' | 'small'; greyed?: boolean }) {
  const colour = childColour(props.child.id);
  const letter = avatarLetter(props.child);
  return (
    <span class={`avatar avatar--${props.size ?? 'small'} ${props.greyed ? 'is-grey' : ''}`} data-colour={colour}>
      <svg viewBox="0 0 64 64" aria-hidden="true" class="avatar__disc">
        <circle cx="32" cy="32" r="29" fill={props.greyed ? '#C9C6D6' : colour} stroke="currentColor" stroke-width="3" />
      </svg>
      <span class="avatar__letter" dir="auto">
        {letter}
      </span>
    </span>
  );
}

export function ChildName(props: { child: KidChild }) {
  const c = props.child;
  return <Label t={{ he: c.firstHe, en: c.first }} class="child-name" />;
}

const SYNC_VIEW: Record<SyncState, { icon: string; text: Bilingual }> = {
  ok: { icon: 'cloud-ok', text: S.syncOk },
  sending: { icon: 'cloud-sending', text: S.syncSending },
  waiting: { icon: 'cloud-waiting', text: S.syncWaiting },
  problem: { icon: 'cloud-problem', text: S.syncProblem },
  off: { icon: 'cloud-off', text: S.syncOff },
};

export const syncView = (st: SyncState): { icon: string; text: Bilingual } => SYNC_VIEW[st];

export function SyncCloud() {
  const st = useApp(syncState);
  const { icon, text } = syncView(st);
  return (
    <button type="button" class={`icon-btn cloud cloud--${st}`} aria-label={ariaText(text)} onClick={() => store.setState({ overlay: { kind: 'sync' } })}>
      <Icon name={icon} state="done" size={44} />
    </button>
  );
}

export function Header() {
  const child = useApp((s) => s.children?.find((c) => c.id === s.childId) ?? null);
  const many = useApp((s) => (s.children?.length ?? 0) > 1);
  const muted = useApp((s) => s.prefs.muted);
  if (!child) return null;
  return (
    <header class="app-header" style={{ '--child': childColour(child.id) }}>
      <button type="button" class="header-child" onClick={many ? goPicker : undefined} disabled={!many} aria-label={many ? ariaText(S.switchChild) : undefined}>
        <Avatar child={child} />
        <ChildName child={child} />
      </button>
      <span class="header-tools">
        <SyncCloud />
        <button type="button" class="icon-btn" aria-label={ariaText(S.sound)} aria-pressed={!muted} onClick={toggleMute}>
          <Icon name={muted ? 'sound-off' : 'sound-on'} state="done" size={40} />
        </button>
        <ParentLock small />
      </span>
    </header>
  );
}

/** The lock that opens the parent gate: press and hold for 2 s (design §9.1). */
export function ParentLock(props: { small?: boolean }) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancel = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);
  return (
    <button
      type="button"
      class={`icon-btn parent-lock ${props.small ? 'is-small' : ''}`}
      aria-label={ariaText(S.holdForGrownUps)}
      title={S.holdForGrownUps.en}
      onPointerDown={(e) => {
        (e.currentTarget as HTMLElement).classList.add('is-holding');
        cancel();
        timer.current = setTimeout(() => {
          timer.current = null;
          openParentGate();
        }, 2000);
      }}
      onPointerUp={(e) => {
        (e.currentTarget as HTMLElement).classList.remove('is-holding');
        // Let go early: say how it works (a title never shows on touch).
        if (timer.current) toast(S.holdForGrownUps);
        cancel();
      }}
      onPointerLeave={(e) => {
        (e.currentTarget as HTMLElement).classList.remove('is-holding');
        cancel();
      }}
      onPointerCancel={(e) => {
        (e.currentTarget as HTMLElement).classList.remove('is-holding');
        cancel();
      }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        // Keyboard: hold Enter/Space for 2 s as well (auto-repeat keeps it pressed).
        if ((e.key === 'Enter' || e.key === ' ') && !timer.current) {
          (e.currentTarget as HTMLElement).classList.add('is-holding');
          timer.current = setTimeout(() => {
            timer.current = null;
            openParentGate();
          }, 2000);
        }
      }}
      onKeyUp={(e) => {
        (e.currentTarget as HTMLElement).classList.remove('is-holding');
        if (timer.current) toast(S.holdForGrownUps);
        cancel();
      }}
    >
      <Icon name="parent-key" state="done" size={props.small ? 36 : 48} />
    </button>
  );
}

export function BottomTabs() {
  const tab = useApp((s) => s.tab);
  return (
    <nav class="tabs" aria-label="tabs">
      <button type="button" class={`tab ${tab === 'day' ? 'is-on' : ''}`} aria-pressed={tab === 'day'} onClick={() => setTab('day')}>
        <Icon name="today-sun" state={tab === 'day' ? 'done' : 'empty'} size={36} />
        <Label t={S.dayTab} />
      </button>
      <button type="button" class={`tab ${tab === 'week' ? 'is-on' : ''}`} aria-pressed={tab === 'week'} onClick={() => setTab('week')}>
        <Icon name="week-star" state={tab === 'week' ? 'done' : 'empty'} size={36} />
        <Label t={S.weekTab} />
      </button>
    </nav>
  );
}

export function Toast() {
  const t = useApp((s) => s.toast);
  if (!t) return null;
  return (
    <div class="toast" role="status" key={t.id}>
      <Label t={t.text} />
    </div>
  );
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])';

/**
 * Keeps keyboard focus inside a modal while it is open and gives it back to whatever opened it on close
 * (WAI-ARIA dialog pattern). Returns a ref for the dialog element.
 */
export function useModalFocus(onEscape: (() => void) | null) {
  const ref = useRef<HTMLDivElement>(null);
  const escape = useRef(onEscape);
  escape.current = onEscape;
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && escape.current) {
        escape.current();
        return;
      }
      if (e.key !== 'Tab' || !ref.current) return;
      const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
      const first = items[0];
      const last = items.at(-1);
      if (!first || !last) {
        e.preventDefault();
        ref.current.focus();
        return;
      }
      const active = document.activeElement;
      const inside = active instanceof Node && ref.current.contains(active);
      if (e.shiftKey && (active === first || active === ref.current || !inside)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !inside)) {
        e.preventDefault();
        first.focus();
      }
    };
    addEventListener('keydown', onKey);
    return () => {
      removeEventListener('keydown', onKey);
      // Back to the control that opened it (if it is still on the page and nothing else took focus).
      if (opener && opener.isConnected) setTimeout(() => {
        if (!document.activeElement || document.activeElement === document.body) opener.focus();
      }, 0);
    };
  }, []);
  return ref;
}

/** A modal sheet over the screen; tap outside or the close button to dismiss. */
export function Sheet(props: { children: ComponentChildren; onClose?: () => void; class?: string; label?: string; noClose?: boolean }) {
  const close = props.onClose ?? closeOverlay;
  const ref = useModalFocus(props.noClose ? null : close);
  return (
    <div class="sheet-backdrop" onClick={(e) => e.target === e.currentTarget && !props.noClose && close()}>
      <div class={`sheet ${props.class ?? ''}`} role="dialog" aria-modal="true" aria-label={props.label} tabIndex={-1} ref={ref}>
        {props.noClose ? null : (
          <button type="button" class="icon-btn sheet__close" aria-label={ariaText(S.close)} onClick={close}>
            <Icon name="plus" size={28} class="close-x" />
          </button>
        )}
        {props.children}
      </div>
    </div>
  );
}

export function BigButton(props: { onClick: () => void; t: Bilingual; icon?: string; kind?: 'primary' | 'secondary' | 'done'; disabled?: boolean; class?: string }) {
  return (
    <button type="button" class={`big-btn big-btn--${props.kind ?? 'primary'} ${props.class ?? ''}`} onClick={props.onClick} disabled={props.disabled}>
      {props.icon ? <Icon name={props.icon} state="done" size={40} /> : null}
      <Label t={props.t} />
    </button>
  );
}

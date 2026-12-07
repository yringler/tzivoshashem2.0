/** <Icon name="pushka" state="done" />: one drawing, three renderings via CSS (design §7.1). */
import { DIRECTIONAL_ICONS, iconBody, resolveIcon } from './icons.js';

export type IconState = 'empty' | 'done' | 'locked' | 'plain';

export function Icon(props: { name: string; state?: IconState; size?: number; class?: string; label?: string }) {
  const drawn = resolveIcon(props.name);
  const cls = ['icon', `icon--${props.state ?? 'plain'}`, `icon-${drawn}`, DIRECTIONAL_ICONS.has(drawn) ? 'icon--mirror' : '', props.class ?? '']
    .filter(Boolean)
    .join(' ');
  return (
    <svg
      class={cls}
      viewBox="0 0 64 64"
      width={props.size ?? 64}
      height={props.size ?? 64}
      fill="none"
      stroke="currentColor"
      stroke-width="3"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden={props.label ? undefined : 'true'}
      role={props.label ? 'img' : undefined}
      aria-label={props.label}
      focusable="false"
      // Compile-time constants only (icons/drawings.ts), guarded by icons.test.ts.
      dangerouslySetInnerHTML={{ __html: iconBody(props.name) }}
    />
  );
}

/** Who's filling out? (design §3.3) */
import { lookupRank } from '../../content/glossary.js';
import { S } from '../../content/strings.js';
import { Icon } from '../../icons/Icon.js';
import { pickerOrder } from '../../prefs.js';
import { selectChild, useApp } from '../../store/app.js';
import { Avatar, ChildName, Label, ParentLock } from '../bits.js';

function rankChevrons(ord: number | null): number {
  if (ord === null) return 1;
  return Math.max(1, Math.min(3, Math.ceil(ord / 3)));
}

export function Picker() {
  const children = useApp((s) => s.children ?? []);
  const last = useApp((s) => s.prefs.lastChildId);
  const noMissions = useApp((s) => s.noMissions);
  const ordered = pickerOrder(children, last);
  return (
    <main class="picker">
      <Label t={S.whoIsFilling} tag="h1" class="screen-title" />
      <ul class="picker__list">
        {ordered.map((c) => {
          const none = noMissions[String(c.id)] === true;
          return (
            <li key={c.id}>
              <button type="button" class={`picker__child ${none ? 'is-none' : ''}`} onClick={() => selectChild(c.id)}>
                <Avatar child={c} size="big" greyed={none} />
                <ChildName child={c} />
                {none ? (
                  <Label t={S.noMissions} class="picker__none" />
                ) : (
                  <span class="rank">
                    <span class="rank__chevrons" dir="ltr" aria-hidden="true">
                      {Array.from({ length: rankChevrons(c.rankOrd) }, (_, i) => (
                        <Icon name="rank-chevrons" size={18} state="done" key={i} />
                      ))}
                    </span>
                    {lookupRank(c.rank) ? <Label t={lookupRank(c.rank) ?? { he: '', en: '' }} class="rank__name" /> : <bdi dir="auto">{c.rank}</bdi>}
                  </span>
                )}
                {c.id === last && ordered.length > 1 ? <Label t={S.lastTime} class="picker__last" /> : null}
              </button>
            </li>
          );
        })}
      </ul>
      <div class="picker__lock">
        <ParentLock />
      </div>
    </main>
  );
}

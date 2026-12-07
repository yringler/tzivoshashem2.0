/** Ask a parent, the missions are resting, and the Shabbos / Yom Tov screen (design §3.8, §4.4). */
import { S } from '../../content/strings.js';
import { Icon } from '../../icons/Icon.js';
import { parentFixesIt, retryAll } from '../../store/app.js';
import { BigButton, Label } from '../bits.js';

export function AskParent(props: { reason: 'signed_out' | 'connect' }) {
  return (
    <main class="status-screen">
      <Icon name="grown-up" state="done" size={128} />
      <Label t={props.reason === 'connect' ? S.askParentConnect : S.askParentSignIn} tag="h1" class="screen-title" />
      <BigButton onClick={parentFixesIt} t={S.imGrownUp} kind="secondary" />
    </main>
  );
}

export function Resting() {
  return (
    <main class="status-screen">
      <Icon name="resting" state="done" size={128} />
      <Label t={S.resting} tag="h1" class="screen-title" />
      <Label t={S.restingLater} />
      <BigButton onClick={retryAll} t={S.retry} icon="try-again" />
    </main>
  );
}

/** Still screen: no buttons, sound, animation or network activity. */
export function ShabbosLock(props: { kind: 'shabbos' | 'yomtov' }) {
  const shabbos = props.kind === 'shabbos';
  return (
    <main class="status-screen shabbos-screen">
      <div class="shabbos-candles">
        <Icon name="candles" state="done" size={120} />
      </div>
      <h1 class="shabbos-title">
        <span lang="he" dir="rtl" class="label__he">
          {shabbos ? S.goodShabbos.he : S.goodYomTov.he}
        </span>
        <span lang="he" dir="rtl" class="label__he">
          {shabbos ? S.gutShabbos.he : S.gutYomTov.he}
        </span>
        <span lang="en" dir="ltr" class="label__en">
          {shabbos ? S.goodShabbos.en : S.goodYomTov.en}
        </span>
      </h1>
      <Label t={shabbos ? S.seeYouShabbos : S.seeYouYomTov} />
    </main>
  );
}

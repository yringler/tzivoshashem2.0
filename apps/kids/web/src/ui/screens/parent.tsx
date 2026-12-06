/** Parent gate and parent area (design §9.1). Friction for small children, not security. */
import { useEffect, useMemo, useState } from 'preact/hooks';
import { S, numberWords } from '../../content/strings.js';
import { Icon } from '../../icons/Icon.js';
import { closeParent, parentGatePassed, setLangMode, signOut, toggleMute, useApp } from '../../store/app.js';
import { Label, Sheet } from '../bits.js';
import { NumberPad } from '../NumberPad.js';

const IDLE_MS = 2 * 60_000;
const LOCKOUT_MS = 60_000;
let wrongTries = 0;
let lockedUntil = 0;

function useIdleClose(): void {
  useEffect(() => {
    let t = setTimeout(closeParent, IDLE_MS);
    const bump = () => {
      clearTimeout(t);
      t = setTimeout(closeParent, IDLE_MS);
    };
    addEventListener('pointerdown', bump);
    addEventListener('keydown', bump);
    const hide = () => document.visibilityState === 'hidden' && closeParent();
    document.addEventListener('visibilitychange', hide);
    return () => {
      clearTimeout(t);
      removeEventListener('pointerdown', bump);
      removeEventListener('keydown', bump);
      document.removeEventListener('visibilitychange', hide);
    };
  }, []);
}

export function ParentGate() {
  useIdleClose();
  const lang = useApp((s) => (s.prefs.langMode === 'en-he' ? 'en' : 'he'));
  const [n, setN] = useState(() => 11 + Math.floor(Math.random() * 89));
  const [value, setValue] = useState('');
  const [wrong, setWrong] = useState(false);
  const [, force] = useState(0);
  const words = useMemo(() => numberWords(n, lang), [n, lang]);
  const locked = Date.now() < lockedUntil;
  useEffect(() => {
    if (!locked) return;
    const t = setTimeout(() => force((x) => x + 1), lockedUntil - Date.now() + 50);
    return () => clearTimeout(t);
  }, [locked]);
  const ok = () => {
    if (Number(value) === n) {
      wrongTries = 0;
      parentGatePassed();
      return;
    }
    wrongTries++;
    setWrong(true);
    setValue('');
    setN(11 + Math.floor(Math.random() * 89));
    if (wrongTries >= 3) {
      wrongTries = 0;
      lockedUntil = Date.now() + LOCKOUT_MS;
    }
  };
  return (
    <Sheet onClose={closeParent} class="gate" label={S.parentArea.en}>
      <Icon name="grown-up" state="done" size={56} />
      {locked ? (
        <Label t={S.gateLocked} tag="h2" />
      ) : (
        <>
          <Label t={S.typeNumber} tag="h2" />
          <p class="gate__words" lang={lang} dir={lang === 'he' ? 'rtl' : 'ltr'}>
            {words}
          </p>
          {wrong ? <Label t={S.wrongTryAgain} class="error" /> : null}
          <NumberPad value={value} onChange={setValue} onOk={ok} maxDigits={2} />
        </>
      )}
    </Sheet>
  );
}

export function ParentArea() {
  useIdleClose();
  const me = useApp((s) => s.me);
  const mode = useApp((s) => s.prefs.langMode);
  const muted = useApp((s) => s.prefs.muted);
  const lastError = useApp((s) => s.lastError);
  return (
    <Sheet onClose={closeParent} class="parent-area" label={S.parentArea.en}>
      <div lang="en" dir="ltr" class="parent-area__body">
        <Label t={S.parentArea} tag="h2" />
        {me ? (
          <p class="muted">
            {S.account.en} <bdi>{me.email}</bdi>
          </p>
        ) : null}
        <fieldset>
          <legend>{S.language.en}</legend>
          {(
            [
              ['he-en', S.langHeEn],
              ['en-he', S.langEnHe],
              ['he', S.langHe],
            ] as const
          ).map(([m, t]) => (
            <label class="radio" key={m}>
              <input type="radio" name="lang" checked={mode === m} onChange={() => setLangMode(m)} />
              <span dir="ltr">
                {t.en}{' '}
                <span class="muted" lang="he" dir="ltr">
                  ({t.he})
                </span>
              </span>
            </label>
          ))}
        </fieldset>
        <label class="radio">
          <input type="checkbox" checked={!muted} onChange={toggleMute} />
          {S.soundOnOff.en}
        </label>
        <h3>Links</h3>
        <ul class="links">
          <li>
            <a href={me?.links.officialSite ?? 'https://tzivoshashem.com'} target="_blank" rel="noopener noreferrer">
              {S.officialSite.en}
            </a>
          </li>
          {me?.links.sheetsApp ? (
            <li>
              <a href={me.links.sheetsApp} target="_blank" rel="noopener noreferrer">
                {S.sheetsApp.en}
              </a>
            </li>
          ) : null}
        </ul>
        <h3>{S.lastErrorTitle.en}</h3>
        {lastError ? (
          <p class="mono">
            {new Date(lastError.at).toLocaleString()} · {lastError.code} · {lastError.message}
          </p>
        ) : (
          <p class="muted">{S.noErrors.en}</p>
        )}
        <p class="muted">{S.shabbosNote.en}</p>
        <p class="muted">{S.privacyNote.en}</p>
        <button type="button" class="big-btn big-btn--secondary" onClick={() => void signOut()}>
          {S.signOut.en}
        </button>
        <p class="muted">{S.signOutNote.en}</p>
      </div>
    </Sheet>
  );
}

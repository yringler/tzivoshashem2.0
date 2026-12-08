/** Sign in, check your inbox, connect Tzivos Hashem (design §3.1, §3.2). Parent-facing. */
import { useState } from 'preact/hooks';
import { PRIVACY_URL, S } from '../../content/strings.js';
import { Icon } from '../../icons/Icon.js';
import { connect, requestLink, store, useApp } from '../../store/app.js';
import { Label } from '../bits.js';

function Brand() {
  return (
    <div class="brand">
      <Icon name="star-big" state="done" size={56} />
      <Label t={S.appName} tag="h1" />
    </div>
  );
}

export function SignIn(props: { error?: string }) {
  const [email, setEmail] = useState('');
  const busy = useApp((s) => s.busy);
  return (
    <main class="auth">
      <Brand />
      <form
        class="card"
        onSubmit={(e) => {
          e.preventDefault();
          if (email.trim()) void requestLink(email.trim());
        }}
      >
        <p class="auth__who">
          <Icon name="grown-up" state="done" size={36} />
          <Label t={S.grownUpsSignIn} />
        </p>
        {props.error ? (
          <p class="error" role="alert">
            {props.error}
          </p>
        ) : null}
        <input
          class="text"
          type="email"
          required
          autocomplete="email"
          inputMode="email"
          dir="ltr"
          placeholder={S.emailPlaceholder.en}
          aria-label="Email"
          value={email}
          onInput={(e) => setEmail((e.currentTarget as HTMLInputElement).value)}
        />
        <button class="big-btn big-btn--primary" type="submit" disabled={busy}>
          <Label t={busy ? S.working : S.emailMe} />
        </button>
      </form>
      <Label t={S.kidsAskParent} class="auth__kids" tag="p" />
      <p class="muted" lang="en" dir="ltr">
        {S.unofficial.en}{' '}
        <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">
          {S.privacyPolicy.en}
        </a>
      </p>
    </main>
  );
}

export function CheckInbox(props: { email: string }) {
  return (
    <main class="auth">
      <Brand />
      <div class="card">
        <Label t={S.checkInbox} tag="h2" />
        <p dir="ltr" class="mono">
          {props.email}
        </p>
        <p lang="en" dir="ltr">
          {S.inboxBody.en}
        </p>
        <button type="button" class="big-btn big-btn--secondary" onClick={() => store.setState({ screen: { name: 'signIn' } })}>
          <Label t={S.differentEmail} />
        </button>
      </div>
    </main>
  );
}

export function Connect(props: { error?: string }) {
  const email = useApp((s) => s.me?.email ?? '');
  const busy = useApp((s) => s.busy);
  const [pw, setPw] = useState('');
  return (
    <main class="auth" lang="en" dir="ltr">
      <form
        class="card"
        onSubmit={(e) => {
          e.preventDefault();
          if (!pw) return;
          const p = pw;
          setPw('');
          void connect(p);
        }}
      >
        <Label t={S.connectTitle} tag="h2" />
        {props.error ? (
          <p class="error" role="alert">
            {props.error}
          </p>
        ) : null}
        <p>{S.connectBody.en}</p>
        <label>
          {S.connectUser.en}
          <input class="text" type="email" value={email} readOnly autocomplete="username" aria-readonly="true" />
        </label>
        <p class="muted">{S.connectUserNote.en}</p>
        <label>
          {S.connectPassword.en}
          <input class="text" type="password" required autocomplete="current-password" value={pw} onInput={(e) => setPw((e.currentTarget as HTMLInputElement).value)} />
        </label>
        <button class="big-btn big-btn--primary" type="submit" disabled={busy}>
          <Label t={busy ? S.working : S.connectButton} />
        </button>
        <p class="privacy">
          {S.connectPrivacy.en}{' '}
          <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer">
            {S.privacyPolicy.en}
          </a>
        </p>
      </form>
    </main>
  );
}

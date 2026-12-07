/** On-screen number pad: big keys, digits only, at most 3 digits, Western digits (design §3.6 D). */
import { S } from '../content/strings.js';
import { Icon } from '../icons/Icon.js';
import { Label, ariaText } from './bits.js';

export function NumberPad(props: { value: string; onChange: (v: string) => void; onOk: () => void; maxDigits?: number }) {
  const max = props.maxDigits ?? 3;
  const press = (d: string) => {
    const next = (props.value === '0' ? '' : props.value) + d;
    if (next.length <= max) props.onChange(next);
  };
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  return (
    <div class="pad">
      <output class="pad__display" dir="ltr" aria-live="polite">
        {props.value || ' '}
      </output>
      <div class="pad__keys" dir="ltr">
        {keys.map((k) => (
          <button type="button" class="pad__key" key={k} onClick={() => press(k)}>
            {k}
          </button>
        ))}
        <button type="button" class="pad__key" aria-label={ariaText(S.backspace)} onClick={() => props.onChange(props.value.slice(0, -1))}>
          <Icon name="backspace" size={36} />
        </button>
        <button type="button" class="pad__key" onClick={() => press('0')}>
          0
        </button>
        <button type="button" class="pad__key pad__ok" aria-label={ariaText(S.okButton)} onClick={props.onOk}>
          <Icon name="ok" state="done" size={44} />
        </button>
      </div>
    </div>
  );
}

export function QuotaBar(props: { value: number; amount: number }) {
  const f = Math.min(1, props.value / props.amount);
  return (
    <div class="quota">
      <Label t={{ he: `${S.myGoal.he}: ${props.amount}`, en: `${S.myGoal.en}: ${props.amount}` }} />
      <div class="quota__bar" dir="ltr">
        <span class="quota__fill" style={{ width: `${(f * 100).toFixed(0)}%` }} />
        {props.value >= props.amount ? <Icon name="star-big" state="done" size={28} class="quota__star" /> : null}
      </div>
      <span class="quota__num" dir="ltr">
        {props.value} / {props.amount}
      </span>
    </div>
  );
}

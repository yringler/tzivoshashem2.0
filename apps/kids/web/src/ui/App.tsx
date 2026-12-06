/** Root: Shabbos lock over everything, then the screen state machine, the parent gate/area and overlays. */
import { useApp } from '../store/app.js';
import { BottomTabs, Header, Toast } from './bits.js';
import { Overlays } from './overlays.js';
import { CheckInbox, Connect, SignIn } from './screens/auth.js';
import { DayView } from './screens/Day.js';
import { ParentArea, ParentGate } from './screens/parent.js';
import { Picker } from './screens/Picker.js';
import { AskParent, Resting, ShabbosLock } from './screens/status.js';
import { WeekView } from './screens/Week.js';
import { childColour } from './bits.js';

function Screen() {
  const screen = useApp((s) => s.screen);
  const tab = useApp((s) => s.tab);
  const childId = useApp((s) => s.childId);
  switch (screen.name) {
    case 'boot':
      return (
        <main class="boot" aria-busy="true">
          <span class="spinner big" />
        </main>
      );
    case 'signIn':
      return <SignIn error={screen.error} />;
    case 'inbox':
      return <CheckInbox email={screen.email} />;
    case 'connect':
      return <Connect error={screen.error} />;
    case 'picker':
      return <Picker />;
    case 'askParent':
      return <AskParent reason={screen.reason} />;
    case 'resting':
      return <Resting />;
    case 'child':
      return (
        <div class="child-screen" style={{ '--child': childColour(childId ?? 0) }}>
          <Header />
          {tab === 'day' ? <DayView /> : <WeekView />}
          <BottomTabs />
        </div>
      );
  }
}

export function App() {
  const lock = useApp((s) => s.lock);
  const parent = useApp((s) => s.parent);
  if (lock.locked) return <ShabbosLock kind={lock.kind} />;
  return (
    <>
      <Screen />
      <Overlays />
      {parent === 'gate' ? <ParentGate /> : parent === 'area' ? <ParentArea /> : null}
      <Toast />
    </>
  );
}

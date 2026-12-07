/** Kids UI entry (docs/KIDS_APP_PLAN.md §3): mount the app, then boot (prefs → /api/me → screen). */
import { Component, type ComponentChildren, render } from 'preact';
import { S } from './content/strings.js';
import { start } from './store/app.js';
import { App } from './ui/App.js';
import { Label } from './ui/bits.js';

/** Error boundary → the "resting" screen. */
class Boundary extends Component<{ children: ComponentChildren }, { failed: boolean }> {
  override state = { failed: false };
  override componentDidCatch(err: unknown): void {
    console.error('kids ui:', err instanceof Error ? err.message : err);
    this.setState({ failed: true });
  }
  override render() {
    if (this.state.failed) {
      return (
        <main class="status-screen">
          <Label t={S.resting} tag="h1" class="screen-title" />
          <button type="button" class="big-btn big-btn--primary" onClick={() => location.reload()}>
            <Label t={S.retry} />
          </button>
        </main>
      );
    }
    return this.props.children;
  }
}

const root = document.getElementById('app');
if (root) {
  render(
    <Boundary>
      <App />
    </Boundary>,
    root,
  );
  start();
}

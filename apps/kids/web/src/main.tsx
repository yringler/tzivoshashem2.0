/** Kids UI entry (scaffold): the screens in docs/KIDS_APP_PLAN.md §3 mount here. */
import { render } from 'preact';

function App() {
  return <main>My Missions</main>;
}

const root = document.getElementById('app');
if (root) render(<App />, root);

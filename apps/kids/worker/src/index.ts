/** Kids' missions Worker entry (module syntax). Routes: ./app.ts; API types: ../../shared/contract.ts. */
import { createKidsApp, defaultDeps, type Env } from './app.js';

const app = createKidsApp(defaultDeps);

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return app.fetch(req, env);
  },
} satisfies ExportedHandler<Env>;

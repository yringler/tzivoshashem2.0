/** Cloudflare Worker entry (module syntax). See docs/DEPLOY.md. */
import { createApp, defaultDeps, type Env } from './app.js';

const app = createApp(defaultDeps);

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return app.fetch(req, env);
  },
} satisfies ExportedHandler<Env>;

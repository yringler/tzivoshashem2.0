/**
 * Kids' missions Worker (module syntax). SCAFFOLD: serves the static UI and answers 404 on /api until the
 * routes in docs/KIDS_APP_PLAN.md §2 land. API types: ../../shared/contract.ts.
 */
export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
}

const NO_STORE = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) {
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { ...NO_STORE, 'Content-Type': 'application/json; charset=utf-8' } });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response(null, { status: 405, headers: NO_STORE });
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;

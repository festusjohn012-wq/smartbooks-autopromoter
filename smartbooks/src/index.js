import { handleApi } from './api.js';
import { runScheduler } from './scheduler.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return handleApi(request, env);
    }
    return env.ASSETS.fetch(request);
  },

  // Cloudflare Cron Trigger — runs every 5 minutes, no browser needed.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduler(env));
  },
};

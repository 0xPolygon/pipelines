// Preloaded with `node --import` so the CLI under test never touches the network.
// RC_STUB_MODE=ahead answers every compare "ahead" and every commit's pull-request lookup with its merge; RC_STUB_MODE=throw rejects with an
// error whose message carries the Authorization header, the worst case for a token leak.
import { appendFileSync } from 'node:fs';

globalThis.fetch = (url, init) => {
  const log = process.env['RC_STUB_LOG'];
  if (log) appendFileSync(log, `${url}\n`);
  // A request that never settles and holds nothing open: the run's event loop drains with main() unsettled.
  if (process.env['RC_STUB_MODE'] === 'hang') return new Promise(() => {});
  if (process.env['RC_STUB_MODE'] === 'throw') {
    return Promise.reject(new Error(`boom ${init?.headers?.authorization ?? ''}`));
  }
  const merge = /\/commits\/([0-9a-f]{40})\/pulls/.exec(String(url));
  const body = merge
    ? [
        {
          merged_at: '2026-01-01T00:00:00Z',
          base: { ref: 'main', repo: { full_name: '0xPolygon/pipelines' } },
          merge_commit_sha: merge[1]
        }
      ]
    : { status: 'ahead' };
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  );
};

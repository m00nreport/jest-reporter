import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import M00NJestReporter from '../index.mjs';

/**
 * A server that answers its headers and then stops.
 *
 * Category 2 of the failure-mode checklist, and the one shape a timeout is
 * supposed to cover. fetch resolves as soon as the headers arrive, so a timeout
 * cleared at that moment is disarmed before the body has been read - and a body
 * that never arrives then waits forever, with nothing left to interrupt it.
 *
 * A reporter that hangs is worse than one that loses data. The suite has already
 * finished; the process simply never exits, and the user sees a CI job that runs
 * until the platform kills it, with no output pointing anywhere near reporting.
 */

let server = null;

afterEach(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
});

/** Sends headers and a Content-Length it never satisfies. */
async function serveStalledBody() {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '4096' });
    res.write('{');
    // and never finishes
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test('a response whose body never arrives is abandoned, not awaited forever', async () => {
  const url = await serveStalledBody();
  const reporter = new M00NJestReporter({}, {
    serverUrl: url, apiKey: 'm00n_test_key', timeout: 1000, maxRetries: 1,
  });
  reporter.log = () => {};

  const startedAt = Date.now();
  const result = await Promise.race([
    reporter.http.post('/api/ingest/v2/run/start', {}),
    new Promise((resolve) => setTimeout(() => resolve('HUNG'), 8000)),
  ]);
  const elapsed = Date.now() - startedAt;

  assert.notEqual(result, 'HUNG',
    `the call never returned; it waited at least ${elapsed}ms with the timeout already cleared`);
  assert.ok(elapsed < 8000, `expected the timeout to fire, took ${elapsed}ms`);
});

test('a healthy response is not cut short by the same guard', async () => {
  // The other direction. A timeout that stayed armed too long, or one measured
  // from the wrong point, would start cutting off ordinary slow-but-working
  // servers - which is a far more common situation than a stalled body.
  server = http.createServer((req, res) => {
    const body = JSON.stringify({ runId: 'run-1' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    // Answer in two pieces with a pause, the shape of a slow but healthy server.
    res.write(body.slice(0, 5));
    setTimeout(() => res.end(body.slice(5)), 150);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;

  const reporter = new M00NJestReporter({}, {
    serverUrl: url, apiKey: 'm00n_test_key', timeout: 3000, maxRetries: 1,
  });
  reporter.log = () => {};

  const result = await reporter.http.post('/api/ingest/v2/run/start', {});

  assert.equal(result.runId, 'run-1', 'a slow but complete response must still be read');
});

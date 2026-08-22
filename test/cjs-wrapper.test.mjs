import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import M00NJestReporter from '../index.mjs';

const require = createRequire(import.meta.url);

/**
 * A CommonJS consumer reaches the reporter through index.cjs, which is a
 * separate hand-written class that forwards to the ESM one. Two things follow,
 * and both have to be checked here rather than assumed.
 *
 * First, the never-fail-the-run guarantee has to survive the extra hop: Jest
 * calls getLastError on the wrapper, not on the reporter, so a fix applied only
 * to the ESM class would leave every CJS user's build still failing.
 *
 * Second, the wrapper is a hand-maintained mirror of the class surface. A hook
 * added to the class and forgotten here is silently never called - no error, no
 * warning, just missing data for half the userbase. So the surfaces are compared
 * rather than described.
 */

test('the wrapper forwards every hook the reporter defines', async () => {
  const Wrapper = require('../index.cjs');

  // Only what Jest itself calls. Internal helpers like log() and addError() are
  // deliberately not forwarded, and comparing the whole prototype would flag
  // them forever and train someone to delete this test.
  const isJestHook = (name) => /^on[A-Z]/.test(name) || name === 'getLastError';

  const hooksOf = (proto) => Object.getOwnPropertyNames(proto)
    .filter((name) => typeof proto[name] === 'function' && isJestHook(name))
    .sort();

  const reporterHooks = hooksOf(M00NJestReporter.prototype);
  const wrapperHooks = hooksOf(Wrapper.prototype);

  assert.ok(reporterHooks.length > 0, 'the reporter should define some hooks');

  const missing = reporterHooks.filter((name) => !wrapperHooks.includes(name));
  assert.deepEqual(missing, [],
    'these hooks exist on the reporter and are unreachable from CommonJS');

  const extra = wrapperHooks.filter((name) => !reporterHooks.includes(name));
  assert.deepEqual(extra, [],
    'these hooks exist only on the wrapper and forward to nothing');
});

test('getLastError through the wrapper never fails the run either', async () => {
  const Wrapper = require('../index.cjs');
  const reporter = new Wrapper({}, { serverUrl: 'http://127.0.0.1:1', apiKey: 'm00n_test_key' });

  await reporter.onRunStart({ numTotalTestSuites: 1 });
  await reporter.onRunComplete(new Set(), undefined);

  assert.equal(reporter.getLastError(), undefined);
});

test('getLastError is safe before the dynamic import has resolved', async () => {
  // The wrapper loads the ESM module asynchronously, so there is a window where
  // this.reporter is still null. Jest calling into it there must not throw.
  const Wrapper = require('../index.cjs');
  const reporter = new Wrapper({}, { serverUrl: 'http://127.0.0.1:1', apiKey: 'm00n_test_key' });

  assert.equal(reporter.getLastError(), undefined);
});

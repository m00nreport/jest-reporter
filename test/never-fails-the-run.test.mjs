import { test } from 'node:test';
import assert from 'node:assert/strict';
import M00NJestReporter from '../index.mjs';

/**
 * The one guarantee this reporter makes: a reporting problem is never a test
 * failure. Everything else it does is a convenience; this is the promise that
 * lets someone add it to a pipeline they care about.
 *
 * Jest enforces the opposite of that promise through one channel. After the run
 * it calls `getLastError()` on every reporter, and a truthy return makes Jest
 * fail the run and exit non-zero - that method exists precisely so a reporter
 * can say "abort the build". Ours answered it with whatever fell out of its own
 * catch blocks, so an unexpected throw inside the reporter turned a green suite
 * red. The log lines beside those assignments read "Tests will continue without
 * reporting", which is what the code believed it was doing.
 *
 * These tests pin the contract rather than any single throw site. The inputs
 * below stand in for "something unexpected happened"; the whole reason those
 * catch blocks exist is that we cannot enumerate what.
 */

const OPTIONS = { serverUrl: 'http://127.0.0.1:1', apiKey: 'm00n_test_key' };

/** A reporter past construction and past run/start, without touching a network. */
function startedReporter(options = OPTIONS) {
  const reporter = new M00NJestReporter({}, options);
  reporter.runId = 'run-0000-0000-0000-000000000000';
  return reporter;
}

test('getLastError stays empty when onRunComplete throws internally', async () => {
  // Reaches the outer catch in onRunComplete: the status decision reads
  // results.numFailedTests with no guard, so a results object of an unexpected
  // shape throws there. Before the fix this stored the TypeError and Jest failed
  // the run over it.
  const reporter = startedReporter();

  await reporter.onRunComplete(new Set(), undefined);

  assert.equal(reporter.getLastError(), undefined,
    'a throw inside the reporter must not become a failed Jest run');
});

test('getLastError stays empty when the server cannot be reached', async () => {
  // The common real-world case: wrong URL, dead service, no egress from CI.
  // 127.0.0.1:1 refuses immediately, so this is fast and offline.
  const reporter = new M00NJestReporter({}, OPTIONS);

  await reporter.onRunStart({ numTotalTestSuites: 1 });

  assert.equal(reporter.getLastError(), undefined,
    'an unreachable server must not become a failed Jest run');
});

test('getLastError stays empty across a full lifecycle against a dead server', async () => {
  // The end-to-end shape a user actually gets. Every hook is driven in order,
  // nothing is stubbed, and the server does not exist.
  const reporter = new M00NJestReporter({}, OPTIONS);
  const testPath = '/repo/src/example.test.js';

  await reporter.onRunStart({ numTotalTestSuites: 1 });
  await reporter.onTestFileStart?.({ path: testPath });
  await reporter.onTestCaseStart?.({ path: testPath }, { fullName: 'a passes', title: 'passes', ancestorTitles: ['a'] });
  await reporter.onTestCaseResult?.({ path: testPath }, {
    fullName: 'a passes', title: 'passes', ancestorTitles: ['a'],
    status: 'passed', duration: 1, failureMessages: [],
  });
  await reporter.onRunComplete(new Set(), {
    numFailedTests: 0, numPassedTests: 1, numTotalTests: 1,
    numFailedTestSuites: 0, numPassedTestSuites: 1, numTotalTestSuites: 1,
    wasInterrupted: false, testResults: [], startTime: 0,
  });

  assert.equal(reporter.getLastError(), undefined,
    'a whole run against a dead server must still exit zero');
});

test('getLastError stays empty when the reporter disabled itself for missing config', async () => {
  // No serverUrl and no apiKey. The reporter is meant to sit out quietly; it
  // must not also fail the build of someone who simply has not configured it,
  // which is the state every fork of a public repo starts in.
  const reporter = new M00NJestReporter({}, {});

  await reporter.onRunStart({ numTotalTestSuites: 1 });
  await reporter.onRunComplete(new Set(), undefined);

  assert.equal(reporter.getLastError(), undefined);
});

test('the reporter records the problem instead of swallowing it', async () => {
  // Not failing the run must not mean saying nothing. The information belongs in
  // the end-of-run summary, which is the channel that informs without deciding.
  // If this ever goes quiet, the fix above has turned into data loss.
  const reporter = startedReporter();

  await reporter.onRunComplete(new Set(), undefined);

  assert.ok(Array.isArray(reporter.errorMessages), 'errorMessages must exist to report into');
  assert.ok(reporter.errorMessages.length > 0,
    'an internal failure must still be surfaced to the user somewhere');
});

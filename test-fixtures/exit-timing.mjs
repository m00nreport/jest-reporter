/**
 * A complete reporter lifecycle in its own process, so the parent can measure
 * how long the process takes to exit after the run is over.
 *
 * Node exits when nothing is left holding the loop open, which makes "did the
 * reporter clean up its timers" answerable by the clock and by nothing else -
 * an in-process assertion cannot distinguish our handle from the test runner's.
 */
import M00NJestReporter from '../index.mjs';
import { startMockIngest, fakeTest, fakeCase } from '../test-helpers/mock-ingest.mjs';

const mock = await startMockIngest();
const reporter = new M00NJestReporter({}, { serverUrl: mock.url, apiKey: 'm00n_test_key' });
reporter.log = () => {};
reporter.printSummary = () => {};

await reporter.onRunStart({ numTotalTestSuites: 1 });

const file = fakeTest('x', '/repo/src/one.test.js');
const testCase = fakeCase('works');
await reporter.onTestCaseStart?.(file, testCase);
await reporter.onTestCaseResult?.(file, testCase);

await reporter.onRunComplete(new Set(), {
  numFailedTests: 0, numPassedTests: 1, numTotalTests: 1,
  numFailedTestSuites: 0, numPassedTestSuites: 1, numTotalTestSuites: 1,
  wasInterrupted: false, testResults: [], startTime: 0,
});

await mock.close();
process.stdout.write(`done ${Date.now()}\n`);

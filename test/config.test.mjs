import { test } from 'node:test';
import assert from 'node:assert/strict';
import M00NJestReporter from '../index.mjs';

/**
 * The documented options reach the HTTP client, and a hostile value falls back
 * to the documented default.
 *
 * A setting that silently does nothing is worse than one that does not exist:
 * the user changes it, the behaviour does not change, and they conclude the
 * problem is elsewhere.
 */

function clientOf(options) {
  const reporter = new M00NJestReporter({}, {
    serverUrl: 'http://127.0.0.1:1', apiKey: 'm00n_k', ...options,
  });
  reporter.log = () => {};
  return reporter.http;
}

test('timeout is read from the options', () => {
  assert.equal(clientOf({ timeout: 1234 }).timeout, 1234);
});

test('maxRetries is read from the options', () => {
  assert.equal(clientOf({ maxRetries: 7 }).maxRetries, 7);
});

test('the documented defaults still apply when nothing is passed', () => {
  const http = clientOf({});
  assert.equal(http.timeout, 30000);
  assert.equal(http.maxRetries, 3);
});

const HOSTILE = [
  ['a numeric string, as a JSON config file produces', '5000', 5000],
  ['an empty string, as an unset CI variable expands to', '', 30000],
  ['null', null, 30000],
  ['zero', 0, 30000],
  ['a negative number', -1, 30000],
  ['not a number at all', 'soon', 30000],
  ['Infinity', Infinity, 30000],
];

for (const [label, value, expected] of HOSTILE) {
  test(`a timeout of ${label} resolves to ${expected}`, () => {
    // Zero is rejected on purpose: as a timeout it aborts instantly and as a
    // retry count it sends nothing at all, and neither is what anyone means.
    assert.equal(clientOf({ timeout: value }).timeout, expected);
  });
}

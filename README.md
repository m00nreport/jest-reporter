# @m00nsolutions/jest-reporter

[![npm](https://img.shields.io/npm/v/@m00nsolutions/jest-reporter.svg)](https://www.npmjs.com/package/@m00nsolutions/jest-reporter)
[![CI](https://github.com/m00nreport/jest-reporter/actions/workflows/ci.yml/badge.svg)](https://github.com/m00nreport/jest-reporter/actions/workflows/ci.yml)
[![node](https://img.shields.io/node/v/@m00nsolutions/jest-reporter.svg)](https://www.npmjs.com/package/@m00nsolutions/jest-reporter)
[![license](https://img.shields.io/npm/l/@m00nsolutions/jest-reporter.svg)](https://github.com/m00nreport/jest-reporter/blob/main/LICENSE)

Official Jest reporter for [M00N Report](https://m00nreport.com), an AI-native test management platform. Results, retries and failures land in M00N Report while the suite is still running.

## Scope

This reporter sends test results and run metadata, and nothing else. There are no attachments, no per-test steps and no linking of a result to a manual test case, because Jest has an API for none of the three. Console output is not sent either: Jest buffers it per file rather than per test, so there is nothing to attach to an individual result. Screenshots, videos, traces and step timings need the [Playwright reporter](https://www.npmjs.com/package/@m00nsolutions/playwright-reporter); linking results to manual cases is in the Playwright, pytest, NUnit and JUnit 5 reporters.

## Requirements

Node 18 or newer, and Jest 28 or newer.

Both `jest.config.js` (CommonJS) and `jest.config.mjs` work. The package itself is ESM and Jest loads it either way.

## Installation

```bash
npm install --save-dev @m00nsolutions/jest-reporter
```

## Quick Start

### 1. Get your API key

In M00N Report, open **Project Settings -> API Keys** and copy the key. It starts with `m00n_` followed by 48 hex characters, and it identifies both the organization and the project.

Keep it out of the repository. In CI it belongs in a secret; locally, in an environment variable.

### 2. Configure Jest

```javascript
// jest.config.js
module.exports = {
  reporters: [
    'default',
    ['@m00nsolutions/jest-reporter', {
      serverUrl: 'https://m00nreport.com',  // or your own instance, root origin, no /api, no trailing slash
      apiKey: process.env.M00N_API_KEY,
      launch: 'Unit Tests',
    }],
  ],
};
```

Keep `'default'` first, or Jest's own output disappears behind this reporter's.

### 3. Run your tests, and check it worked

```bash
npx jest
```

The reporter prints a summary at the end of every run, whether or not it reported anything:

```
════════════════════════════════════════════════════════════
[M00NJestReporter] Run Summary
────────────────────────────────────────────────────────────
  Run ID:        9f3c1a7e-4d21-4b8a-9e77-2c5b1d0a6f84
  Test Cases:    142 completed
────────────────────────────────────────────────────────────
  Jest Results:
    Passed:      140/142 tests
    Failed:      2
    Pending:     0
    Todo:        0
    Duration:    48.21s
════════════════════════════════════════════════════════════
```

A real Run ID means the run reached the server, and it is already in the project's **Launches** list. `Run ID: N/A` means the reporter disabled itself; the warning explaining why is above the summary, and [Troubleshooting](#troubleshooting) lists them.

## Configuration

Options go in the reporter tuple. The five options CI usually supplies also read an environment variable, and a set option wins over it. An option left empty or `false` falls through to the environment variable, so `M00N_DEBUG=true` still turns on debug logging against an explicit `debug: false`.

| Option | Env var | Type | Default | Description |
|---|---|---|---|---|
| `serverUrl` | `M00N_SERVER_URL` | `string` | **required** | Your M00N Report URL: root origin, no `/api`, no trailing slash. Without it the reporter disables itself and the suite runs unreported. |
| `apiKey` | `M00N_API_KEY` | `string` | **required** | Project API key. Identifies both organization and project. |
| `launch` | `M00N_LAUNCH` | `string` | `'Jest Run {date}'` | Title for this run, shown on the launch card. |
| `tags` | `M00N_TAGS` | `string[]` | `[]` | Tags for the run. The env var takes a comma-separated list. |
| `debug` | `M00N_DEBUG` | `boolean` | `false` | Log what the reporter is doing. The first thing to turn on when nothing appears. |
| `attributes` | | `object` | `{}` | Custom metadata. Every key is shown on the launch card. `branch`, `triggered_by`, `commit`, `trigger`, `pipeline`, `build_number` and `environment` get an icon, `commit` is shortened to its first 7 characters, and `build_url` becomes the launch's CI link instead of a row. |
| `includeCoverage` | | `boolean` | `false` | Add one boolean to the run, `coverageAvailable`, saying whether Jest produced a coverage map. No coverage numbers are sent. It is only true when the run itself collected coverage, so it needs `jest --coverage`. |
| `includeSnapshots` | | `boolean` | `true` | Send snapshot counts with the run: added, matched, updated, unmatched, unchecked. |
| `slowTestThreshold` | | `number` | `5000` | Milliseconds above which a test is counted slow. The ten slowest are sent with the run. |
| `timeout` | | `number` | `30000` | Milliseconds before a request to the server is abandoned. |
| `maxRetries` | | `number` | `3` | Attempts per failed request. Errors the server marks permanent, such as a rejected key, are never retried. |
| `noRetry` | | `boolean` | `false` | `true` sends each request once, overriding `maxRetries`. Useful when a slow network is padding your CI time. |

## Retries

Jest re-runs a failing test only when `jest.retryTimes(n)` is set (jest-circus, Jest 27 and newer). With it, every attempt is reported rather than only the final verdict, so a flaky test is visible as flaky instead of as a pass.

```javascript
jest.retryTimes(2);
```

## What Gets Sent

To `serverUrl` over HTTPS, as each test finishes: its title and describe hierarchy, the file path, duration, status, failure messages and stack traces with ANSI codes stripped, and which attempt it was. At the end of the run: Jest's own totals and timings, the ten slowest tests, and whichever of the snapshot counts and the coverage flag you enabled.

Not sent: your source code, console output, attachments of any kind, and any environment variable beyond what you put in `attributes` yourself. The API key travels in the `X-API-Key` header and is never written to the log, including under `debug`.

## Troubleshooting

Every message below is printed by the reporter and prefixed `[M00NJestReporter]`. The suite stays green in all of them, which is why the Run Summary is the thing to check.

| Message | Cause |
|---|---|
| `"apiKey" is required. Set via options or M00N_API_KEY env. Reporter disabled.` | The key never reached the config. In CI, most often a forked pull request: GitHub does not expose secrets to them, so `secrets.M00N_API_KEY` is an empty string. |
| `"serverUrl" is required. Set via options or M00N_SERVER_URL env. Reporter disabled.` | Neither the option nor the environment variable is set. |
| `INVALID_API_KEY. Reporter disabled - tests will continue without reporting.` | The key reached the server and was rejected: revoked, or belonging to another instance. The server's error code is printed as it arrives, so `INVALID_API_KEY_FORMAT`, `SUBSCRIPTION_INACTIVE` and the other permanent codes appear the same way. None of them is retried. |
| `Failed to start run: ... Reporter disabled - tests will continue without reporting.` | The server answered but refused the run, and the retries ran out. The text after the colon is the server's own. |
| `Server unavailable at URL. Reporter disabled - tests will continue without reporting.` | Starting the run failed and the liveness probe did not answer either: a wrong URL, or the server is down. A proxy that blocks only the probe path is not enough on its own, because the probe is advisory and the run request is what decides. |
| `Multiple service failures detected. Disabling reporter for remaining tests.` | Five consecutive results failed to send, usually a deploy landing during a long suite. The launch is still closed at the end, holding the tests reported up to that point. |

Nothing at all in the output means the reporter never loaded. Check that the tuple is in `reporters:` and that the package name is spelled in full.

## Known Limitations

- **No CI auto-detection.** Branch, commit and build URL are not detected. Map them yourself in `attributes`, which is one line each.
- **Sharding produces one run per shard.** Each `jest --shard` invocation is a separate process with its own reporter and there is no merge step, so four shards appear as four launches. Give each a distinct `launch` title, or report from an unsharded job.
- **Runs are not linked to releases.** The reporter reports a launch; attaching launches to a release is done in the app or over [MCP](https://m00nreport.com/documentation/mcp/quick-start).
- **A reporting failure is always silent.** Deliberate, and it means a misconfigured reporter and a working one produce the same green suite. The Run Summary is the only difference.

Populating CI metadata by hand:

```javascript
attributes: {
  branch: process.env.GITHUB_REF_NAME,
  triggered_by: process.env.GITHUB_ACTOR,
  commit: process.env.GITHUB_SHA,
},
```

## Support

- 📦 [Package on npm](https://www.npmjs.com/package/@m00nsolutions/jest-reporter)
- 📖 [Documentation](https://m00nreport.com/documentation/reporters/jest)
- 🐛 [Report Issues](https://github.com/m00nreport/jest-reporter/issues)
- 💬 [Community Discord](https://discord.gg/hzZvyVWS3Q)

## License

MIT License. See [LICENSE](https://github.com/m00nreport/jest-reporter/blob/main/LICENSE).

# @m00nsolutions/jest-reporter

[![npm](https://img.shields.io/npm/v/@m00nsolutions/jest-reporter.svg)](https://www.npmjs.com/package/@m00nsolutions/jest-reporter)
[![CI](https://github.com/m00nreport/jest-reporter/actions/workflows/ci.yml/badge.svg)](https://github.com/m00nreport/jest-reporter/actions/workflows/ci.yml)
[![node](https://img.shields.io/node/v/@m00nsolutions/jest-reporter.svg)](https://www.npmjs.com/package/@m00nsolutions/jest-reporter)
[![license](https://img.shields.io/npm/l/@m00nsolutions/jest-reporter.svg)](https://github.com/m00nreport/jest-reporter/blob/main/LICENSE)

Official Jest reporter for [M00N Report](https://m00nreport.com), an AI-native test management platform. Results, retries, console output and coverage land in M00N Report while the suite is still running.

## Features

- **Live, not post-run** - results stream per test case, so a failing suite is visible before it finishes
- **Retry history** - every attempt is recorded, not just the final verdict
- **Console, coverage and snapshots** - optional per-test extras, off or on by a single flag
- **Configurable from the environment** - the five options CI usually supplies can come from env vars with no config edit
- **Never fails your run** - a reporting problem disables the reporter and leaves the suite alone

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

### 3. Run your tests, and check it worked

```bash
npx jest
```

The reporter prints a summary at the end of every run, whether or not it reported anything:

```
[M00NJestReporter] Run Summary
────────────────────────────────────────────────────────────
  Run ID:        9f3c1a7e-4d21-4b8a-9e77-2c5b1d0a6f84
  Test Cases:    142 completed
```

A real Run ID means the run reached the server, and it is already in the project's **Launches** list. `Run ID: N/A` means the reporter disabled itself; the warning explaining why is above the summary, and [Troubleshooting](#troubleshooting) lists them.

## Configuration

Options go in the reporter tuple. The five most useful in CI also read an environment variable, and the option wins when both are set.

| Option | Env var | Type | Default | Description |
|---|---|---|---|---|
| `serverUrl` | `M00N_SERVER_URL` | `string` | **required** | Your M00N Report URL. Without it the reporter disables itself and the suite runs unreported. |
| `apiKey` | `M00N_API_KEY` | `string` | **required** | Project API key. Identifies both organization and project. |
| `launch` | `M00N_LAUNCH` | `string` | `'Jest Run {date}'` | Title for this run, shown on the launch card |
| `tags` | `M00N_TAGS` | `string[]` | `[]` | Tags for the run. The env var takes a comma-separated list. |
| `debug` | `M00N_DEBUG` | `boolean` | `false` | Log what the reporter is doing. The first thing to turn on when nothing appears. |
| `attributes` | | `object` | `{}` | Custom metadata. `branch` and `triggered_by` are rendered on the launch card; any other key is stored and readable over the API. |
| `realtime` | | `boolean` | `true` | Send each result as it completes instead of batching to the end |
| `includeConsole` | | `boolean` | `false` | Attach captured console output to each test |
| `includeCoverage` | | `boolean` | `false` | Send the coverage summary with the run |
| `includeSnapshots` | | `boolean` | `true` | Send snapshot counts (written, updated, unmatched) |
| `slowTestThreshold` | | `number` | `5000` | Milliseconds above which a test is marked slow |
| `flushInterval` | | `number` | `200` | Milliseconds between batch sends |
| `maxBatchSize` | | `number` | `100` | Results per batch |
| `timeout` | | `number` | `30000` | Milliseconds before a request to the server is abandoned |
| `maxRetries` | | `number` | `3` | Attempts per failed request |
| `noRetry` | | `boolean` | `false` | `true` sends each request once. Useful when a slow network is padding your CI time. |

## What Gets Sent

To `serverUrl` over HTTPS: test names and file paths, durations, pass and fail status, error messages and stack traces, retry attempts, and whichever of console output, coverage summary and snapshot counts you enabled.

Not sent: your source code, and no environment variables beyond what you put in `attributes` yourself. The API key is never written to the log, including under `debug`.

## Troubleshooting

Every message below is printed by the reporter and prefixed `[M00NJestReporter]`. The suite stays green in all of them, which is why the Run Summary is the thing to check.

| Message | Cause |
|---|---|
| `"apiKey" is required. Set via options or M00N_API_KEY env. Reporter disabled.` | The key never reached the config. In CI, most often a forked pull request: GitHub does not expose secrets to them, so `secrets.M00N_API_KEY` is an empty string. |
| `"serverUrl" is required. Set via options or M00N_SERVER_URL env. Reporter disabled.` | Neither the option nor the environment variable is set. |
| `Server unavailable at URL. Reporter disabled` | The health check did not answer. A wrong URL, or a proxy that does not forward the path. |
| `Server health check failed: ...` | The URL resolved but the request itself failed. The message carries the underlying error. |

Nothing at all in the output means the reporter never loaded. Check that the tuple is in `reporters:` and that the package name is spelled in full.

## Known Limitations

- **No attachments.** Jest has no attachment API, so nothing is uploaded with a result. For screenshots, videos and traces, use the [Playwright reporter](https://www.npmjs.com/package/@m00nsolutions/playwright-reporter).
- **No linking to manual test cases.** This reporter does not read a case id, so its results are not counted as coverage of a manual case. The Playwright, pytest, NUnit and JUnit 5 reporters do.
- **No CI auto-detection.** Branch, commit and build URL are not detected. Map them yourself in `attributes`, which is one line each.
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

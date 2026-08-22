# @m00nsolutions/jest-reporter

[![npm](https://img.shields.io/npm/v/@m00nsolutions/jest-reporter.svg)](https://www.npmjs.com/package/@m00nsolutions/jest-reporter)
[![CI](https://github.com/m00nreport/jest-reporter/actions/workflows/ci.yml/badge.svg)](https://github.com/m00nreport/jest-reporter/actions/workflows/ci.yml)
[![node](https://img.shields.io/node/v/@m00nsolutions/jest-reporter.svg)](https://www.npmjs.com/package/@m00nsolutions/jest-reporter)
[![license](https://img.shields.io/npm/l/@m00nsolutions/jest-reporter.svg)](LICENSE)

Official Jest test reporter for [M00N Report](https://m00nreport.com), an AI-native test management platform. Streams live results, retries and attachments into your test cases and releases while the run is still executing.

## Features

- 🚀 **Real-time streaming** - Watch test results appear live in the dashboard
- 🔄 **Retry tracking** - Automatic tracking of test retries with attempt history
- 🏷️ **Tags & attributes** - Organize runs with custom metadata
- 🔒 **Secure** - API key authentication per project
- ✅ **Full Jest 29+ API** - Supports all reporter lifecycle hooks

## Installation

```bash
npm install @m00nsolutions/jest-reporter --save-dev
# or
yarn add @m00nsolutions/jest-reporter --dev
# or
pnpm add @m00nsolutions/jest-reporter --save-dev
```

## Quick Start

### 1. Get your API key

1. Log in to [M00N](https://m00nreport.com)
2. Navigate to your project settings
3. Generate or copy your project API key

### 2. Configure Jest

Add the reporter to your `jest.config.js`:

```javascript
module.exports = {
  reporters: [
    'default', // Keep default console output
    ['@m00nsolutions/jest-reporter', {
      serverUrl: 'https://m00nreport.com',        // Or your self-hosted URL
      apiKey: process.env.M00N_API_KEY,            // Your project API key
      launch: 'Unit Tests',                        // Optional: run title
      tags: ['unit', 'api'],                       // Optional: tags
      attributes: {                                // Optional: custom metadata
        branch: process.env.GITHUB_REF_NAME,       // Shown on launch card
        triggered_by: process.env.GITHUB_ACTOR,    // Shown on launch card
        environment: 'ci',
        nodeVersion: process.version,
      },
    }],
  ],
};
```

### 3. Run your tests

```bash
npx jest
```

That's it! Your test results will appear in the M00N dashboard.

## Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `serverUrl` | `string` | **required** | M00N ingest service URL |
| `apiKey` | `string` | **required** | Project API key (identifies org and project) |
| `launch` | `string` | `'Jest Run {date}'` | Title for this test run |
| `tags` | `string[]` | `[]` | Tags to categorize the run |
| `attributes` | `object` | `{}` | Custom key-value metadata |

### Recognized attribute keys

The dashboard renders these keys specially on each launch card:

| Key | Type | Shown as | Example |
|-----|------|----------|---------|
| `branch` | `string` | Branch icon + value | `main`, `feature/checkout-v2` |
| `triggered_by` | `string` | User icon + value | `oleg-dev`, `oleg@m00nreport.com` |

Any other key you pass is stored on the run and available via the API, but is not surfaced on the launch card.

### Populating from CI

The Jest reporter does **not** auto-detect CI environment variables (the Playwright reporter does). Map them yourself in `attributes`:

```javascript
attributes: {
  // GitHub Actions
  branch: process.env.GITHUB_REF_NAME,
  triggered_by: process.env.GITHUB_ACTOR,

  // GitLab CI
  // branch: process.env.CI_COMMIT_REF_NAME,
  // triggered_by: process.env.CI_GITLAB_USER_LOGIN,

  // Jenkins
  // branch: process.env.BRANCH_NAME,
  // triggered_by: process.env.BUILD_USER_ID,
}
```

## Environment Variables

You can also configure the reporter via environment variables:

```bash
M00N_SERVER_URL=https://m00nreport.com
M00N_API_KEY=m00n_xxxxxxxxxxxxx
M00N_LAUNCH="Nightly Build"
M00N_TAGS=unit,integration
```

## Usage Examples

### Basic Configuration

```javascript
reporters: [
  'default',
  ['@m00nsolutions/jest-reporter', {
    serverUrl: 'https://m00nreport.com',
    apiKey: process.env.M00N_API_KEY,
  }],
],
```

## Jest 29+ API Support

This reporter implements the full Jest reporter API:

### Lifecycle Hooks

| Hook | Description |
|------|-------------|
| `onRunStart` | Called when the test run begins |
| `onTestFileStart` | Called when a test file starts executing |
| `onTestCaseStart` | Called before each individual test runs |
| `onTestCaseResult` | Called after each individual test completes |
| `onTestResult` | Called when a test file finishes |
| `onRunComplete` | Called when the entire run completes |

### Reporter Context (Jest 28+)

The reporter receives context about:
- `firstRun` - Whether this is the first run in watch mode
- `previousSuccess` - Whether the previous run succeeded
- `changedFiles` - Files that changed since last run

## Retry Support

The reporter automatically tracks test retries when using Jest's retry feature:

```javascript
// jest.config.js
module.exports = {
  // Enable retries for flaky tests
  retryTimes: 2,
  // Only retry in CI
  ...(process.env.CI && { retryTimes: 3 }),
};
```

Each retry attempt is tracked separately in the dashboard with:
- Attempt number
- Retry reasons
- Individual timing

## Support

- 📦 [Package on npm](https://www.npmjs.com/package/@m00nsolutions/jest-reporter)
- 📖 [Documentation](https://m00nreport.com/documentation/reporters/jest)
- 🐛 [Report Issues](https://github.com/m00nreport/jest-reporter/issues)
- 💬 [Community Discord](https://discord.gg/hzZvyVWS3Q)

## License

MIT License - see [LICENSE](LICENSE) for details.

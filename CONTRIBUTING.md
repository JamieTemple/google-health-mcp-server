# Contributing

Thanks for contributing.

## Development Setup

1. Install Node.js 20 or newer.
2. Install dependencies:
   - npm install
3. Build and test:
   - npm run build
   - npm test

## Pull Request Guidelines

- Keep changes focused and small.
- Include tests for functional changes when possible.
- Update README or AGENTS guidance when behavior changes.
- Ensure no secrets are included in code, logs, or examples.

## Commit Guidance

- Use clear commit messages describing what changed and why.
- Prefer one logical change per commit.

## Quality Checks

Before opening a PR, run:
- npm run build
- npm test
- npm audit --omit=dev

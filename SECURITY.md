# Security Policy

## Supported Versions

This project is currently pre-1.0. Security fixes are applied to the latest commit on the default branch.

## Reporting a Vulnerability

Please do not open public issues for security reports.

Report vulnerabilities privately by contacting the maintainer through GitHub security advisories (preferred) or a private communication channel.

Please include:
- A clear description of the issue and impact
- Reproduction steps or proof of concept
- Affected version or commit
- Any suggested mitigation

## Response Targets

- Initial acknowledgement: within 5 business days
- Triage and severity assessment: within 10 business days
- Fix timeline: depends on severity and complexity

## Secrets and Credentials

Never commit live OAuth credentials or refresh tokens. Use environment variables and keep local secrets in untracked files such as .env.

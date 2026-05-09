# Changelog

All notable changes to this project will be documented in this file.

The format is based on Keep a Changelog and this project follows Semantic Versioning.

## [0.1.0] - 2026-05-09

### Added

- Initial TypeScript MCP server implementation for Google Health/Fitbit metrics.
- OAuth helper tools for PKCE authorization URL creation and code exchange.
- Weekly coaching packet and run summary tools.
- Public repository governance files: license, security policy, contributing guide, and code of conduct.
- CI workflow for build, test, and runtime dependency audit.
- Smoke tests for key public exports and OAuth URL generation behavior.

### Changed

- README install and MCP config examples updated to use repository-root and machine-neutral paths.
- Package metadata improved for public repository consumption.
- .gitignore expanded for common local artifacts.

### Security

- Runtime dependency vulnerabilities remediated via lockfile updates.

[0.1.0]: https://github.com/JamieTemple/google-health-mcp-server/releases/tag/v0.1.0

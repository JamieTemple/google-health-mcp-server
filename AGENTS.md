# AGENTS.md — Google Health MCP Server

## Purpose
Standalone stdio MCP server that exposes Google Health/Fitbit metrics and coaching summaries.

This file is for AI coding agents: keep behavior-focused guidance here and link to canonical docs instead of duplicating long explanations.

## Canonical References

- Product and setup docs: [README.md](README.md)
- MCP server and tool handlers: [src/index.ts](src/index.ts)
- Google Health API client and metric extraction: [src/googleHealthClient.ts](src/googleHealthClient.ts)

## Dev Commands

Run from repository root:

```powershell
npm install
npm run build   # tsc -p tsconfig.json -> dist/
npm run dev     # tsx src/index.ts
npm run start   # node dist/index.js
```

Notes:
- There is currently no automated test suite (`npm test` is a placeholder).
- There is no linter configured; rely on TypeScript checks (`npm run build`).

## Architecture Boundaries

- Keep MCP protocol/tool registration and Zod schemas in [src/index.ts](src/index.ts).
- Keep Google API calls, OAuth PKCE/token refresh logic, and metric extraction in [src/googleHealthClient.ts](src/googleHealthClient.ts).
- Do not duplicate run-data types: extend `ExerciseSession` in [src/googleHealthClient.ts](src/googleHealthClient.ts).

## Tool and Schema Contracts

- Tool names must stay prefixed `google_health_`.
- `SUPPORTED_METRICS` in [src/googleHealthClient.ts](src/googleHealthClient.ts) is the source of truth; keep `z.enum(SUPPORTED_METRICS)` in sync in [src/index.ts](src/index.ts).
- If adding a tool or metric, update all of:
	- Zod input schema
	- ListTools descriptor
	- CallTool handler switch
	- Any client method required in [src/googleHealthClient.ts](src/googleHealthClient.ts)

## Garmin Parity Contract

Coaching prompts depend on shape parity across Google Health and Garmin servers.
When adding or changing these tools, evaluate matching Garmin changes in the paired server:

- `google_health_list_metrics` <-> `garmin_list_capabilities`
- `google_health_get_metric` <-> `garmin_get_observations`
- `google_health_get_weekly_coaching_packet` <-> `garmin_get_weekly_coaching_packet`
- `google_health_get_run_summary` <-> `garmin_get_day_summary`
- `google_health_check_connection` <-> `garmin_check_connection`

## Hard Constraints

- API base URL must come from constants in [src/googleHealthClient.ts](src/googleHealthClient.ts), not hardcoded callsites.
- Max lookback is 90 days (enforced by Zod in [src/index.ts](src/index.ts)).
- Dates are ISO `YYYY-MM-DD`.
- `units` must be `metric` or `imperial`; default is `metric` via `GOOGLE_HEALTH_UNITS`.

## OAuth and Runtime Pitfalls

- Follow full OAuth bootstrap in [README.md](README.md#oauth-bootstrap-flow).
- `google_health_create_oauth_url` returns `authorizationUrl`, `state`, and `codeVerifier`; the same `codeVerifier` is required for `google_health_exchange_oauth_code`.
- Access token cache is in-memory only; `GOOGLE_HEALTH_REFRESH_TOKEN` is the persistent credential.
- Only OAuth setup tools allow missing refresh token. Metric tools require a valid refresh token.

## Environment Variables

Refer to [README.md](README.md#configure) and [.env.example](.env.example).

Required for normal metric calls:
- `GOOGLE_HEALTH_CLIENT_ID`
- `GOOGLE_HEALTH_CLIENT_SECRET`
- `GOOGLE_HEALTH_REFRESH_TOKEN`

Optional:
- `GOOGLE_HEALTH_UNITS` (`metric` default)

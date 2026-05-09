# Google Health MCP Server

MCP server that fetches Fitbit/Google Health metrics from the Google Health API.

This is a standalone stdio server intended for Copilot/MCP clients.

## Features

- Fetch daily series for supported metrics:
  - `steps`
  - `distance`
  - `restingHeartRate`
  - `sleepDuration`
  - `activeMinutes`
  - `calories`
  - `sleepEfficiency`
  - `dailyVo2Max`
  - `runVo2Max`
- Built-in OAuth helper tools for one-time consent and code exchange
- Token refresh using `GOOGLE_HEALTH_REFRESH_TOKEN`

## Prerequisites

- Node.js 20+
- Google Cloud project with Google Health API access
- OAuth client credentials (Web application)

## Install

```bash
# from the repository root
npm install
npm run build
```

## Configure

Copy `.env.example` values into your environment (or MCP client env config):

- `GOOGLE_HEALTH_CLIENT_ID`
- `GOOGLE_HEALTH_CLIENT_SECRET`
- `GOOGLE_HEALTH_REFRESH_TOKEN`
- `GOOGLE_HEALTH_UNITS` (`metric` or `imperial`, optional)

## MCP Tools

- `google_health_list_metrics`
- `google_health_get_metric`
- `google_health_get_weekly_coaching_packet`
- `google_health_get_run_summary`
- `google_health_create_oauth_url`
- `google_health_exchange_oauth_code`
- `google_health_check_connection`

`google_health_get_weekly_coaching_packet` returns:

- a 7-day raw daily packet (steps, distance, RHR, sleep, active minutes, calories, daily VO2)
- run VO2 weekly series
- derived indicators (7d/14d averages, WoW deltas, acute/chronic proxy, sleep debt, VO2 trend)
- conservative risk flags and a `green|amber|red` decision with suggested volume adjustment

`google_health_get_run_summary` returns a run session summary using timestamped `exercise` data (not whole-day totals). It assumes one run per day and picks the earliest run if multiple runs exist.

It includes:

- session start/end in UTC and UK local time (`Europe/London`, auto BST/GMT)
- distance
- steps
- calories
- average heart rate
- average pace
- active zone minutes
- resting heart rate
- daily VO2 max
- run VO2 max

It also includes `summaryMarkdown` so clients can render a visually richer run card in chat, including:

- pace and effort index bars
- heart-rate zone mini bars (light/moderate/vigorous/peak)
- compact comparison vs a prior run in lookback

You can pass either:

- `date` in `YYYY-MM-DD`
- `day` as natural text (`today`, `yesterday`, `last friday`)

## OAuth Bootstrap Flow

1. Call `google_health_create_oauth_url` with your configured redirect URI.
2. Open `authorizationUrl` and grant consent.
3. Copy the returned authorization code from your redirect.
4. Call `google_health_exchange_oauth_code` with:
   - `code`
   - `redirectUri`
   - `codeVerifier` from step 1
5. Save returned `refreshToken` into `GOOGLE_HEALTH_REFRESH_TOKEN`.

## Example MCP Config

```json
{
  "mcpServers": {
    "google-health": {
      "command": "node",
      "args": ["/absolute/path/to/google-health-mcp-server/dist/index.js"],
      "env": {
        "GOOGLE_HEALTH_CLIENT_ID": "...",
        "GOOGLE_HEALTH_CLIENT_SECRET": "...",
        "GOOGLE_HEALTH_REFRESH_TOKEN": "...",
        "GOOGLE_HEALTH_UNITS": "metric"
      }
    }
  }
}
```

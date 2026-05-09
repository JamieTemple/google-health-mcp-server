import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  GoogleHealthClient,
  SUPPORTED_METRICS,
  type ExerciseSession,
  type SupportedMetric,
  type UnitSystem
} from "./googleHealthClient.js";

const server = new Server(
  {
    name: "google-health-mcp-server",
    version: "0.1.0"
  },
  {
    capabilities: {
      tools: {}
    }
  }
);

const GetMetricInput = z.object({
  metric: z.enum(SUPPORTED_METRICS),
  periodDays: z.number().int().min(1).max(90).default(7),
  units: z.enum(["metric", "imperial"]).optional()
});

const CreateAuthUrlInput = z.object({
  redirectUri: z.string().url(),
  state: z.string().min(1).optional()
});

const ExchangeCodeInput = z.object({
  code: z.string().min(1),
  redirectUri: z.string().url(),
  codeVerifier: z.string().min(20)
});

const WeeklyCoachingPacketInput = z.object({
  athleteId: z.string().min(1).default("athlete"),
  units: z.enum(["metric", "imperial"]).optional(),
  weekEndDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  targetSleepMinutesPerDay: z.number().int().min(300).max(600).default(420)
});

const RunSummaryInput = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    day: z.string().min(1).optional(),
    units: z.enum(["metric", "imperial"]).optional()
  })
  .refine((value) => Boolean(value.date || value.day), {
    message: "Provide either 'date' (YYYY-MM-DD) or 'day' (for example: last friday)."
  });

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: "google_health_list_metrics",
      description: "List all supported Google Health metrics this server can fetch.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {}
      }
    },
    {
      name: "google_health_get_metric",
      description: "Fetch one Google Health metric for the last N days.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          metric: {
            type: "string",
            enum: [...SUPPORTED_METRICS],
            description: "Metric name to fetch"
          },
          periodDays: {
            type: "integer",
            minimum: 1,
            maximum: 90,
            description: "Number of days to fetch"
          },
          units: {
            type: "string",
            enum: ["metric", "imperial"],
            description: "Unit system for compatible metrics"
          }
        },
        required: ["metric"]
      }
    },
    {
      name: "google_health_create_oauth_url",
      description: "Create a Google OAuth authorization URL for one-time consent with PKCE.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          redirectUri: {
            type: "string",
            format: "uri",
            description: "Redirect URI configured in Google OAuth client"
          },
          state: {
            type: "string",
            description: "Optional CSRF state string"
          }
        },
        required: ["redirectUri"]
      }
    },
    {
      name: "google_health_exchange_oauth_code",
      description: "Exchange an OAuth authorization code for refresh/access tokens.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          code: {
            type: "string",
            description: "Authorization code returned by Google"
          },
          redirectUri: {
            type: "string",
            format: "uri",
            description: "Same redirect URI used in auth request"
          },
          codeVerifier: {
            type: "string",
            description: "PKCE code verifier returned by google_health_create_oauth_url"
          }
        },
        required: ["code", "redirectUri", "codeVerifier"]
      }
    },
    {
      name: "google_health_check_connection",
      description: "Validate credentials by refreshing an access token.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {}
      }
    },
    {
      name: "google_health_get_weekly_coaching_packet",
      description: "Build a weekly coaching packet with raw metrics, derived indicators, risk flags, and a conservative plan decision.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          athleteId: {
            type: "string",
            description: "Athlete identifier included in the packet"
          },
          units: {
            type: "string",
            enum: ["metric", "imperial"],
            description: "Unit system for compatible metrics"
          },
          weekEndDate: {
            type: "string",
            description: "Optional packet end date in YYYY-MM-DD; defaults to today"
          },
          targetSleepMinutesPerDay: {
            type: "integer",
            minimum: 300,
            maximum: 600,
            description: "Daily sleep target in minutes used for sleep debt"
          }
        }
      }
    },
    {
      name: "google_health_get_run_summary",
      description: "Summarize a single run day using Google Health daily data. Assumes one run per day.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          date: {
            type: "string",
            description: "Target date in YYYY-MM-DD"
          },
          day: {
            type: "string",
            description: "Natural day reference, for example: today, yesterday, last friday"
          },
          units: {
            type: "string",
            enum: ["metric", "imperial"],
            description: "Unit system for compatible metrics"
          }
        }
      }
    }
  ]
}));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = request.params.arguments ?? {};

  if (name === "google_health_list_metrics") {
    return textResult(
      JSON.stringify(
        {
          metrics: SUPPORTED_METRICS,
          defaultUnits: "metric"
        },
        null,
        2
      )
    );
  }

  if (name === "google_health_create_oauth_url") {
    const input = CreateAuthUrlInput.parse(args);
    const client = createClient({ allowMissingRefreshToken: true });
    const response = client.createAuthorizationUrl(input.redirectUri, input.state);
    return textResult(JSON.stringify(response, null, 2));
  }

  if (name === "google_health_exchange_oauth_code") {
    const input = ExchangeCodeInput.parse(args);
    const client = createClient({ allowMissingRefreshToken: true });
    const response = await client.exchangeAuthorizationCode(input.code, input.redirectUri, input.codeVerifier);

    return textResult(
      JSON.stringify(
        {
          refreshToken: response.refreshToken,
          accessToken: response.accessToken,
          note: "Set GOOGLE_HEALTH_REFRESH_TOKEN to refreshToken before calling google_health_get_metric."
        },
        null,
        2
      )
    );
  }

  if (name === "google_health_check_connection") {
    const client = createClient();
    const accessToken = await client.getAccessToken();
    return textResult(
      JSON.stringify(
        {
          ok: true,
          accessTokenPreview: `${accessToken.slice(0, 10)}...`
        },
        null,
        2
      )
    );
  }

  if (name === "google_health_get_metric") {
    const input = GetMetricInput.parse(args);
    const client = createClient();
    const units = (input.units ?? (process.env.GOOGLE_HEALTH_UNITS === "imperial" ? "imperial" : "metric")) as UnitSystem;

    const result = await client.getMetric(input.metric as SupportedMetric, input.periodDays, units);
    return textResult(JSON.stringify(result, null, 2));
  }

  if (name === "google_health_get_weekly_coaching_packet") {
    const input = WeeklyCoachingPacketInput.parse(args);
    const client = createClient();
    const units = (input.units ?? (process.env.GOOGLE_HEALTH_UNITS === "imperial" ? "imperial" : "metric")) as UnitSystem;
    const packet = await buildWeeklyCoachingPacket(client, {
      athleteId: input.athleteId,
      units,
      weekEndDate: input.weekEndDate,
      targetSleepMinutesPerDay: input.targetSleepMinutesPerDay
    });
    return textResult(JSON.stringify(packet, null, 2));
  }

  if (name === "google_health_get_run_summary") {
    const input = RunSummaryInput.parse(args);
    const client = createClient();
    const units = (input.units ?? (process.env.GOOGLE_HEALTH_UNITS === "imperial" ? "imperial" : "metric")) as UnitSystem;
    const targetDate = resolveTargetDate(input.date, input.day, new Date());
    const todayDate = toIsoDate(new Date());
    const periodDays = daysBetweenIso(targetDate, todayDate) + 1;

    if (periodDays < 1) {
      throw new Error("Target date is in the future.");
    }

    const [sessions, restingHeartRate, dailyVo2Max, runVo2Max] = await Promise.all([
      client.getExerciseSessions(Math.max(periodDays + 28, 35), units),
      client.getMetric("restingHeartRate", periodDays, units),
      client.getMetric("dailyVo2Max", periodDays, units),
      client.getMetric("runVo2Max", periodDays, units)
    ]);

    const runSessionsOnDate = sessions.filter(
      (session) => session.localDate === targetDate && /run/i.test(session.exerciseType)
    );

    if (runSessionsOnDate.length === 0) {
      return textResult(
        JSON.stringify(
          {
            date: targetDate,
            foundRunSession: false,
            message: "No run session found on this date in Google Health exercise data.",
            availableSessions: sessions
              .filter((session) => session.localDate === targetDate)
              .map((session) => ({
                id: session.id,
                exerciseType: session.exerciseType,
                displayName: session.displayName,
                startTimeUtc: session.startTime,
                endTimeUtc: session.endTime,
                startTimeUk: formatUkTime(session.startTime),
                endTimeUk: session.endTime ? formatUkTime(session.endTime) : null
              }))
          },
          null,
          2
        )
      );
    }

    // Assumes one run per day; if multiple exist, pick the earliest start-time run.
    const selected = runSessionsOnDate.sort((a, b) => (a.startTime < b.startTime ? -1 : 1))[0];
    const priorRun = findPriorRunSession(sessions, selected.id, targetDate);

    const summary = {
      date: targetDate,
      foundRunSession: true,
      assumption: "One run per day; if multiple runs exist, earliest start-time run is selected.",
      session: {
        id: selected.id,
        exerciseType: selected.exerciseType,
        displayName: selected.displayName,
        startTimeUtc: selected.startTime,
        endTimeUtc: selected.endTime,
        startTimeUk: formatUkTime(selected.startTime),
        endTimeUk: selected.endTime ? formatUkTime(selected.endTime) : null,
        activeDurationSeconds: selected.activeDurationSeconds
      },
      metrics: {
        distance: {
          value: selected.distanceKm,
          unit: units === "imperial" ? "mi" : "km"
        },
        steps: {
          value: selected.steps,
          unit: "steps"
        },
        calories: {
          value: selected.caloriesKcal,
          unit: "kcal"
        },
        averageHeartRate: {
          value: selected.averageHeartRateBpm,
          unit: "bpm"
        },
        averagePace: {
          value: paceFromSecondsPerMeter(selected.averagePaceSecondsPerMeter, units),
          unit: units === "imperial" ? "min/mi" : "min/km"
        },
        activeZoneMinutes: {
          value: selected.activeZoneMinutes,
          unit: "min"
        },
        heartRateZones: {
          lightSeconds: selected.heartRateZoneSeconds.light,
          moderateSeconds: selected.heartRateZoneSeconds.moderate,
          vigorousSeconds: selected.heartRateZoneSeconds.vigorous,
          peakSeconds: selected.heartRateZoneSeconds.peak
        },
        restingHeartRate: {
          value: valueForDate(restingHeartRate.points, targetDate),
          unit: "bpm"
        },
        dailyVo2Max: {
          value: valueForDate(dailyVo2Max.points, targetDate),
          unit: "ml/kg/min"
        },
        runVo2Max: {
          value: valueForDate(runVo2Max.points, targetDate),
          unit: "ml/kg/min"
        }
      },
      comparison: priorRun
        ? {
            referenceDate: priorRun.localDate,
            distanceDeltaKm: delta(selected.distanceKm, priorRun.distanceKm),
            averagePaceDeltaMinPerKm: delta(
              paceFromSecondsPerMeter(selected.averagePaceSecondsPerMeter, units),
              paceFromSecondsPerMeter(priorRun.averagePaceSecondsPerMeter, units)
            ),
            averageHeartRateDeltaBpm: delta(selected.averageHeartRateBpm, priorRun.averageHeartRateBpm),
            durationDeltaMinutes: delta(secondsToMinutes(selected.activeDurationSeconds), secondsToMinutes(priorRun.activeDurationSeconds)),
            activeZoneMinutesDelta: delta(selected.activeZoneMinutes, priorRun.activeZoneMinutes)
          }
        : null
    };

    const summaryMarkdown = buildRunSummaryMarkdown(summary);

    return textResult(JSON.stringify({ ...summary, summaryMarkdown }, null, 2));
  }

  throw new Error(`Unknown tool: ${name}`);
});

function createClient(options?: { allowMissingRefreshToken?: boolean }): GoogleHealthClient {
  const clientId = process.env.GOOGLE_HEALTH_CLIENT_ID || "";
  const clientSecret = process.env.GOOGLE_HEALTH_CLIENT_SECRET || "";
  const refreshToken = process.env.GOOGLE_HEALTH_REFRESH_TOKEN || "";

  if (!clientId || !clientSecret) {
    throw new Error("Missing GOOGLE_HEALTH_CLIENT_ID or GOOGLE_HEALTH_CLIENT_SECRET environment variable.");
  }

  if (!options?.allowMissingRefreshToken && !refreshToken) {
    throw new Error("Missing GOOGLE_HEALTH_REFRESH_TOKEN environment variable.");
  }

  return new GoogleHealthClient({
    googleClientId: clientId,
    googleClientSecret: clientSecret,
    googleRefreshToken: refreshToken
  });
}

function textResult(text: string) {
  return {
    content: [
      {
        type: "text" as const,
        text
      }
    ]
  };
}

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

async function buildWeeklyCoachingPacket(
  client: GoogleHealthClient,
  options: {
    athleteId: string;
    units: UnitSystem;
    weekEndDate?: string;
    targetSleepMinutesPerDay: number;
  }
) {
  const [
    restingHeartRate,
    sleepDuration,
    sleepEfficiency,
    activeMinutes,
    distance,
    steps,
    calories,
    dailyVo2Max,
    runVo2Max
  ] = await Promise.all([
    client.getMetric("restingHeartRate", 42, options.units),
    getMetricOrNull(client, "sleepDuration", 28, options.units),
    getMetricOrNull(client, "sleepEfficiency", 28, options.units),
    client.getMetric("activeMinutes", 28, options.units),
    client.getMetric("distance", 56, options.units),
    client.getMetric("steps", 28, options.units),
    getMetricOrNull(client, "calories", 28, options.units),
    client.getMetric("dailyVo2Max", 84, options.units),
    client.getMetric("runVo2Max", 84, options.units)
  ]);

  const endDate = options.weekEndDate ?? toIsoDate(new Date());
  const weekDates = listDateRange(shiftIsoDate(endDate, -6), endDate);

  const rhrByDate = mapMetricPoints(restingHeartRate.points);
  const sleepDurationMinutesByDate = mapMetricPoints(sleepDuration?.points ?? [], (value) => value * 60);
  const sleepEfficiencyByDate = mapMetricPoints(sleepEfficiency?.points ?? []);
  const activeMinutesByDate = mapMetricPoints(activeMinutes.points);
  const distanceByDate = mapMetricPoints(distance.points);
  const stepsByDate = mapMetricPoints(steps.points);
  const caloriesByDate = mapMetricPoints(calories?.points ?? []);
  const dailyVo2MaxByDate = mapMetricPoints(dailyVo2Max.points);

  const rawDaily = weekDates.map((date) => ({
    date,
    steps: stepsByDate.get(date) ?? null,
    distanceKm: distanceByDate.get(date) ?? null,
    restingHeartRateBpm: rhrByDate.get(date) ?? null,
    sleepDurationMin: sleepDurationMinutesByDate.get(date) ?? null,
    sleepEfficiencyPct: sleepEfficiencyByDate.get(date) ?? null,
    activeMinutes: activeMinutesByDate.get(date) ?? null,
    caloriesKcal: caloriesByDate.get(date) ?? null,
    dailyVo2Max: dailyVo2MaxByDate.get(date) ?? null
  }));

  const rhr7dAvg = averageValues(rhrByDate, shiftIsoDate(endDate, -6), endDate);
  const rhr14dAvg = averageValues(rhrByDate, shiftIsoDate(endDate, -13), endDate);
  const sleepDuration7dAvgMin = averageValues(sleepDurationMinutesByDate, shiftIsoDate(endDate, -6), endDate);
  const sleepEfficiency7dAvgPct = averageValues(sleepEfficiencyByDate, shiftIsoDate(endDate, -6), endDate);
  const distance7dTotalKm = sumValues(distanceByDate, shiftIsoDate(endDate, -6), endDate);
  const distancePrev7dTotalKm = sumValues(distanceByDate, shiftIsoDate(endDate, -13), shiftIsoDate(endDate, -7));
  const distanceWoWDeltaPct = percentageDelta(distancePrev7dTotalKm, distance7dTotalKm);
  const activeMinutes7dTotal = sumValues(activeMinutesByDate, shiftIsoDate(endDate, -6), endDate);
  const activeMinutesPrev7dTotal = sumValues(activeMinutesByDate, shiftIsoDate(endDate, -13), shiftIsoDate(endDate, -7));
  const activeMinutesWoWDeltaPct = percentageDelta(activeMinutesPrev7dTotal, activeMinutes7dTotal);
  const chronicDistance28dTotal = sumValues(distanceByDate, shiftIsoDate(endDate, -34), shiftIsoDate(endDate, -7));
  const chronicWeeklyAvgKm = chronicDistance28dTotal / 4;
  const acuteChronicDistanceRatio = safeDivide(distance7dTotalKm, chronicWeeklyAvgKm);
  const sleepDebt7dMin = Math.max(0, options.targetSleepMinutesPerDay * 7 - sumValues(sleepDurationMinutesByDate, shiftIsoDate(endDate, -6), endDate));
  const vo2Trend4to8w = vo2Trend(runVo2Max.points);

  const flags: string[] = [];
  if (rhr7dAvg !== null && rhr14dAvg !== null && rhr7dAvg - rhr14dAvg >= 5) {
    flags.push("RHR_ELEVATED");
  }
  if (sleepDuration7dAvgMin !== null && sleepDuration7dAvgMin < 390) {
    flags.push("SLEEP_LOW");
  }
  if (sleepEfficiency7dAvgPct !== null && sleepEfficiency7dAvgPct < 80) {
    flags.push("SLEEP_EFFICIENCY_LOW");
  }
  if (distanceWoWDeltaPct !== null && distanceWoWDeltaPct > 15) {
    flags.push("LOAD_SPIKE");
  }
  if (acuteChronicDistanceRatio !== null && acuteChronicDistanceRatio > 1.3) {
    flags.push("ACUTE_CHRONIC_HIGH");
  }

  const missingDailyCount = rawDaily.filter((entry) => entry.distanceKm === null && entry.restingHeartRateBpm === null && entry.sleepDurationMin === null).length;
  if (missingDailyCount >= 2) {
    flags.push("DATA_GAP");
  }

  if (!calories) {
    flags.push("OPTIONAL_CALORIES_UNAVAILABLE");
  }

  if (!sleepDuration || !sleepEfficiency) {
    flags.push("OPTIONAL_SLEEP_UNAVAILABLE");
  }

  let status: "green" | "amber" | "red" = "green";
  let recommendedAction: "progress" | "hold" | "deload" = "progress";
  let nextWeekVolumeAdjustmentPct = 0;

  const redSignals = [
    rhr7dAvg !== null && rhr14dAvg !== null && rhr7dAvg - rhr14dAvg >= 5,
    sleepDuration7dAvgMin !== null && sleepDuration7dAvgMin < 390,
    sleepEfficiency7dAvgPct !== null && sleepEfficiency7dAvgPct < 80,
    distanceWoWDeltaPct !== null && distanceWoWDeltaPct > 15,
    acuteChronicDistanceRatio !== null && acuteChronicDistanceRatio > 1.3
  ].filter(Boolean).length;

  const amberSignals = [
    rhr7dAvg !== null && rhr14dAvg !== null && rhr7dAvg - rhr14dAvg >= 3,
    sleepDuration7dAvgMin !== null && sleepDuration7dAvgMin < 420,
    sleepEfficiency7dAvgPct !== null && sleepEfficiency7dAvgPct < 85,
    distanceWoWDeltaPct !== null && distanceWoWDeltaPct > 10,
    acuteChronicDistanceRatio !== null && acuteChronicDistanceRatio > 1.15
  ].filter(Boolean).length;

  if (redSignals >= 2 || flags.includes("RHR_ELEVATED") || flags.includes("ACUTE_CHRONIC_HIGH")) {
    status = "red";
    recommendedAction = "deload";
    nextWeekVolumeAdjustmentPct = -25;
  } else if (amberSignals >= 2) {
    status = "amber";
    recommendedAction = "hold";
    nextWeekVolumeAdjustmentPct = -10;
  }

  return {
    athlete: {
      id: options.athleteId,
      weekStart: shiftIsoDate(endDate, -6),
      weekEnd: endDate,
      units: {
        distance: options.units === "imperial" ? "mi" : "km",
        heartRate: "bpm",
        sleepDuration: "minutes"
      }
    },
    rawDaily,
    rawWeekly: {
      runVo2Max: runVo2Max.points
        .filter((point) => point.value !== null)
        .map((point) => ({ date: point.date, value: point.value }))
    },
    derived: {
      rhr7dAvg,
      rhr14dAvg,
      sleepDuration7dAvgMin,
      sleepEfficiency7dAvgPct,
      distance7dTotalKm,
      distancePrev7dTotalKm,
      distanceWoWDeltaPct,
      activeMinutes7dTotal,
      activeMinutesWoWDeltaPct,
      acuteChronicDistanceRatio,
      sleepDebt7dMin,
      vo2Trend4to8w
    },
    flags,
    decision: {
      status,
      recommendedAction,
      nextWeekVolumeAdjustmentPct
    }
  };
}

function mapMetricPoints(
  points: Array<{ date: string; value: number | null }>,
  mapper?: (value: number) => number
): Map<string, number | null> {
  const map = new Map<string, number | null>();
  for (const point of points) {
    if (point.value === null) {
      map.set(point.date, null);
      continue;
    }

    map.set(point.date, mapper ? mapper(point.value) : point.value);
  }
  return map;
}

function listDateRange(startIsoDate: string, endIsoDate: string): string[] {
  const results: string[] = [];
  let current = startIsoDate;
  while (current <= endIsoDate) {
    results.push(current);
    current = shiftIsoDate(current, 1);
  }
  return results;
}

function averageValues(values: Map<string, number | null>, startIsoDate: string, endIsoDate: string): number | null {
  const entries = listDateRange(startIsoDate, endIsoDate)
    .map((date) => values.get(date))
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value));

  if (entries.length === 0) {
    return null;
  }

  return round(entries.reduce((sum, value) => sum + value, 0) / entries.length, 2);
}

function sumValues(values: Map<string, number | null>, startIsoDate: string, endIsoDate: string): number {
  const total = listDateRange(startIsoDate, endIsoDate)
    .map((date) => values.get(date))
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    .reduce((sum, value) => sum + value, 0);

  return round(total, 2);
}

function percentageDelta(previous: number, current: number): number | null {
  if (previous <= 0) {
    return null;
  }

  return round(((current - previous) / previous) * 100, 2);
}

function safeDivide(numerator: number, denominator: number): number | null {
  if (denominator <= 0) {
    return null;
  }

  return round(numerator / denominator, 2);
}

function vo2Trend(points: Array<{ date: string; value: number | null }>): "up" | "flat" | "down" {
  const nonNull = points.filter((point): point is { date: string; value: number } => point.value !== null);
  if (nonNull.length < 8) {
    return "flat";
  }

  const sorted = [...nonNull].sort((a, b) => (a.date < b.date ? -1 : 1));
  const recent = sorted.slice(-28);
  const older = sorted.slice(-56, -28);

  const recentAvg = recent.length > 0 ? recent.reduce((sum, point) => sum + point.value, 0) / recent.length : null;
  const olderAvg = older.length > 0 ? older.reduce((sum, point) => sum + point.value, 0) / older.length : null;

  if (recentAvg === null || olderAvg === null) {
    return "flat";
  }

  const delta = recentAvg - olderAvg;
  if (delta > 0.5) {
    return "up";
  }
  if (delta < -0.5) {
    return "down";
  }
  return "flat";
}

function shiftIsoDate(isoDate: string, days: number): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return toIsoDate(date);
}

function daysBetweenIso(startIsoDate: string, endIsoDate: string): number {
  const start = new Date(`${startIsoDate}T00:00:00Z`);
  const end = new Date(`${endIsoDate}T00:00:00Z`);
  const msPerDay = 24 * 60 * 60 * 1000;
  return Math.round((end.getTime() - start.getTime()) / msPerDay);
}

function valueForDate(points: Array<{ date: string; value: number | null }>, targetDate: string): number | null {
  const match = points.find((point) => point.date === targetDate);
  return match?.value ?? null;
}

function resolveTargetDate(date: string | undefined, day: string | undefined, now: Date): string {
  if (date) {
    return date;
  }

  if (!day) {
    throw new Error("Missing date input.");
  }

  const normalized = day.trim().toLowerCase();
  const todayIso = toIsoDate(now);
  if (normalized === "today") {
    return todayIso;
  }
  if (normalized === "yesterday") {
    return shiftIsoDate(todayIso, -1);
  }

  const match = normalized.match(/^(last|this)?\s*(monday|mon|tuesday|tue|wednesday|wed|thursday|thu|friday|fri|saturday|sat|sunday|sun)$/);
  if (!match) {
    throw new Error(`Unsupported day value '${day}'. Use values like today, yesterday, or last friday.`);
  }

  const qualifier = match[1] ?? "last";
  const dayName = match[2];
  const weekday = weekdayFromName(dayName);
  const currentWeekday = now.getUTCDay();
  let delta = (currentWeekday - weekday + 7) % 7;

  if (qualifier === "last" && delta === 0) {
    delta = 7;
  }

  return shiftIsoDate(todayIso, -delta);
}

function paceFromSecondsPerMeter(secondsPerMeter: number | null, units: UnitSystem): number | null {
  if (secondsPerMeter === null || !Number.isFinite(secondsPerMeter) || secondsPerMeter <= 0) {
    return null;
  }

  const metersPerUnit = units === "imperial" ? 1609.344 : 1000;
  return round((secondsPerMeter * metersPerUnit) / 60, 2);
}

function formatUkTime(timestamp: string): string | null {
  const parsed = new Date(timestamp);
  if (!Number.isFinite(parsed.valueOf())) {
    return null;
  }

  const formatted = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
    timeZoneName: "short"
  }).format(parsed);

  return formatted.replace(",", "");
}

function buildRunSummaryMarkdown(summary: {
  date: string;
  foundRunSession: boolean;
  session: {
    displayName: string | null;
    startTimeUk: string | null;
    endTimeUk: string | null;
    activeDurationSeconds: number | null;
  };
  metrics: {
    distance: { value: number | null; unit: string };
    averagePace: { value: number | null; unit: string };
    averageHeartRate: { value: number | null; unit: string };
    activeZoneMinutes: { value: number | null; unit: string };
    heartRateZones: {
      lightSeconds: number;
      moderateSeconds: number;
      vigorousSeconds: number;
      peakSeconds: number;
    };
    calories: { value: number | null; unit: string };
    steps: { value: number | null; unit: string };
    restingHeartRate: { value: number | null; unit: string };
    runVo2Max: { value: number | null; unit: string };
    dailyVo2Max: { value: number | null; unit: string };
  };
  comparison: {
    referenceDate: string | null;
    distanceDeltaKm: number | null;
    averagePaceDeltaMinPerKm: number | null;
    averageHeartRateDeltaBpm: number | null;
    durationDeltaMinutes: number | null;
    activeZoneMinutesDelta: number | null;
  } | null;
}): string {
  const title = summary.session.displayName ?? "Run Session";
  const weekday = weekdayFromIso(summary.date);
  const duration = formatDuration(summary.session.activeDurationSeconds);
  const effortPct = effortPercent(summary.metrics.activeZoneMinutes.value, summary.session.activeDurationSeconds);
  const hrZoneLines = formatHeartRateZoneBars(summary.metrics.heartRateZones);
  const comparisonLines = formatComparisonLines(summary.comparison, summary.metrics.averagePace.unit);

  return [
    `## 🏃 ${weekday} Run Summary`,
    "",
    `**Session:** ${title}`,
    `**Date:** ${summary.date}`,
    `**Time (UK):** ${summary.session.startTimeUk ?? "n/a"} → ${summary.session.endTimeUk ?? "n/a"}`,
    `**Duration:** ${duration}`,
    "",
    "| Metric | Value |",
    "|---|---:|",
    `| Distance | ${formatMetric(summary.metrics.distance.value, 2)} ${summary.metrics.distance.unit} |`,
    `| Average Pace | ${formatMetric(summary.metrics.averagePace.value, 2)} ${summary.metrics.averagePace.unit} |`,
    `| Average HR | ${formatMetric(summary.metrics.averageHeartRate.value, 0)} ${summary.metrics.averageHeartRate.unit} |`,
    `| Active Zone Minutes | ${formatMetric(summary.metrics.activeZoneMinutes.value, 0)} ${summary.metrics.activeZoneMinutes.unit} |`,
    `| Calories | ${formatMetric(summary.metrics.calories.value, 0)} ${summary.metrics.calories.unit} |`,
    `| Steps | ${formatMetric(summary.metrics.steps.value, 0)} ${summary.metrics.steps.unit} |`,
    `| Resting HR (day) | ${formatMetric(summary.metrics.restingHeartRate.value, 0)} ${summary.metrics.restingHeartRate.unit} |`,
    `| Run VO2 Max | ${formatMetric(summary.metrics.runVo2Max.value, 2)} ${summary.metrics.runVo2Max.unit} |`,
    `| Daily VO2 Max | ${formatMetric(summary.metrics.dailyVo2Max.value, 2)} ${summary.metrics.dailyVo2Max.unit} |`,
    "",
    `**Pace Index:** ${sparkBar(paceIndex(summary.metrics.averagePace.value, summary.metrics.averagePace.unit), 10)} ${formatMetric(summary.metrics.averagePace.value, 2)} ${summary.metrics.averagePace.unit}`,
    `**Effort Index:** ${sparkBar(effortPct, 10)} ${formatMetric(effortPct, 0)}%`,
    "",
    "**HR Zone Split**",
    ...hrZoneLines,
    "",
    "**Compact Comparison**",
    ...comparisonLines
  ].join("\n");
}

function weekdayFromIso(isoDate: string): string {
  const parsed = new Date(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(parsed.valueOf())) {
    return "Run";
  }

  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    weekday: "long"
  }).format(parsed);
}

function formatDuration(totalSeconds: number | null): string {
  if (totalSeconds === null || !Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return "n/a";
  }

  const seconds = Math.round(totalSeconds);
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;
  return `${minutes}m ${String(remainingSeconds).padStart(2, "0")}s`;
}

function formatMetric(value: number | null, digits: number): string {
  if (value === null || !Number.isFinite(value)) {
    return "n/a";
  }

  return value.toFixed(digits);
}

function findPriorRunSession(
  sessions: ExerciseSession[],
  selectedId: string,
  selectedDate: string
) {
  return sessions
    .filter((session) => /run/i.test(session.exerciseType) && session.id !== selectedId && session.localDate !== null && session.localDate < selectedDate)
    .sort((a, b) => (a.startTime < b.startTime ? 1 : -1))[0] ?? null;
}

function secondsToMinutes(seconds: number | null): number | null {
  if (seconds === null || !Number.isFinite(seconds)) {
    return null;
  }

  return round(seconds / 60, 2);
}

function delta(current: number | null, previous: number | null): number | null {
  if (current === null || previous === null || !Number.isFinite(current) || !Number.isFinite(previous)) {
    return null;
  }

  return round(current - previous, 2);
}

function effortPercent(activeZoneMinutes: number | null, durationSeconds: number | null): number {
  if (activeZoneMinutes === null || durationSeconds === null || durationSeconds <= 0) {
    return 0;
  }

  const durationMinutes = durationSeconds / 60;
  const raw = (activeZoneMinutes / durationMinutes) * 100;
  return round(Math.max(0, Math.min(100, raw)), 0);
}

function paceIndex(paceValue: number | null, paceUnit: string): number {
  if (paceValue === null || !Number.isFinite(paceValue)) {
    return 0;
  }

  const slow = paceUnit === "min/mi" ? 16 : 10;
  const fast = paceUnit === "min/mi" ? 7 : 4.5;
  const normalized = ((slow - paceValue) / (slow - fast)) * 100;
  return Math.max(0, Math.min(100, round(normalized, 0)));
}

function sparkBar(percent: number, width: number): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * width);
  return `[${"#".repeat(filled)}${"-".repeat(Math.max(0, width - filled))}]`;
}

function formatHeartRateZoneBars(zones: { lightSeconds: number; moderateSeconds: number; vigorousSeconds: number; peakSeconds: number }): string[] {
  const total = zones.lightSeconds + zones.moderateSeconds + zones.vigorousSeconds + zones.peakSeconds;
  if (total <= 0) {
    return ["- n/a"];
  }

  return [
    `- Light:    ${sparkBar((zones.lightSeconds / total) * 100, 10)} ${formatMetric((zones.lightSeconds / total) * 100, 0)}%`,
    `- Moderate: ${sparkBar((zones.moderateSeconds / total) * 100, 10)} ${formatMetric((zones.moderateSeconds / total) * 100, 0)}%`,
    `- Vigorous: ${sparkBar((zones.vigorousSeconds / total) * 100, 10)} ${formatMetric((zones.vigorousSeconds / total) * 100, 0)}%`,
    `- Peak:     ${sparkBar((zones.peakSeconds / total) * 100, 10)} ${formatMetric((zones.peakSeconds / total) * 100, 0)}%`
  ];
}

function formatComparisonLines(
  comparison: {
    referenceDate: string | null;
    distanceDeltaKm: number | null;
    averagePaceDeltaMinPerKm: number | null;
    averageHeartRateDeltaBpm: number | null;
    durationDeltaMinutes: number | null;
    activeZoneMinutesDelta: number | null;
  } | null,
  paceUnit: string
): string[] {
  if (!comparison) {
    return ["- No prior run available in lookback window."];
  }

  const paceDirection =
    comparison.averagePaceDeltaMinPerKm === null
      ? "n/a"
      : comparison.averagePaceDeltaMinPerKm < 0
        ? "faster"
        : "slower";

  return [
    `- vs ${comparison.referenceDate ?? "prior run"}`,
    `- Distance: ${formatSigned(comparison.distanceDeltaKm, " km")}`,
    `- Pace: ${formatSigned(comparison.averagePaceDeltaMinPerKm, ` ${paceUnit}`)} (${paceDirection})`,
    `- Avg HR: ${formatSigned(comparison.averageHeartRateDeltaBpm, " bpm")}`,
    `- Duration: ${formatSigned(comparison.durationDeltaMinutes, " min")}`,
    `- AZM: ${formatSigned(comparison.activeZoneMinutesDelta, " min")}`
  ];
}

function formatSigned(value: number | null, suffix: string): string {
  if (value === null || !Number.isFinite(value)) {
    return "n/a";
  }

  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}${suffix}`;
}

function weekdayFromName(name: string): number {
  const normalized = name.toLowerCase();
  const map: Record<string, number> = {
    sunday: 0,
    sun: 0,
    monday: 1,
    mon: 1,
    tuesday: 2,
    tue: 2,
    wednesday: 3,
    wed: 3,
    thursday: 4,
    thu: 4,
    friday: 5,
    fri: 5,
    saturday: 6,
    sat: 6
  };

  const resolved = map[normalized];
  if (resolved === undefined) {
    throw new Error(`Unsupported weekday '${name}'.`);
  }

  return resolved;
}

function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

async function getMetricOrNull(
  client: GoogleHealthClient,
  metric: SupportedMetric,
  periodDays: number,
  units: UnitSystem
) {
  try {
    return await client.getMetric(metric, periodDays, units);
  } catch {
    return null;
  }
}

main().catch((error) => {
  process.stderr.write(`Fatal MCP server error: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});

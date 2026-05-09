import { createHash, randomBytes } from "node:crypto";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const HEALTH_API_BASE = "https://health.googleapis.com/v4";

export const SUPPORTED_METRICS = [
  "steps",
  "distance",
  "restingHeartRate",
  "sleepDuration",
  "activeMinutes",
  "calories",
  "sleepEfficiency",
  "dailyVo2Max",
  "runVo2Max"
] as const;

export type SupportedMetric = (typeof SUPPORTED_METRICS)[number];
export type UnitSystem = "metric" | "imperial";

export interface ClientSecrets {
  googleClientId: string;
  googleClientSecret: string;
  googleRefreshToken: string;
}

export interface MetricResult {
  metric: SupportedMetric;
  metricLabel: string;
  displayUnit: string;
  points: Array<{ date: string; value: number | null }>;
}

export interface AccessTokenResponse {
  accessToken: string;
  expiresInSeconds: number | null;
}

export interface AuthorizationUrlResponse {
  authorizationUrl: string;
  state: string;
  codeVerifier: string;
}

export interface ExerciseSession {
  id: string;
  exerciseType: string;
  displayName: string | null;
  startTime: string;
  endTime: string | null;
  startUtcOffsetSeconds: number | null;
  endUtcOffsetSeconds: number | null;
  localDate: string | null;
  activeDurationSeconds: number | null;
  caloriesKcal: number | null;
  distanceKm: number | null;
  steps: number | null;
  averageHeartRateBpm: number | null;
  averagePaceSecondsPerMeter: number | null;
  activeZoneMinutes: number | null;
  heartRateZoneSeconds: {
    light: number;
    moderate: number;
    vigorous: number;
    peak: number;
  };
}

export class GoogleHealthClient {
  private tokenCache: { accessToken: string; expiresAt: number } | null = null;

  constructor(private readonly secrets: ClientSecrets) {}

  createAuthorizationUrl(redirectUri: string, state?: string): AuthorizationUrlResponse {
    const generatedState = state ?? this.randomHex(16);
    const codeVerifier = this.randomBase64Url(48);
    const codeChallenge = this.sha256Base64Url(codeVerifier);

    const authorizeUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authorizeUrl.searchParams.set("client_id", this.secrets.googleClientId);
    authorizeUrl.searchParams.set("redirect_uri", redirectUri);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("scope", [
      "https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly",
      "https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly",
      "https://www.googleapis.com/auth/googlehealth.sleep.readonly"
    ].join(" "));
    authorizeUrl.searchParams.set("access_type", "offline");
    authorizeUrl.searchParams.set("prompt", "consent");
    authorizeUrl.searchParams.set("state", generatedState);
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");

    return {
      authorizationUrl: authorizeUrl.toString(),
      state: generatedState,
      codeVerifier
    };
  }

  async exchangeAuthorizationCode(code: string, redirectUri: string, codeVerifier: string): Promise<{ refreshToken: string | null; accessToken: string | null; raw: unknown }> {
    const body = new URLSearchParams({
      client_id: this.secrets.googleClientId,
      client_secret: this.secrets.googleClientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code_verifier: codeVerifier
    });

    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`Token exchange failed: ${response.status} ${JSON.stringify(payload)}`);
    }

    const parsed = payload as { refresh_token?: string; access_token?: string };
    return {
      refreshToken: parsed.refresh_token ?? null,
      accessToken: parsed.access_token ?? null,
      raw: payload
    };
  }

  async getMetric(metric: SupportedMetric, periodDays: number, units: UnitSystem): Promise<MetricResult> {
    const accessToken = await this.getAccessToken();

    if (metric === "steps") {
      return {
        metric,
        metricLabel: "Steps",
        displayUnit: "steps",
        points: await this.fetchDailyRollupMetric(accessToken, "steps", periodDays, this.extractStepsRollupValue.bind(this))
      };
    }

    if (metric === "distance") {
      return {
        metric,
        metricLabel: "Distance",
        displayUnit: units === "imperial" ? "mi" : "km",
        points: await this.fetchDailyRollupMetric(accessToken, "distance", periodDays, (rollup) => {
          const millimeters = this.extractDistanceRollupValue(rollup);
          return this.convertDistance(millimeters, units);
        })
      };
    }

    if (metric === "restingHeartRate") {
      return {
        metric,
        metricLabel: "Resting Heart Rate",
        displayUnit: "bpm",
        points: await this.fetchDailyRestingHeartRate(accessToken, periodDays)
      };
    }

    if (metric === "sleepDuration") {
      return {
        metric,
        metricLabel: "Sleep Duration",
        displayUnit: "h",
        points: await this.fetchSleepDuration(accessToken, periodDays)
      };
    }

    if (metric === "activeMinutes") {
      const activeMinutesPeriodDays = Math.min(periodDays, 14);
      return {
        metric,
        metricLabel: "Active Minutes",
        displayUnit: "min",
        points: await this.fetchDailyRollupMetricWithFallback(accessToken, ["active-minutes", "active_minutes"], activeMinutesPeriodDays, this.extractActiveMinutesRollupValue.bind(this))
      };
    }

    if (metric === "calories") {
      const caloriesPeriodDays = Math.min(periodDays, 14);
      return {
        metric,
        metricLabel: "Calories",
        displayUnit: "kcal",
        points: await this.fetchDailyRollupMetricWithFallback(
          accessToken,
          ["total-calories", "calories-in-heart-rate-zone", "calories-expended", "calories_burned", "calories"],
          caloriesPeriodDays,
          this.extractCaloriesRollupValue.bind(this)
        )
      };
    }

    if (metric === "sleepEfficiency") {
      return {
        metric,
        metricLabel: "Sleep Efficiency",
        displayUnit: "%",
        points: await this.fetchSleepEfficiency(accessToken, periodDays)
      };
    }

    if (metric === "dailyVo2Max") {
      return {
        metric,
        metricLabel: "Daily VO2 Max",
        displayUnit: "ml/kg/min",
        points: await this.fetchDailyVo2Max(accessToken, periodDays)
      };
    }

    return {
      metric,
      metricLabel: "Run VO2 Max",
      displayUnit: "ml/kg/min",
      points: await this.fetchRunVo2Max(accessToken, periodDays)
    };
  }

  async getExerciseSessions(periodDays: number, units: UnitSystem): Promise<ExerciseSession[]> {
    const accessToken = await this.getAccessToken();
    const range = this.buildRange(periodDays);
    const rangeStartIso = range.startDate.toISOString().slice(0, 10);
    const rangeEndExclusiveIso = range.endDate.toISOString().slice(0, 10);

    const response = await this.fetchDataPointsListAllPages(accessToken, "users/me/dataTypes/exercise", { pageSize: 200 });
    const sessions: ExerciseSession[] = [];

    for (const point of response.dataPoints) {
      const exercise = point.exercise as {
        interval?: {
          startTime?: string;
          startUtcOffset?: string;
          endTime?: string;
          endUtcOffset?: string;
        };
        exerciseType?: string;
        displayName?: string;
        activeDuration?: string;
        metricsSummary?: {
          caloriesKcal?: number | string;
          distanceMillimeters?: number | string;
          steps?: number | string;
          averageHeartRateBeatsPerMinute?: number | string;
          averagePaceSecondsPerMeter?: number | string;
          activeZoneMinutes?: number | string;
          heartRateZoneDurations?: {
            lightTime?: string;
            moderateTime?: string;
            vigorousTime?: string;
            peakTime?: string;
          };
        };
      } | undefined;

      const startTime = exercise?.interval?.startTime;
      if (!startTime) {
        continue;
      }

      const startUtcOffsetSeconds = this.parseDurationSeconds(exercise?.interval?.startUtcOffset);
      const endUtcOffsetSeconds = this.parseDurationSeconds(exercise?.interval?.endUtcOffset);
      const localDate = this.timestampToLocalDateIso(startTime, startUtcOffsetSeconds);
      if (!localDate || localDate < rangeStartIso || localDate >= rangeEndExclusiveIso) {
        continue;
      }

      const distanceMillimeters = this.toNumber(exercise?.metricsSummary?.distanceMillimeters);
      const distance = Number.isFinite(distanceMillimeters)
        ? (units === "imperial" ? distanceMillimeters / 1609344 : distanceMillimeters / 1000000)
        : Number.NaN;

      const id = typeof point.name === "string" ? point.name.split("/").pop() ?? point.name : "unknown";
      sessions.push({
        id,
        exerciseType: String(exercise?.exerciseType ?? "UNKNOWN"),
        displayName: typeof exercise?.displayName === "string" ? exercise.displayName : null,
        startTime,
        endTime: exercise?.interval?.endTime ?? null,
        startUtcOffsetSeconds,
        endUtcOffsetSeconds,
        localDate,
        activeDurationSeconds: this.parseDurationSeconds(exercise?.activeDuration),
        caloriesKcal: this.toNullableFinite(this.toNumber(exercise?.metricsSummary?.caloriesKcal)),
        distanceKm: this.toNullableFinite(distance),
        steps: this.toNullableFinite(this.toNumber(exercise?.metricsSummary?.steps)),
        averageHeartRateBpm: this.toNullableFinite(this.toNumber(exercise?.metricsSummary?.averageHeartRateBeatsPerMinute)),
        averagePaceSecondsPerMeter: this.toNullableFinite(this.toNumber(exercise?.metricsSummary?.averagePaceSecondsPerMeter)),
        activeZoneMinutes: this.toNullableFinite(this.toNumber(exercise?.metricsSummary?.activeZoneMinutes)),
        heartRateZoneSeconds: {
          light: this.parseDurationSeconds(exercise?.metricsSummary?.heartRateZoneDurations?.lightTime) ?? 0,
          moderate: this.parseDurationSeconds(exercise?.metricsSummary?.heartRateZoneDurations?.moderateTime) ?? 0,
          vigorous: this.parseDurationSeconds(exercise?.metricsSummary?.heartRateZoneDurations?.vigorousTime) ?? 0,
          peak: this.parseDurationSeconds(exercise?.metricsSummary?.heartRateZoneDurations?.peakTime) ?? 0
        }
      });
    }

    sessions.sort((a, b) => (a.startTime < b.startTime ? -1 : 1));
    return sessions;
  }

  async getAccessToken(): Promise<string> {
    const skewMs = 60 * 1000;
    if (this.tokenCache && this.tokenCache.expiresAt > Date.now() + skewMs) {
      return this.tokenCache.accessToken;
    }

    const refreshed = await this.refreshAccessToken();
    return refreshed.accessToken;
  }

  private async refreshAccessToken(): Promise<AccessTokenResponse> {
    const body = new URLSearchParams({
      client_id: this.secrets.googleClientId,
      client_secret: this.secrets.googleClientSecret,
      refresh_token: this.secrets.googleRefreshToken,
      grant_type: "refresh_token"
    });

    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(`Token refresh failed: ${response.status} ${JSON.stringify(payload)}`);
    }

    const parsed = payload as { access_token?: string; expires_in?: number | string };
    if (!parsed.access_token) {
      throw new Error("Token refresh did not return an access token.");
    }

    const expiresInSeconds = this.toNumber(parsed.expires_in);
    const expiresInMs = Number.isFinite(expiresInSeconds) ? Math.max(expiresInSeconds * 1000, 5 * 60 * 1000) : 55 * 60 * 1000;

    this.tokenCache = {
      accessToken: parsed.access_token,
      expiresAt: Date.now() + expiresInMs
    };

    return {
      accessToken: parsed.access_token,
      expiresInSeconds: Number.isFinite(expiresInSeconds) ? expiresInSeconds : null
    };
  }

  private async fetchDailyRollupMetric(
    accessToken: string,
    dataType: string,
    periodDays: number,
    valueExtractor: (rollup: Record<string, unknown>) => number | null
  ): Promise<Array<{ date: string; value: number | null }>> {
    const parent = `users/me/dataTypes/${dataType}`;
    const url = `${HEALTH_API_BASE}/${parent}/dataPoints:dailyRollUp`;
    const range = this.buildRange(periodDays);

    const response = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        range: {
          start: this.buildCivilDate(range.startDate),
          end: this.buildCivilDate(range.endDate)
        },
        windowSizeDays: 1
      })
    });

    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`Google Health dailyRollUp failed (${dataType}): ${response.status} ${detail}`);
    }

    const body = (await response.json()) as { rollupDataPoints?: Array<Record<string, unknown>> };
    const dailyBest = new Map<string, number | null>();
    const rollups = Array.isArray(body.rollupDataPoints) ? body.rollupDataPoints : [];

    for (const rollup of rollups) {
      const civilStartTime = rollup.civilStartTime as { date?: CivilDate } | undefined;
      const date = this.civilDateToIso(civilStartTime?.date);
      if (!date) {
        continue;
      }

      const value = valueExtractor(rollup);
      const current = dailyBest.get(date);
      if (value === null) {
        if (!dailyBest.has(date)) {
          dailyBest.set(date, null);
        }
        continue;
      }

      // Daily rollups can include multiple records per date from different origins.
      // Use the largest value to avoid arbitrary undercount from overwrite order.
      if (current === null || current === undefined || value > current) {
        dailyBest.set(date, value);
      }
    }

    const points: Array<{ date: string; value: number | null }> = Array.from(dailyBest.entries()).map(([date, value]) => ({ date, value }));
    return this.fillAndSortDailyPoints(points, periodDays);
  }

  private async fetchDailyRollupMetricWithFallback(
    accessToken: string,
    dataTypes: string[],
    periodDays: number,
    valueExtractor: (rollup: Record<string, unknown>) => number | null
  ): Promise<Array<{ date: string; value: number | null }>> {
    let lastError: unknown = null;

    for (const dataType of dataTypes) {
      try {
        return await this.fetchDailyRollupMetric(accessToken, dataType, periodDays, valueExtractor);
      } catch (error) {
        lastError = error;
        const message = this.getErrorMessage(error);
        const isUnsupportedDataTypeError =
          message.includes("(404)") ||
          message.includes("INVALID_PARENT_DATA_TYPE_COLLECTION") ||
          message.includes("is not supported");

        if (!isUnsupportedDataTypeError) {
          throw error;
        }
      }
    }

    throw lastError ?? new Error("No supported data type was found for this metric.");
  }

  private async fetchDailyRestingHeartRate(accessToken: string, periodDays: number): Promise<Array<{ date: string; value: number | null }>> {
    const response = await this.fetchDataPointsList(accessToken, "users/me/dataTypes/daily-resting-heart-rate", { pageSize: 200 });
    const points: Array<{ date: string; value: number | null }> = [];

    for (const point of response.dataPoints) {
      const source = (point.dailyRestingHeartRate ?? point.daily_resting_heart_rate) as { date?: CivilDate; beatsPerMinute?: number | string } | undefined;
      if (!source?.date) {
        continue;
      }

      const date = this.civilDateToIso(source.date);
      const value = this.toNumber(source.beatsPerMinute);
      if (!date) {
        continue;
      }

      points.push({ date, value: Number.isFinite(value) ? value : null });
    }

    return this.fillAndSortDailyPoints(points, periodDays);
  }

  private async fetchSleepDuration(accessToken: string, periodDays: number): Promise<Array<{ date: string; value: number | null }>> {
    const totals = await this.fetchSleepDailyTotals(accessToken, periodDays);
    const points = Object.keys(totals.dailyMinutesAsleep).map((date) => ({ date, value: totals.dailyMinutesAsleep[date] / 60 }));
    return this.fillAndSortDailyPoints(points, periodDays);
  }

  private async fetchSleepEfficiency(accessToken: string, periodDays: number): Promise<Array<{ date: string; value: number | null }>> {
    const totals = await this.fetchSleepDailyTotals(accessToken, periodDays);
    const points: Array<{ date: string; value: number | null }> = [];

    for (const date of Object.keys(totals.dailyMinutesAsleep)) {
      const asleep = totals.dailyMinutesAsleep[date] || 0;
      const inBed = totals.dailyMinutesInBed[date] || 0;
      const efficiency = inBed > 0 ? (asleep / inBed) * 100 : null;
      points.push({ date, value: efficiency });
    }

    return this.fillAndSortDailyPoints(points, periodDays);
  }

  private async fetchSleepDailyTotals(accessToken: string, periodDays: number): Promise<{ dailyMinutesAsleep: Record<string, number>; dailyMinutesInBed: Record<string, number> }> {
    const range = this.buildRange(periodDays);
    const rangeStartIso = range.startDate.toISOString().slice(0, 10);
    const rangeEndExclusiveIso = range.endDate.toISOString().slice(0, 10);
    const filter = `sleep.interval.end_time >= \"${range.startDate.toISOString()}\" AND sleep.interval.end_time < \"${range.endDate.toISOString()}\"`;
    let response: { dataPoints: Array<Record<string, unknown>> };

    try {
      response = await this.fetchDataPointsList(accessToken, "users/me/dataTypes/sleep", { pageSize: 25, filter });
    } catch (error) {
      const message = this.getErrorMessage(error);
      if (!message.includes("INVALID_DATA_POINT_FILTER") && !message.includes("INVALID_DATA_POINT_FILTER_DATA_TYPE_MEMBER")) {
        throw error;
      }

      // Some accounts reject sleep filters; fall back to broad fetch and local date filtering.
      response = await this.fetchDataPointsList(accessToken, "users/me/dataTypes/sleep", { pageSize: 250 });
    }

    const dailyMinutesAsleep: Record<string, number> = {};
    const dailyMinutesInBed: Record<string, number> = {};

    for (const point of response.dataPoints) {
      const sleep = point.sleep as {
        interval?: {
          civilStartTime?: { date?: CivilDate };
          startTime?: string;
        };
        summary?: {
          minutesAsleep?: number | string;
          minutesInBed?: number | string;
        };
      } | undefined;

      if (!sleep?.summary) {
        continue;
      }

      const date =
        this.civilDateToIso(sleep.interval?.civilStartTime?.date) ??
        this.timestampToDateIso(sleep.interval?.startTime);

      if (!date) {
        continue;
      }

      if (date < rangeStartIso || date >= rangeEndExclusiveIso) {
        continue;
      }

      const minutesAsleep = this.toNumber(sleep.summary.minutesAsleep);
      const minutesInBed = this.toNumber(sleep.summary.minutesInBed);
      if (!Number.isFinite(minutesAsleep)) {
        continue;
      }

      dailyMinutesAsleep[date] = (dailyMinutesAsleep[date] || 0) + minutesAsleep;
      if (Number.isFinite(minutesInBed) && minutesInBed > 0) {
        dailyMinutesInBed[date] = (dailyMinutesInBed[date] || 0) + minutesInBed;
      }
    }

    return { dailyMinutesAsleep, dailyMinutesInBed };
  }

  private async fetchDailyVo2Max(accessToken: string, periodDays: number): Promise<Array<{ date: string; value: number | null }>> {
    const response = await this.fetchDataPointsList(accessToken, "users/me/dataTypes/daily-vo2-max", { pageSize: 200 });
    const points: Array<{ date: string; value: number | null }> = [];

    for (const point of response.dataPoints) {
      const source = (point.dailyVo2Max ?? point.daily_vo2_max) as {
        date?: CivilDate;
        startTime?: string;
        vo2Max?: number | string;
        runVo2Max?: number | string;
        millilitersPerMinutePerKilogram?: number | string;
        mlPerKgPerMin?: number | string;
        value?: number | string;
        rateAvg?: number | string;
        average?: number | string;
      } | undefined;

      if (!source) {
        continue;
      }

      const date =
        this.civilDateToIso(source.date) ??
        this.timestampToDateIso(source.startTime) ??
        this.timestampToDateIso(point.startTime as string | undefined);

      if (!date) {
        continue;
      }

      const value = this.extractVo2Value(source);
      points.push({ date, value: Number.isFinite(value) ? value : null });
    }

    return this.fillAndSortDailyPoints(points, periodDays);
  }

  private async fetchRunVo2Max(accessToken: string, periodDays: number): Promise<Array<{ date: string; value: number | null }>> {
    const response = await this.fetchDataPointsList(accessToken, "users/me/dataTypes/run-vo2-max", { pageSize: 400 });
    const daily = new Map<string, { sum: number; count: number }>();

    for (const point of response.dataPoints) {
      const source = (point.runVo2Max ?? point.run_vo2_max ?? point.vo2Max ?? point.vo2_max) as {
        interval?: {
          civilStartTime?: { date?: CivilDate };
          startTime?: string;
        };
        sampleTime?: {
          civilTime?: { date?: CivilDate };
          physicalTime?: string;
        };
        startTime?: string;
        vo2Max?: number | string;
        runVo2Max?: number | string;
        millilitersPerMinutePerKilogram?: number | string;
        mlPerKgPerMin?: number | string;
        value?: number | string;
        rateAvg?: number | string;
        average?: number | string;
      } | undefined;

      if (!source) {
        continue;
      }

      const date =
        this.civilDateToIso(source.interval?.civilStartTime?.date) ??
        this.civilDateToIso(source.sampleTime?.civilTime?.date) ??
        this.timestampToDateIso(source.interval?.startTime) ??
        this.timestampToDateIso(source.sampleTime?.physicalTime) ??
        this.timestampToDateIso(source.startTime) ??
        this.timestampToDateIso(point.startTime as string | undefined);

      if (!date) {
        continue;
      }

      const value = this.extractVo2Value(source);
      if (value === null || !Number.isFinite(value)) {
        continue;
      }

      const existing = daily.get(date);
      if (!existing) {
        daily.set(date, { sum: value, count: 1 });
      } else {
        existing.sum += value;
        existing.count += 1;
      }
    }

    const points: Array<{ date: string; value: number | null }> = [];
    for (const [date, aggregate] of daily.entries()) {
      points.push({ date, value: aggregate.count > 0 ? aggregate.sum / aggregate.count : null });
    }

    return this.fillAndSortDailyPoints(points, periodDays);
  }

  private async fetchDataPointsList(
    accessToken: string,
    parent: string,
    query: { pageSize?: number; filter?: string }
  ): Promise<{ dataPoints: Array<Record<string, unknown>> }> {
    const params = new URLSearchParams();
    if (query.pageSize) {
      params.set("pageSize", String(query.pageSize));
    }
    if (query.filter) {
      params.set("filter", query.filter);
    }

    const url = `${HEALTH_API_BASE}/${parent}/dataPoints?${params.toString()}`;
    const response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`
      }
    });

    if (!response.ok) {
      const detail = await response.text();
      throw new Error(`Google Health list failed (${parent}): ${response.status} ${detail}`);
    }

    const body = (await response.json()) as { dataPoints?: Array<Record<string, unknown>> };
    return { dataPoints: Array.isArray(body.dataPoints) ? body.dataPoints : [] };
  }

  private async fetchDataPointsListAllPages(
    accessToken: string,
    parent: string,
    query: { pageSize?: number; filter?: string }
  ): Promise<{ dataPoints: Array<Record<string, unknown>> }> {
    const pageSize = query.pageSize ?? 200;
    const all: Array<Record<string, unknown>> = [];
    let pageToken: string | null = null;

    while (true) {
      const params = new URLSearchParams();
      params.set("pageSize", String(pageSize));
      if (query.filter) {
        params.set("filter", query.filter);
      }
      if (pageToken) {
        params.set("pageToken", pageToken);
      }

      const url = `${HEALTH_API_BASE}/${parent}/dataPoints?${params.toString()}`;
      const response = await fetch(url, {
        headers: {
          Authorization: `Bearer ${accessToken}`
        }
      });

      if (!response.ok) {
        const detail = await response.text();
        throw new Error(`Google Health list failed (${parent}): ${response.status} ${detail}`);
      }

      const body = (await response.json()) as { dataPoints?: Array<Record<string, unknown>>; nextPageToken?: string };
      if (Array.isArray(body.dataPoints)) {
        all.push(...body.dataPoints);
      }

      pageToken = typeof body.nextPageToken === "string" && body.nextPageToken.length > 0 ? body.nextPageToken : null;
      if (!pageToken) {
        break;
      }
    }

    return { dataPoints: all };
  }

  private extractVo2Value(source: Record<string, unknown>): number | null {
    const candidates = [
      source.vo2Max,
      source.runVo2Max,
      source.millilitersPerMinutePerKilogram,
      source.mlPerKgPerMin,
      source.value,
      source.rateAvg,
      source.average
    ];

    for (const candidate of candidates) {
      const parsed = this.toNumber(candidate);
      if (!Number.isFinite(parsed)) {
        continue;
      }

      if (parsed > 200) {
        return parsed / 100;
      }

      return parsed;
    }

    return null;
  }

  private extractStepsRollupValue(rollup: Record<string, unknown>): number | null {
    return this.pickFirstNumeric(rollup.steps as Record<string, unknown> | undefined, ["countSum", "count", "sum", "countAvg"]);
  }

  private extractDistanceRollupValue(rollup: Record<string, unknown>): number | null {
    return this.pickFirstNumeric(rollup.distance as Record<string, unknown> | undefined, ["millimetersSum", "millimeters", "sum"]);
  }

  private extractActiveMinutesRollupValue(rollup: Record<string, unknown>): number | null {
    const source = (rollup.activeMinutes ?? rollup.active_minutes) as Record<string, unknown> | undefined;
    const byLevel = source?.activeMinutesRollupByActivityLevel;
    if (Array.isArray(byLevel)) {
      let total = 0;
      let hasValue = false;
      for (const level of byLevel) {
        if (!level || typeof level !== "object") {
          continue;
        }

        const parsed = this.toNumber((level as Record<string, unknown>).activeMinutesSum);
        if (Number.isFinite(parsed)) {
          total += parsed;
          hasValue = true;
        }
      }

      if (hasValue) {
        return total;
      }
    }

    return this.pickFirstNumeric(source, ["activeMinutesSum", "minutesSum", "minutes", "sum", "countSum", "count"]);
  }

  private extractCaloriesRollupValue(rollup: Record<string, unknown>): number | null {
    const source = (rollup.totalCalories ?? rollup.calories ?? rollup.caloriesExpended ?? rollup.calories_expended) as Record<string, unknown> | undefined;
    return this.pickFirstNumeric(source, ["kcalSum", "kilocaloriesSum", "kilocalories", "caloriesSum", "calories", "sum"]);
  }

  private convertDistance(millimeters: number | null, units: UnitSystem): number | null {
    if (millimeters === null || !Number.isFinite(millimeters)) {
      return null;
    }

    return units === "imperial" ? millimeters / 1609344 : millimeters / 1000000;
  }

  private pickFirstNumeric(source: Record<string, unknown> | undefined, preferredKeys: string[]): number | null {
    if (!source || typeof source !== "object") {
      return null;
    }

    for (const key of preferredKeys) {
      if (Object.prototype.hasOwnProperty.call(source, key)) {
        const parsed = this.toNumber(source[key]);
        if (Number.isFinite(parsed)) {
          return parsed;
        }
      }
    }

    for (const value of Object.values(source)) {
      const parsed = this.toNumber(value);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }

    return null;
  }

  private fillAndSortDailyPoints(
    points: Array<{ date: string; value: number | null }>,
    periodDays: number
  ): Array<{ date: string; value: number | null }> {
    const range = this.buildRange(periodDays);
    const byDate = new Map<string, number | null>();

    for (const point of points) {
      if (!point?.date) {
        continue;
      }

      if (!byDate.has(point.date) || point.value !== null) {
        byDate.set(point.date, point.value);
      }
    }

    const filled: Array<{ date: string; value: number | null }> = [];
    for (let dayOffset = 0; dayOffset < periodDays; dayOffset += 1) {
      const day = new Date(range.startDate);
      day.setUTCDate(day.getUTCDate() + dayOffset);
      const date = day.toISOString().slice(0, 10);
      filled.push({
        date,
        value: byDate.has(date) ? (byDate.get(date) ?? null) : null
      });
    }

    return filled;
  }

  private buildRange(periodDays: number): { startDate: Date; endDate: Date } {
    const today = new Date();
    const endDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1));
    const startDate = new Date(endDate);
    startDate.setUTCDate(startDate.getUTCDate() - periodDays);
    return { startDate, endDate };
  }

  private buildCivilDate(date: Date): { date: CivilDate } {
    return {
      date: {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate()
      }
    };
  }

  private civilDateToIso(civilDate: CivilDate | undefined): string | null {
    if (!civilDate?.year || !civilDate.month || !civilDate.day) {
      return null;
    }

    const yyyy = String(civilDate.year).padStart(4, "0");
    const mm = String(civilDate.month).padStart(2, "0");
    const dd = String(civilDate.day).padStart(2, "0");
    return `${yyyy}-${mm}-${dd}`;
  }

  private timestampToDateIso(timestamp: string | undefined): string | null {
    if (!timestamp) {
      return null;
    }

    const date = new Date(timestamp);
    if (!Number.isFinite(date.valueOf())) {
      return null;
    }

    return date.toISOString().slice(0, 10);
  }

  private timestampToLocalDateIso(timestamp: string, utcOffsetSeconds: number | null): string | null {
    const parsed = new Date(timestamp);
    if (!Number.isFinite(parsed.valueOf())) {
      return null;
    }

    const shifted = new Date(parsed.getTime() + (utcOffsetSeconds ?? 0) * 1000);
    return shifted.toISOString().slice(0, 10);
  }

  private parseDurationSeconds(duration: string | undefined): number | null {
    if (!duration || typeof duration !== "string") {
      return null;
    }

    const trimmed = duration.trim();
    if (/^-?\d+(\.\d+)?s$/.test(trimmed)) {
      const parsed = Number.parseFloat(trimmed.slice(0, -1));
      return Number.isFinite(parsed) ? parsed : null;
    }

    return null;
  }

  private toNullableFinite(value: number): number | null {
    return Number.isFinite(value) ? value : null;
  }

  private toNumber(value: unknown): number {
    if (typeof value === "number") {
      return value;
    }

    if (typeof value === "string") {
      const parsed = Number.parseFloat(value);
      return Number.isFinite(parsed) ? parsed : Number.NaN;
    }

    return Number.NaN;
  }

  private randomHex(bytes: number): string {
    return randomBytes(bytes).toString("hex");
  }

  private randomBase64Url(bytes: number): string {
    return randomBytes(bytes)
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }

  private sha256Base64Url(value: string): string {
    const hash = this.sha256(value);
    return hash
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/g, "");
  }

  private sha256(value: string): string {
    return createHash("sha256").update(value).digest("base64");
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }

    return String(error);
  }
}

interface CivilDate {
  year: number;
  month: number;
  day: number;
}

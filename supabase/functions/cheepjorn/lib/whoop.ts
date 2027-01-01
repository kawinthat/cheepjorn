// Talks to WHOOP's official API (v2): sign-in, token renewal, reading records.
// Read-only: the only thing this app can change at WHOOP is to disconnect itself.

import { hmacSha256Base64, safeEqual } from "./crypto.ts";
import type { Sql } from "./db.ts";
import { MINUTE } from "./thai.ts";

export const SCOPES = [
  "offline", // lets the app renew its access without asking again
  "read:recovery", "read:cycles", "read:sleep", "read:workout", // only what the analysis uses: no name, email, height or weight
];

/** The owner has to press "connect WHOOP" again. */
export class ReconnectNeeded extends Error {}
/** WHOOP is unreachable or busy. Trying again later is enough. */
export class WhoopUnavailable extends Error {}

export interface WhoopDeps {
  sql: Sql;
  fetch: typeof fetch;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  base: string;
}

interface TokenResponse { access_token: string; refresh_token?: string; expires_in: number }

interface Page<T> { records?: T[]; next_token?: string | null }

export class Whoop {
  constructor(private readonly d: WhoopDeps) {}

  authorizeUrl(clientId: string, redirectUri: string, state: string): string {
    const q = new URLSearchParams({
      response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: SCOPES.join(" "), state,
    });
    return `${this.d.base}/oauth/oauth2/auth?${q}`;
  }

  private async askForToken(fields: Record<string, string>): Promise<{ status: number; token: TokenResponse | null }> {
    let res: Response;
    try {
      res = await this.d.fetch(`${this.d.base}/oauth/oauth2/token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
        body: new URLSearchParams(fields).toString(),
      });
    } catch {
      throw new WhoopUnavailable("token request failed");
    }
    if (res.ok) return { status: res.status, token: await res.json() };
    await res.body?.cancel();
    return { status: res.status, token: null };
  }

  private expiry = (t: TokenResponse) => new Date(this.d.now().getTime() + t.expires_in * 1000);

  /** Trades the one-time code from WHOOP's consent page for tokens. */
  async exchange(code: string, redirectUri: string): Promise<boolean> {
    const { sql } = this.d;
    const [a] = await sql`select client_id, client_secret from cheepjorn.whoop_account`;
    const { token, status } = await this.askForToken({
      grant_type: "authorization_code", code, redirect_uri: redirectUri,
      client_id: a!.client_id, client_secret: a!.client_secret,
    });
    if (!token?.refresh_token) {
      if (status >= 500) throw new WhoopUnavailable(`token exchange answered ${status}`);
      return false;
    }
    await sql`
      update cheepjorn.whoop_account set
        access_token = ${token.access_token}, refresh_token = ${token.refresh_token}, token_expires_at = ${this.expiry(token)},
        status = 'connected', connected_at = ${this.d.now()}, last_error = null`;
    return true;
  }

  /**
   * A valid access token. WHOOP replaces both tokens at every renewal and the old pair stops working,
   * so two renewals at once would break the connection. Locking the row makes them take turns.
   */
  private async accessToken(rejected?: string): Promise<string> {
    const { sql } = this.d;
    const fresh = (a: Record<string, unknown>) =>
      typeof a.access_token === "string" && a.access_token !== rejected &&
      a.token_expires_at instanceof Date && a.token_expires_at.getTime() > this.d.now().getTime() + MINUTE;

    const [seen] = await sql`select status, access_token, token_expires_at from cheepjorn.whoop_account`;
    if (seen!.status !== "connected") throw new ReconnectNeeded("not connected");
    if (fresh(seen!)) return seen!.access_token;

    const token = await sql.begin(async (tx) => {
      const [a] = await tx`select * from cheepjorn.whoop_account for update`;
      if (a!.status !== "connected") return null;
      if (fresh(a!)) return a!.access_token as string; // someone else renewed it while we waited
      const { status, token } = await this.askForToken({
        grant_type: "refresh_token", refresh_token: a!.refresh_token, scope: "offline",
        client_id: a!.client_id, client_secret: a!.client_secret,
      });
      if (token) {
        await tx`
          update cheepjorn.whoop_account set
            access_token = ${token.access_token}, refresh_token = ${token.refresh_token ?? a!.refresh_token},
            token_expires_at = ${this.expiry(token)}, last_error = null`;
        return token.access_token;
      }
      if (status === 429 || status >= 500) throw new WhoopUnavailable(`token renewal answered ${status}`);
      await tx`
        update cheepjorn.whoop_account set status = 'reauth', access_token = null, refresh_token = null, last_error = 'renewal refused'`;
      return null;
    });
    if (!token) throw new ReconnectNeeded("renewal refused");
    return token;
  }

  /** Reads one resource. Returns null when WHOOP says it does not exist. */
  async get<T>(path: string, params: Record<string, string> = {}): Promise<T | null> {
    const q = new URLSearchParams(params).toString();
    const url = `${this.d.base}/developer/v2${path}${q ? "?" + q : ""}`;
    let rejected: string | undefined;
    for (let attempt = 1; ; attempt++) {
      const token = await this.accessToken(rejected);
      let res: Response;
      try {
        res = await this.d.fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
      } catch {
        if (attempt >= 3) throw new WhoopUnavailable("request failed");
        await this.d.sleep(500 * attempt);
        continue;
      }
      if (res.ok) return await res.json() as T;
      await res.body?.cancel();
      if (res.status === 404) return null;
      if (res.status === 401 && !rejected) {
        rejected = token; // the token was withdrawn early: renew once and try again
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        await this.d.sql`update cheepjorn.whoop_account set status = 'reauth', last_error = ${`read refused (${res.status})`}`;
        throw new ReconnectNeeded("read refused");
      }
      if (attempt >= 3) throw new WhoopUnavailable(`${path} answered ${res.status}`);
      const wait = res.status === 429 ? Math.min(Number(res.headers.get("X-RateLimit-Reset")) || 5, 30) * 1000 : 500 * attempt;
      await this.d.sleep(wait);
    }
  }

  /** Reads every page of a list between two moments. */
  async list<T>(path: string, from: Date, to?: Date): Promise<T[]> {
    const out: T[] = [];
    let next: string | undefined;
    do {
      const params: Record<string, string> = { limit: "25", start: from.toISOString() };
      if (to) params.end = to.toISOString();
      if (next) params.nextToken = next;
      const page = await this.get<Page<T>>(path, params);
      out.push(...(page?.records ?? []));
      next = page?.next_token || undefined;
    } while (next);
    return out;
  }

  async revoke(): Promise<void> {
    try {
      const token = await this.accessToken();
      const res = await this.d.fetch(`${this.d.base}/developer/v2/user/access`, {
        method: "DELETE", headers: { Authorization: `Bearer ${token}` },
      });
      await res.body?.cancel();
    } catch {
      // Already disconnected at WHOOP, or unreachable. Forgetting the tokens below is what matters.
    }
    await this.d.sql`
      update cheepjorn.whoop_account set status = 'none', access_token = null, refresh_token = null,
        token_expires_at = null, whoop_user_id = null, backfill_done = false, last_sync_at = null, last_cycle_at = null`;
  }
}

/** WHOOP signs each call: base64(HMAC-SHA256(timestamp + body, client secret)). */
export async function isFromWhoop(req: Headers, body: string, clientSecret: string): Promise<boolean> {
  const signature = req.get("X-WHOOP-Signature");
  const timestamp = req.get("X-WHOOP-Signature-Timestamp");
  if (!signature || !timestamp) return false;
  return safeEqual(await hmacSha256Base64(clientSecret, timestamp + body), signature);
}

// ---------------------------------------------------------------- records as WHOOP sends them

interface Base { user_id: number; created_at: string; updated_at: string; score_state: string }
export interface ApiCycle extends Base {
  id: number; start: string; end?: string | null; timezone_offset: string; step_count?: number | null;
  score?: { strain: number; kilojoule: number; average_heart_rate: number; max_heart_rate: number };
}
export interface ApiSleep extends Base {
  id: string; cycle_id: number; start: string; end: string; timezone_offset: string; nap: boolean;
  score?: {
    stage_summary: {
      total_in_bed_time_milli: number; total_awake_time_milli: number; total_no_data_time_milli: number;
      total_light_sleep_time_milli: number; total_slow_wave_sleep_time_milli: number; total_rem_sleep_time_milli: number;
      sleep_cycle_count: number; disturbance_count: number;
    };
    sleep_needed: {
      baseline_milli: number; need_from_sleep_debt_milli: number; need_from_recent_strain_milli: number; need_from_recent_nap_milli: number;
    };
    respiratory_rate?: number; sleep_performance_percentage?: number; sleep_consistency_percentage?: number; sleep_efficiency_percentage?: number;
  };
}
export interface ApiRecovery extends Base {
  cycle_id: number; sleep_id: string;
  score?: {
    user_calibrating: boolean; recovery_score: number; resting_heart_rate: number; hrv_rmssd_milli: number;
    spo2_percentage?: number; skin_temp_celsius?: number;
  };
}
export interface ApiWorkout extends Base {
  id: string; start: string; end: string; timezone_offset: string; sport_name: string;
  score?: {
    strain: number; average_heart_rate: number; max_heart_rate: number; kilojoule: number; distance_meter?: number;
    zone_durations: Record<`zone_${"zero" | "one" | "two" | "three" | "four" | "five"}_milli`, number>;
  };
}

// ---------------------------------------------------------------- and as this app stores them

export const cycleRow = (c: ApiCycle) => ({
  id: c.id, start_at: c.start, end_at: c.end ?? null, tz_offset: c.timezone_offset, score_state: c.score_state,
  strain: c.score?.strain ?? null, kilojoule: c.score?.kilojoule ?? null,
  avg_hr: c.score?.average_heart_rate ?? null, max_hr: c.score?.max_heart_rate ?? null,
  steps: c.step_count ?? null, updated_at: c.updated_at,
});

export const sleepRow = (s: ApiSleep) => {
  const st = s.score?.stage_summary, need = s.score?.sleep_needed;
  return {
    id: s.id, cycle_id: s.cycle_id, start_at: s.start, end_at: s.end, tz_offset: s.timezone_offset, nap: s.nap, score_state: s.score_state,
    in_bed_ms: st?.total_in_bed_time_milli ?? null, awake_ms: st?.total_awake_time_milli ?? null, no_data_ms: st?.total_no_data_time_milli ?? null,
    light_ms: st?.total_light_sleep_time_milli ?? null, deep_ms: st?.total_slow_wave_sleep_time_milli ?? null, rem_ms: st?.total_rem_sleep_time_milli ?? null,
    sleep_cycles: st?.sleep_cycle_count ?? null, disturbances: st?.disturbance_count ?? null,
    need_base_ms: need?.baseline_milli ?? null, need_debt_ms: need?.need_from_sleep_debt_milli ?? null,
    need_strain_ms: need?.need_from_recent_strain_milli ?? null, need_nap_ms: need?.need_from_recent_nap_milli ?? null,
    resp_rate: s.score?.respiratory_rate ?? null, performance: s.score?.sleep_performance_percentage ?? null,
    consistency: s.score?.sleep_consistency_percentage ?? null, efficiency: s.score?.sleep_efficiency_percentage ?? null,
    updated_at: s.updated_at,
  };
};

export const recoveryRow = (r: ApiRecovery) => ({
  cycle_id: r.cycle_id, sleep_id: r.sleep_id, score_state: r.score_state, calibrating: r.score?.user_calibrating ?? false,
  score: r.score?.recovery_score ?? null, rhr: r.score?.resting_heart_rate ?? null, hrv: r.score?.hrv_rmssd_milli ?? null,
  spo2: r.score?.spo2_percentage ?? null, skin_temp: r.score?.skin_temp_celsius ?? null,
  created_at: r.created_at, updated_at: r.updated_at,
});

export const workoutRow = (sql: Sql, w: ApiWorkout) => {
  const z = w.score?.zone_durations;
  return {
    id: w.id, start_at: w.start, end_at: w.end, tz_offset: w.timezone_offset, sport: w.sport_name, score_state: w.score_state,
    strain: w.score?.strain ?? null, avg_hr: w.score?.average_heart_rate ?? null, max_hr: w.score?.max_heart_rate ?? null,
    kilojoule: w.score?.kilojoule ?? null, distance_m: w.score?.distance_meter ?? null,
    zone_ms: z
      ? sql.json([z.zone_zero_milli, z.zone_one_milli, z.zone_two_milli, z.zone_three_milli, z.zone_four_milli, z.zone_five_milli])
      : null,
    updated_at: w.updated_at,
  };
};

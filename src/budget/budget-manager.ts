import Redis from "ioredis";
import { config } from "../config.js";

export interface BudgetReservation {
  allowed: boolean;
  key: string;
  reservedTokens: number;
  currentUsage: number;
  reason?: string;
}

const RESERVE_LUA = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
local amount = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
if current + amount > limit then
  return {0, current, current}
end
local next_value = current + amount
redis.call('SET', KEYS[1], next_value)
if ttl > 0 and redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ttl)
end
return {1, current, next_value}
`;

const SETTLE_LUA = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
local actual = tonumber(ARGV[1])
local reserved = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local next_value = current - reserved + actual
if next_value < 0 then next_value = 0 end
redis.call('SET', KEYS[1], next_value)
if ttl > 0 and redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ttl)
end
return next_value
`;

export class BudgetManager {
  private redis: Redis;
  private keyPrefix = "ai_budget:daily:";

  constructor(redisInstance?: Redis) {
    this.redis =
      redisInstance ??
      new Redis({
        host: config.REDIS_HOST,
        port: config.REDIS_PORT,
        password: config.REDIS_PASSWORD,
        lazyConnect: true,
      });
  }

  private getTodayKey(): string {
    const today = new Date().toISOString().split("T")[0];
    return `${this.keyPrefix}${today}`;
  }

  private supportsEval(): boolean {
    return typeof (this.redis as unknown as { eval?: unknown }).eval === "function";
  }

  private async reserveAtomic(
    key: string,
    amount: number,
    limit: number,
    ttl: number
  ): Promise<{ allowed: boolean; currentUsage: number; nextUsage: number }> {
    if (this.supportsEval()) {
      const raw = await (this.redis as unknown as {
        eval: (
          script: string,
          numKeys: number,
          ...args: Array<string | number>
        ) => Promise<unknown>;
      }).eval(RESERVE_LUA, 1, key, amount, limit, ttl);

      const values = Array.isArray(raw) ? raw.map((part) => Number(part)) : [];
      return {
        allowed: values[0] === 1,
        currentUsage: Number.isFinite(values[1]) ? values[1] : 0,
        nextUsage: Number.isFinite(values[2]) ? values[2] : amount,
      };
    }

    // Deterministic fallback for in-memory test doubles only. Real Redis uses the Lua path above.
    const current = parseInt((await this.redis.get(key)) || "0", 10);
    if (current + amount > limit) {
      return { allowed: false, currentUsage: current, nextUsage: current };
    }
    const nextUsage = await this.redis.incrby(key, amount);
    await this.redis.expire(key, ttl);
    return { allowed: true, currentUsage: current, nextUsage };
  }

  private async settleAtomic(
    key: string,
    actualTokens: number,
    reservedTokens: number,
    ttl: number
  ): Promise<number> {
    if (this.supportsEval()) {
      const raw = await (this.redis as unknown as {
        eval: (
          script: string,
          numKeys: number,
          ...args: Array<string | number>
        ) => Promise<unknown>;
      }).eval(SETTLE_LUA, 1, key, actualTokens, reservedTokens, ttl);
      const value = Number(raw);
      return Number.isFinite(value) ? value : 0;
    }

    const current = parseInt((await this.redis.get(key)) || "0", 10);
    const next = Math.max(0, current - reservedTokens + actualTokens);
    await this.redis.incrby(key, next - current);
    await this.redis.expire(key, ttl);
    return next;
  }

  /**
   * Legacy pre-check. Kept for compatibility; it does not reserve capacity.
   * New callers should prefer reserve() and settle().
   */
  public async canExecute(estimatedTokens: number): Promise<{ allowed: boolean; currentUsage: number; reason?: string }> {
    if (!config.ENABLE_BUDGET_KILL_SWITCH) {
      return { allowed: true, currentUsage: 0 };
    }

    if (estimatedTokens > config.MAX_REQUEST_TOKEN_LIMIT) {
      return {
        allowed: false,
        currentUsage: 0,
        reason: `Estimated tokens (${estimatedTokens}) exceed max single-request threshold (${config.MAX_REQUEST_TOKEN_LIMIT})`,
      };
    }

    const key = this.getTodayKey();
    const current = parseInt((await this.redis.get(key)) || "0", 10);

    if (current + estimatedTokens > config.MAX_DAILY_TOKEN_BUDGET) {
      return {
        allowed: false,
        currentUsage: current,
        reason: `Daily token limit breached: current usage (${current}) + estimated (${estimatedTokens}) > limit (${config.MAX_DAILY_TOKEN_BUDGET})`,
      };
    }

    return { allowed: true, currentUsage: current };
  }

  /**
   * Atomically reserve estimated capacity before executing a request.
   * With a real Redis client this uses a Lua script on one Redis key/instance.
   */
  public async reserve(estimatedTokens: number): Promise<BudgetReservation> {
    if (!config.ENABLE_BUDGET_KILL_SWITCH) {
      return { allowed: true, key: "", reservedTokens: 0, currentUsage: 0 };
    }

    if (estimatedTokens > config.MAX_REQUEST_TOKEN_LIMIT) {
      return {
        allowed: false,
        key: "",
        reservedTokens: 0,
        currentUsage: 0,
        reason: `Estimated tokens (${estimatedTokens}) exceed max single-request threshold (${config.MAX_REQUEST_TOKEN_LIMIT})`,
      };
    }

    const key = this.getTodayKey();
    const result = await this.reserveAtomic(
      key,
      estimatedTokens,
      config.MAX_DAILY_TOKEN_BUDGET,
      172800
    );

    if (!result.allowed) {
      return {
        allowed: false,
        key,
        reservedTokens: 0,
        currentUsage: result.currentUsage,
        reason: `Daily token limit breached: current usage (${result.currentUsage}) + estimated (${estimatedTokens}) > limit (${config.MAX_DAILY_TOKEN_BUDGET})`,
      };
    }

    return {
      allowed: true,
      key,
      reservedTokens: estimatedTokens,
      currentUsage: result.currentUsage,
    };
  }

  /**
   * Replace a reservation's estimate with the actual token count.
   * Passing 0 releases the reservation after a failed provider call.
   */
  public async settle(reservation: BudgetReservation, actualTokens: number): Promise<number> {
    if (!config.ENABLE_BUDGET_KILL_SWITCH || !reservation.allowed || reservation.reservedTokens === 0) {
      return reservation.currentUsage;
    }

    return this.settleAtomic(
      reservation.key,
      Math.max(0, actualTokens),
      reservation.reservedTokens,
      172800
    );
  }

  /**
   * Atomically records actual tokens consumed by a completed LLM execution.
   * This remains a convenience method for callers not using reserve()/settle().
   */
  public async recordUsage(tokens: number): Promise<number> {
    const key = this.getTodayKey();
    const total = await this.redis.incrby(key, tokens);
    await this.redis.expire(key, 172800);
    return total;
  }
}

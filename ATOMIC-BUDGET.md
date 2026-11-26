# Atomic budget reservation

This document describes the reserve/settle path added in v1.1.0. It is a prototype helper for a single Redis instance, not a billing system or a guaranteed spending cap.

## Why it exists

The original worker used `canExecute()` to read today's usage and `recordUsage()` to increment it later. Two concurrent workers could both pass the check before either increment landed. The `reserve()`/`settle()` pair closes that gap for one Redis key.

## Behavior

`reserve(estimatedTokens)`:

1. Rejects estimates larger than `MAX_REQUEST_TOKEN_LIMIT`.
2. When a real Redis client is present, runs a Lua script against `ai_budget:daily:<YYYY-MM-DD>`:
   - reads current usage,
   - allows only when `current + estimated <= MAX_DAILY_TOKEN_BUDGET`,
   - sets the new value,
   - applies the existing 48-hour TTL when the key does not yet have one.
3. Returns `{ allowed, key, reservedTokens, currentUsage }`.

`settle(reservation, actualTokens)`:

1. Replaces `reservedTokens` with `actualTokens` on the same key.
2. Passing `0` releases the full reservation after a failed provider call.
3. Clamps the stored value at zero.
4. Preserves the 48-hour TTL.

`createResilientWorker()` uses this path:

- reserve before any provider call,
- settle to reported tokens on success,
- settle to zero when every provider fails.

## Compatibility

`canExecute()` and `recordUsage()` remain unchanged for callers that do not want reservations. They are not atomic together.

## Test coverage

Ten Vitest tests run with an in-memory Redis substitute:

- router initialization, primary success, failover and total failure,
- single-request ceiling, daily ceiling and 48-hour TTL,
- reservation blocks a second over-budget request,
- reservation settles down to reported usage,
- reservation rejects an over-limit estimate.

The in-memory substitute exercises the deterministic interface path. The Lua scripts are not integration-tested against a live Redis server in this package.

## Limits

- Atomicity is per key on one Redis instance. Redis Cluster cross-slot or multi-primary setups need separate design work.
- Provider-reported token counts are trusted. Live provider adapters are not bundled.
- This does not cap spend, prevent external API charges, or replace provider-side budgets.
- The examples still use mock providers and require separate deployment, security review and operational configuration.

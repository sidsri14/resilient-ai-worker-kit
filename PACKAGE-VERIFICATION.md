# Package verification

Version 1.1.0.

- Ten mock-based Vitest tests passed: router initialization, primary success, failover, total failure, single-request ceiling, daily ceiling, 48-hour TTL, atomic reservation blocking, reservation settle/refund and over-limit reservation rejection.
- `npm run build` (TypeScript compiler) passed.
- Source/test files matched the repository after newline normalization.
- Compiled `dist/` outputs are included. No live provider, Redis service or production deployment was tested.
- The Lua reserve/settle scripts were exercised only through the deterministic in-memory substitute. No live Redis integration test was performed.
- No performance, security, spending-cap or delivery guarantee is established by these checks.

# Resilient AI Worker Kit

[![DriftGuard CI Guard](https://img.shields.io/badge/DriftGuard-CI%20Guard%20Passed-blue)](https://github.com/marketplace/actions/driftguard-ci-guard)

An AI-assisted Node.js/TypeScript starter for exploring BullMQ queues, sequential provider fallback and Redis-backed token-usage checks. This is prototype code with mock providers, not a production-validated AI service.

## Included

- TypeScript source and precompiled JavaScript in `dist/`.
- A provider interface, sequential fallback router and mock providers for demonstrations.
- BullMQ queue/worker examples and Redis-backed daily usage accounting.
- Ten automated tests using mock providers and an in-memory Redis substitute.
- Environment example, lockfile and MIT `LICENSE`.

## Atomic budget reservation

`BudgetManager.reserve()` now reserves estimated tokens before a provider call. `settle()` replaces that estimate with the provider-reported count, or releases it to zero when every provider fails. The BullMQ worker uses this path automatically.

```ts
const reservation = await budgetManager.reserve(estimatedTokens);
if (!reservation.allowed) throw new Error(reservation.reason);

try {
  const response = await router.executeWithFailover(request);
  await budgetManager.settle(reservation, response.tokensUsed);
  return response;
} catch (err) {
  await budgetManager.settle(reservation, 0);
  throw err;
}
```

See `ATOMIC-BUDGET.md` for the exact Redis script behavior, test coverage and limitations.

## Limits to understand before using it

- Provider names in the examples are mock labels. Live OpenAI, Anthropic, Groq or Ollama API adapters are not included.
- `reserve()`/`settle()` perform an atomic check-and-reserve on one Redis key using a Lua script. This is not a cross-region, multi-primary or provider-enforced spending cap. The legacy `canExecute()`/`recordUsage()` pair still does not reserve capacity.
- Mock tests do not establish production throughput, billing accuracy, Redis integration reliability or operational safety.
- Deployment, live provider integration, security review and operational configuration require additional work.
- The source is also available publicly. The paid offering is a packaged distribution and the setup guidance described by the seller, not exclusive access to otherwise unavailable source code. Confirm the support scope before purchase.

## Local setup

Use a supported Node.js installation and a reachable Redis instance. Configure Redis using `.env.example`. No Redis service or paid provider account is bundled.

```sh
npm ci
npm test
npm run build
```

Copy `.env.example` to `.env` and configure your own local Redis settings before running `npm start`. The example pipeline uses mock providers. Never put live credentials in a shared package.

## Verification of this package

The source passed ten mock-based tests and the TypeScript compiler during package preparation. The compiled JavaScript outputs are included in `dist/`, including `dist/index.js`. Atomic Lua behavior is covered by the interface tests with an in-memory substitute; it has not been integration-tested against a live Redis deployment. See `PACKAGE-VERIFICATION.md` for the exact scope.

## Source and license

Public source: https://github.com/sidsri14/resilient-ai-worker-kit

The repository's MIT `LICENSE` is included unchanged. Dependencies have their own licenses. This document makes no additional licensing or attribution-waiver promise.

Contact: sidsri1502@gmail.com

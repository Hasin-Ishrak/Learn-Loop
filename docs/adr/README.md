# Architecture Decision Records

Every significant technical decision in LearnLoop is recorded here as an ADR.
An ADR explains **why** the code looks the way it does; it is not a tutorial.

| Number | Title                                               | Status   | Date       |
| ------ | --------------------------------------------------- | -------- | ---------- |
| 0001   | [Modular monolith with three entry points][1]       | Accepted | 2026-12-02 |
| 0002   | [Monorepo tooling (pnpm workspaces + Turborepo)][2] | Accepted | 2026-12-02 |
| 0003   | [Two database roles (app vs. owner)][3]             | Accepted | 2026-11-21 |
| 0004   | [BullMQ queue conventions][4]                       | Accepted | 2026-11-21 |
| 0005   | [Web framework and API access][5]                   | Accepted | 2026-11-21 |
| 0006   | [Shared contracts package][6]                       | Accepted | 2026-11-21 |
| 0007   | [Testing strategy][7]                               | Accepted | 2026-11-21 |
| 0008   | [CI pipeline][8]                                    | Accepted | 2026-12-01 |
| 0009   | [Tenancy and row-level security][9]                 | Accepted | 2026-12-05 |
| 0010   | [Token strategy and CSRF protection][10]            | Accepted | 2026-12-05 |
| 0011   | [Idempotency keys for creation POSTs][11]           | Accepted | 2026-12-05 |
| 0012   | [RBAC-only model, added keys and role tiers][12]    | Accepted | 2026-12-05 |
| 0013   | [Email invites and the notify worker][13]           | Accepted | 2026-12-05 |
| 0014   | [Permission caching and role-definition tier][14]   | Accepted | 2026-12-05 |
| 0015   | [Phone OTP signup and login][15]                    | Accepted | 2026-12-05 |
| 0016   | [TOTP 2FA and Google login][16]                     | Accepted | 2026-12-05 |
| 0017   | [Phone OTP off without an SMS provider][17]         | Accepted | 2026-12-06 |

[1]: ./0001-modular-monolith-three-entrypoints.md
[2]: ./0002-monorepo-tooling.md
[3]: ./0003-two-database-roles.md
[4]: ./0004-bullmq-queue-conventions.md
[5]: ./0005-web-framework-and-api-access.md
[6]: ./0006-shared-contracts-package.md
[7]: ./0007-testing-strategy.md
[8]: ./0008-ci-pipeline.md
[9]: ./0009-tenancy-and-rls.md
[10]: ./0010-token-strategy-and-csrf.md
[11]: ./0011-idempotency-keys.md
[12]: ./0012-rbac-model-and-role-tiers.md
[13]: ./0013-invites-and-notify-worker.md
[14]: ./0014-permission-caching.md
[15]: ./0015-phone-otp-login.md
[16]: ./0016-two-factor-and-google-login.md
[17]: ./0017-phone-otp-off-without-sms-provider.md

Statuses: `Proposed`, `Accepted`, `Deprecated`, `Superseded by NNNN`.

## Writing an ADR

1. Pick the next number (`0009`, ...) and a short kebab-case title:
   `0009-session-cookies-vs-jwt.md`.
2. Copy the template below and fill in every section. Keep it to roughly one
   page; link to code instead of pasting it.
3. Open it in the same pull request as the change it describes.
4. Add a row to the table above (newest last).

### Template

```markdown
# ADR NNNN — Title in sentence case

- **Status:** Proposed
- **Date:** YYYY-MM-DD

## Context

What forces are at play? What problem must be solved? What constraints
(language, runtime, team size, existing decisions) apply?

## Decision

What we will do, stated in the active voice. Include the rules that follow from
the decision, not just the headline choice.

## Consequences

What becomes easier, what becomes harder, and what must future contributors
remember? Include the costs and the follow-up work this creates.
```

## Rules

- **Never edit the decision of an accepted ADR.** If it changes, write a new ADR
  that supersedes it, set the old one's status to `Superseded by NNNN`, and link
  the two. Typos and link fixes are fine.
- Numbers are never reused, even if an ADR is superseded.
- One decision per ADR. If a document argues two independent choices, split it.
- ADRs are dated when accepted, not when first drafted.
- Keep ADRs in sync with `AGENTS.md`; the session log there records when a
  decision landed.

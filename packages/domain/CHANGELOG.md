# @thomasfosterau/effect-drizzle-ext-domain

## 0.13.2

### Patch Changes

- [#347](https://github.com/thomasfosterau/effect-drizzle-ext/pull/347) [`ab27cff`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/ab27cff0840efa71f9399202aa1764866c0b42fc) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Bind JSONB path segments as SQL parameters so schema keys containing quotes, commas, braces, or backslashes cannot alter the generated path expression.

- [#366](https://github.com/thomasfosterau/effect-drizzle-ext/pull/366) [`51e4a9d`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/51e4a9d6890557b5a64efc236926789e99401b17) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - First release: `@thomasfosterau/effect-domain`'s `Transaction`, repositories, reads and `Outbox` on PostgreSQL.

- [#350](https://github.com/thomasfosterau/effect-drizzle-ext/pull/350) [`8592f35`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/8592f35e8157460b4d4877fdcae2705fe5e5bc24) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Require effect-domain 0.1.1, enforce tenant scope when loading instances, and run read queries already narrowed by the kernel without reapplying their filters.
- Updated dependencies []:
  - @thomasfosterau/effect-drizzle-ext@0.13.2
  - @thomasfosterau/effect-drizzle-ext-pg@0.13.2

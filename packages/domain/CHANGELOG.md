# @thomasfosterau/effect-drizzle-ext-domain

## 0.15.0

### Minor Changes

- [#380](https://github.com/thomasfosterau/effect-drizzle-ext/pull/380) [`3e9a663`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/3e9a663fe13d683de16a03a97b15e6d4aaa64129) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Add `DomainStore.makeTables`: the four tables that effect-domain's `SqlDomainStore` keeps an Alchemy Domain model's events, command receipts and view snapshots in, as Drizzle tables for drizzle-kit to migrate. effect-domain's store then runs on the database's own `PgClient`, in the transaction `Transaction.layer` opens.

### Patch Changes

- [#378](https://github.com/thomasfosterau/effect-drizzle-ext/pull/378) [`e2932b5`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/e2932b518e3fdd739d5b96236de0baf58c268a8b) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Accept effect-domain 0.3 as well as 0.2.
- Updated dependencies []:
  - @thomasfosterau/effect-drizzle-ext@0.15.0
  - @thomasfosterau/effect-drizzle-ext-pg@0.15.0

## 0.14.0

### Minor Changes

- [#376](https://github.com/thomasfosterau/effect-drizzle-ext/pull/376) [`b95450d`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/b95450dbeb774c0bd017e3a61e2630bc38f41218) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Accept `@thomasfosterau/effect-ext` 0.14 to 0.17. `Compile` fails with a `CompileError` whose new reason is `UnsupportedFilter` for a filter it has no SQL for, such as effect-ext 0.15's `relates` and `asAt`, instead of throwing.

### Patch Changes

- Updated dependencies [[`b95450d`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/b95450dbeb774c0bd017e3a61e2630bc38f41218)]:
  - @thomasfosterau/effect-drizzle-ext@0.14.0
  - @thomasfosterau/effect-drizzle-ext-pg@0.14.0

## 0.13.3

### Patch Changes

- [#373](https://github.com/thomasfosterau/effect-drizzle-ext/pull/373) [`408f1e7`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/408f1e7a109a3662b4d292135e874e5336406872) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Spell out the one-letter parameter names in the declarations and doc comments, so an editor shows what each argument is. Behaviour is unchanged.
- Updated dependencies [[`408f1e7`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/408f1e7a109a3662b4d292135e874e5336406872)]:
  - @thomasfosterau/effect-drizzle-ext@0.13.3
  - @thomasfosterau/effect-drizzle-ext-pg@0.13.3

## 0.13.2

### Patch Changes

- [#347](https://github.com/thomasfosterau/effect-drizzle-ext/pull/347) [`ab27cff`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/ab27cff0840efa71f9399202aa1764866c0b42fc) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Bind JSONB path segments as SQL parameters so schema keys containing quotes, commas, braces, or backslashes cannot alter the generated path expression.

- [#366](https://github.com/thomasfosterau/effect-drizzle-ext/pull/366) [`51e4a9d`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/51e4a9d6890557b5a64efc236926789e99401b17) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - First release: `@thomasfosterau/effect-domain`'s `Transaction`, repositories, reads and `Outbox` on PostgreSQL.

- [#350](https://github.com/thomasfosterau/effect-drizzle-ext/pull/350) [`8592f35`](https://github.com/thomasfosterau/effect-drizzle-ext/commit/8592f35e8157460b4d4877fdcae2705fe5e5bc24) Thanks [@thomasfosterau](https://github.com/thomasfosterau)! - Require effect-domain 0.1.1, enforce tenant scope when loading instances, and run read queries already narrowed by the kernel without reapplying their filters.
- Updated dependencies []:
  - @thomasfosterau/effect-drizzle-ext@0.13.2
  - @thomasfosterau/effect-drizzle-ext-pg@0.13.2

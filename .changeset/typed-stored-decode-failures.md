---
"@thomasfosterau/effect-drizzle-ext-pg": minor
"@thomasfosterau/effect-drizzle-ext-domain": minor
---

Make stored data that no longer decodes a typed failure instead of a defect.

- pg (breaking): `Documents` `get` and `getMany` fail `StoredDocumentInvalid { hash, message, cause }` for a stored document the store's schema no longer decodes, and `put` fails `SchemaError` for a document that doesn't encode. Both join the `DocumentStore` error channel; a caller that treated the error type as the driver's alone now handles these too.
- domain (breaking): `ChainRepository` and `InstanceRepository` decode stored state with the aggregate's `stored` schema (its upgrade from older shapes, or its state schema) and fail `load` with effect-domain's `StoredStateInvalid` when it doesn't decode, including open statements and locales. `ChainRepository`'s `fromRow` now returns the stored state in its encoded form (`unknown`), which the repository decodes, and a retryable failure reading the head's version is `TransientFailure` rather than a defect. `InstanceRepository`'s `StatementStore` takes pg's new `Documents` errors.

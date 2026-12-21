---
"@thomasfosterau/effect-drizzle-ext-pg": minor
---

Make a stored document that no longer decodes a typed failure instead of a defect (breaking). `Documents` `get` and `getMany` fail `StoredDocumentInvalid { hash, message, cause }` for a stored document the store's schema no longer decodes, and `put` fails `SchemaError` for a document that doesn't encode. Both join the `DocumentStore` error channel; a caller that treated the error type as the driver's alone now handles these too.

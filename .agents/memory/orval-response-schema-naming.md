---
name: Orval response schema names
description: Avoid duplicate generated exports when naming OpenAPI response schemas.
---

Avoid naming an OpenAPI response component `<OperationIdPascal>Response`. Orval may generate a response schema with the same name, which creates duplicate exports in the generated `@workspace/api-zod` barrel and fails the workspace typecheck.

**Why:** Code generation succeeded but the chained library typecheck failed on the duplicate `CertifyCallerResponse` export.

**How to apply:** Give response components a domain-oriented name such as `AdminCertificationResult`, then rerun `pnpm --filter @workspace/api-spec run codegen`.

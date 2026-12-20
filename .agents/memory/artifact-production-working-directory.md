---
name: Artifact production working directory
description: Production command paths differ from managed development command paths.
---

Use workspace-root-relative paths for production artifact entrypoints.

**Why:** The production artifact launcher starts commands from the workspace root, unlike managed development commands. An entrypoint relative to the artifact directory passed local checks but crashed during publishing.

**How to apply:** Test the exact production command from the workspace root on a temporary port. Do not start duplicate live bot consumers during this check.

Resolve packaged images and fonts relative to their module or an explicit artifact root, never `process.cwd()`.

**Why:** The bot's development and production launch directories differ; working-directory-relative assets can pass local card-rendering tests but fail on published preview endpoints.

**How to apply:** Account for source and bundled module locations, and smoke-test a bundled card renderer from the workspace root.

---
name: Artifact production working directory
description: Production command paths differ from managed development command paths.
---

Use workspace-root-relative paths for production artifact entrypoints.

**Why:** The production artifact launcher starts commands from the workspace root, unlike managed development commands. An entrypoint relative to the artifact directory passed local checks but crashed during publishing.

**How to apply:** Test the exact production command from the workspace root on a temporary port. Do not start duplicate live bot consumers during this check.

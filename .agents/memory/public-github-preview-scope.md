---
name: Public GitHub preview scope
description: Limits for the project's public code previews.
---

Keep public GitHub previews limited to specifically selected, public-facing UI components. Do not include bot or server logic, admin or payment workflows, credentials, user records, wallet data, or internal operational details unless the user explicitly changes the scope. Be clear that public code can be copied.

**Why:** The user wants a trust-building preview without exposing sensitive information or code that would let others copy the bot.

**How to apply:** Review every file before publishing and include only the narrow, user-approved source subset.

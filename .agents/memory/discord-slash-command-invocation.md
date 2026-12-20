---
name: Discord slash-command invocation
description: Limits on bots invoking commands registered by other Discord applications.
---

Discord bots cannot invoke another application's slash command by sending `/command args` as ordinary message text. Application commands arrive as Discord interactions triggered by a user through the Discord client.

**Why:** Command-looking text is not an interaction and can mislead users or the receiving bot.

**How to apply:** For cross-bot automation, use an official API/webhook or a message-based trigger that the receiving bot explicitly supports. Otherwise, keep a human in the loop; do not fabricate interactions or automate a user account to impersonate a human.

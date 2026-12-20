---
name: Telegram bot relay requirements
description: Platform requirements for receiving another bot's messages and addressing private group chats.
---

Telegram does not deliver bot-to-bot messages by default. Bot-to-Bot Communication Mode can be enabled in BotFather or through the Bot API's `setMySettings` method with `can_communicate_with_bots: true`. Each participating bot must opt in. A bot must also be added to a group before the Bot API can send to or receive updates from that group; private invite links are not chat IDs.

**Why:** A relay can appear correctly configured in code but never receive the source bot's reply if Telegram settings or group membership are missing. BotFather's visible settings menu may not expose the bot-to-bot toggle.

**How to apply:** Before building a Telegram bot relay, enable the sender's setting via the Bot API when appropriate, confirm the receiving bot has also opted in, and ensure the receiving bot is a member of the target group. Obtain the numeric group chat ID from an update or a safe helper command; do not treat an invite URL as a `chat_id`.

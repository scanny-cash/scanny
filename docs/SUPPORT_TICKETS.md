# Support tickets

Members press **Open a ticket** on a support panel, or type `/ticket`, and get a private channel that only they and the support team can see. Code: `artifacts/api-server/src/services/supportTickets.ts`.

No database tables and no required environment variables. Ticket state is kept in the channel topic, so it survives restarts and deploys.

## Server setup

1. Create a **private** category with "ticket" in its name (for example `PRIVATE TICKETS`). It must be hidden from `@everyone`.
2. Give the support roles **View Channel** on that category. Whoever can see the category can see every ticket. Non-bot roles with View Channel there are pinged when a ticket opens.
3. Give the Scanny bot these permissions on that category: **View Channel**, **Send Messages**, **Manage Channels**, **Manage Permissions**. It does not need them server-wide.
4. Optional: create a channel named `ticket-log`. The bot posts one line there when a ticket is opened or closed. Ticket contents are never copied to it.
5. Run `/ticketpanel` in the channel where the button should live (needs Manage Server). A panel that already has a button with the custom id `ticket:create` keeps working and does not need to be reposted.

## Where it appears

- **The button** exists only where someone posts a panel. Adding the bot to a server does not put a button anywhere.
- **`/ticket`** is registered per server, only in servers that have a ticket category. The bot registers it when it starts and when `/ticketpanel` is run, so a server that sets tickets up later gets it as soon as its panel is posted.
- **`/ticketpanel`** is a global command, so it is listed in every server the bot is in, but only for members with Manage Server.

Optional overrides when the names do not match: `SUPPORT_TICKET_CATEGORY_ID`, `SUPPORT_TICKET_LOG_CHANNEL_ID`.

## Behaviour

- **Open:** the button and `/ticket` do the same thing. Either creates `ticket-<username>` inside the ticket category with the category's permissions, then adds the requester. One open ticket per person per server.
- **Privacy checks:** the bot refuses to open a ticket if the category is visible to `@everyone`, and deletes a new ticket channel instead of adding the requester if that channel did not come out private.
- **Close:** the requester or anyone on the support team can press **Close ticket**. The channel is renamed `closed-<username>`, the requester keeps read access but can no longer write, and they can open a new ticket. Closed channels are kept; delete them by hand when they are no longer needed (Discord allows 50 channels per category).
- **No call tracking in tickets:** a wallet or token address pasted in a ticket channel is not scanned and does not count as a call.

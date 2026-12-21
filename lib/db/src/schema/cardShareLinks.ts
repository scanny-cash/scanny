import { pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

// Persist redirect metadata, not card image bytes. Links survive process restarts.
export const cardShareLinksTable = pgTable("card_share_links", {
  token: text("token").primaryKey(),
  kind: text("kind").notNull(),
  targetUrl: text("target_url").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export const insertCardShareLinkSchema = createInsertSchema(cardShareLinksTable).omit({ createdAt: true });
export type InsertCardShareLink = z.infer<typeof insertCardShareLinkSchema>;
export type CardShareLink = typeof cardShareLinksTable.$inferSelect;

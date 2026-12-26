import { sql } from "drizzle-orm";
import { check, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const scanDisplayPreferencesTable = pgTable(
  "scan_display_preferences",
  {
    scope: text("scope").primaryKey(),
    fields: jsonb("fields").$type<string[]>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("scan_display_fields_array", sql`jsonb_typeof(${table.fields}) = 'array'`),
  ],
);

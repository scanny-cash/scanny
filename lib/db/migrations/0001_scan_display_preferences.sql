-- Additive alternative to the workspace Drizzle push for this feature only.
CREATE TABLE IF NOT EXISTS "scan_display_preferences" (
  "scope" text PRIMARY KEY,
  "fields" jsonb NOT NULL,
  "updated_at" timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "scan_display_fields_array" CHECK (jsonb_typeof("fields") = 'array')
);

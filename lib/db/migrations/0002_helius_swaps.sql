BEGIN;
CREATE TABLE IF NOT EXISTS helius_swap_windows (
  id serial PRIMARY KEY,
  mint text NOT NULL,
  start_sec integer NOT NULL,
  end_sec integer NOT NULL,
  pagination_token text,
  pages integer NOT NULL DEFAULT 0,
  transactions integer NOT NULL DEFAULT 0,
  complete boolean NOT NULL DEFAULT false,
  retry_at timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS helius_window_key ON helius_swap_windows (mint,start_sec);
CREATE TABLE IF NOT EXISTS helius_swaps (
  id serial PRIMARY KEY,
  mint text NOT NULL,
  block_time integer NOT NULL,
  slot bigint NOT NULL,
  tx_index integer NOT NULL,
  log_index integer NOT NULL,
  venue text NOT NULL,
  buy boolean NOT NULL,
  price_sol double precision NOT NULL,
  quote_lamports text NOT NULL,
  base_atoms text NOT NULL,
  decimals integer NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS helius_swap_key ON helius_swaps (mint,slot,tx_index,log_index);
CREATE INDEX IF NOT EXISTS helius_swap_time ON helius_swaps (mint,block_time);
COMMIT;

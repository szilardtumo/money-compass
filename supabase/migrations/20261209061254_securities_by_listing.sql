DROP INDEX "securities_isin_index";--> statement-breakpoint
DROP INDEX "securities_symbol_exchange_index";--> statement-breakpoint
CREATE UNIQUE INDEX "securities_symbol_exchange_index" ON "securities" USING btree ("symbol","exchange");
CREATE TABLE "historical_exchange_rates" (
	"date" date NOT NULL,
	"currency" text NOT NULL,
	"rate_to_usd" numeric(65, 30) NOT NULL,
	CONSTRAINT "historical_exchange_rates_date_currency_pk" PRIMARY KEY("date","currency")
);
--> statement-breakpoint
ALTER TABLE "historical_exchange_rates" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "historical_exchange_rates" ADD CONSTRAINT "historical_exchange_rates_currency_currencies_id_fk" FOREIGN KEY ("currency") REFERENCES "public"."currencies"("id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "historical_exchange_rates_currency_date_index" ON "historical_exchange_rates" USING btree ("currency","date" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "transactions_user_id_started_date_sequence_index" ON "transactions" USING btree ("user_id","started_date" DESC NULLS LAST,"sequence" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "transactions_user_id_unassigned_merchant_key_index" ON "transactions" USING btree ("user_id","merchant_key") WHERE "transactions"."merchant_id" is null and "transactions"."merchant_key" is not null;--> statement-breakpoint
CREATE INDEX "transactions_user_id_trip_id_index" ON "transactions" USING btree ("user_id","trip_id") WHERE "transactions"."trip_id" is not null;--> statement-breakpoint
CREATE INDEX "merchants_user_id_auto_checked_at_index" ON "merchants" USING btree ("user_id","auto_checked_at");--> statement-breakpoint
CREATE INDEX "portfolio_valuations_user_id_subaccount_id_date_index" ON "portfolio_valuations" USING btree ("user_id","subaccount_id","date" DESC NULLS LAST);--> statement-breakpoint
CREATE POLICY "historical_exchange_rates_allow_select_for_all_policy" ON "historical_exchange_rates" AS PERMISSIVE FOR SELECT TO "authenticated" USING (true);
-- Dividends, coupons and their withholding tax are investment returns, so they stay out of income
CREATE OR REPLACE FUNCTION "private"."seed_default_categories"(_user_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.categories (user_id, name, kind, icon, color) VALUES
    (_user_id, 'Groceries', 'expense', 'shopping-basket', '#22c55e'),
    (_user_id, 'Eating out', 'expense', 'utensils', '#f97316'),
    (_user_id, 'Transport', 'expense', 'car', '#3b82f6'),
    (_user_id, 'Shopping', 'expense', 'shopping-bag', '#ec4899'),
    (_user_id, 'Bills', 'expense', 'receipt', '#eab308'),
    (_user_id, 'Housing', 'expense', 'house', '#a855f7'),
    (_user_id, 'Health', 'expense', 'heart-pulse', '#ef4444'),
    (_user_id, 'Sport', 'expense', 'dumbbell', '#14b8a6'),
    (_user_id, 'Entertainment', 'expense', 'ticket', '#8b5cf6'),
    (_user_id, 'Travel', 'expense', 'plane', '#0ea5e9'),
    (_user_id, 'Subscriptions', 'expense', 'repeat', '#6366f1'),
    (_user_id, 'Taxes', 'expense', 'landmark', '#78716c'),
    (_user_id, 'Cash', 'expense', 'banknote', '#84cc16'),
    (_user_id, 'Fees', 'expense', 'percent', '#f43f5e'),
    (_user_id, 'Gifts', 'expense', 'gift', '#d946ef'),
    (_user_id, 'General', 'expense', 'tag', '#64748b'),
    (_user_id, 'Salary', 'income', 'briefcase', '#16a34a'),
    (_user_id, 'Rewards', 'income', 'sparkles', '#f59e0b'),
    (_user_id, 'Other income', 'income', 'arrow-down-left', '#0d9488'),
    (_user_id, 'Investments', 'excluded', 'trending-up', '#0891b2'),
    (_user_id, 'Own transfers', 'excluded', 'arrow-left-right', '#94a3b8'),
    (_user_id, 'Excluded', 'excluded', 'eye-off', '#9ca3af')
  ON CONFLICT DO NOTHING;
$$;--> statement-breakpoint
SELECT "private"."seed_default_categories"("id") FROM "auth"."users";--> statement-breakpoint
-- Moves the synced rows that still have the category the sync gave them, like getCategoryName does
UPDATE "transactions" SET "category_id" = "investments"."id"
FROM "categories" AS "investments", "categories" AS "old"
WHERE "transactions"."data_source" = 'integration'
  AND "old"."id" = "transactions"."category_id"
  AND "investments"."user_id" = "transactions"."user_id"
  AND "investments"."name" = 'Investments'
  AND (
    ("transactions"."type" = 'dividend' AND "old"."name" = 'Other income')
    OR ("transactions"."type" = 'interest' AND "transactions"."bank_data"->>'securityId' IS NOT NULL AND "old"."name" = 'Other income')
    OR ("transactions"."type" = 'withholding_tax' AND "old"."name" = 'Taxes')
  );

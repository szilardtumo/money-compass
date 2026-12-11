-- Categorizes the IBKR rows synced before the sync set their category, like getCategoryName does
UPDATE "transactions" SET "category_id" = "categories"."id"
FROM "categories"
WHERE "transactions"."category_id" IS NULL
  AND "transactions"."external_ref" LIKE 'ibkr\_%'
  AND "categories"."user_id" = "transactions"."user_id"
  AND "categories"."name" = CASE "transactions"."type"
    WHEN 'dividend' THEN 'Other income'
    WHEN 'interest' THEN CASE WHEN "transactions"."amount" > 0 THEN 'Other income' ELSE 'Fees' END
    WHEN 'broker_fee' THEN 'Fees'
    WHEN 'withholding_tax' THEN 'Taxes'
    WHEN 'transfer' THEN 'Own transfers'
  END;

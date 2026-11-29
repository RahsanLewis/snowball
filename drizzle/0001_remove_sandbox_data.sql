-- One-time cleanup for the switch to Plaid Production: everything saved so far came from
-- Plaid Sandbox, so those connections and the payoff plans built from them are removed.
DELETE FROM "plaid_items";--> statement-breakpoint
DELETE FROM "payoff_plans";

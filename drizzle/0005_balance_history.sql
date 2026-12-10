CREATE TABLE "balance_history" (
	"user_id" uuid NOT NULL,
	"plaid_item_id" text NOT NULL,
	"card_id" text NOT NULL,
	"day" date NOT NULL,
	"balance_cents" bigint NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "balance_history_plaid_item_id_card_id_day_pk" PRIMARY KEY("plaid_item_id","card_id","day")
);
--> statement-breakpoint
ALTER TABLE "balance_history" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "balance_history" ADD CONSTRAINT "balance_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balance_history" ADD CONSTRAINT "balance_history_plaid_item_id_plaid_items_plaid_item_id_fk" FOREIGN KEY ("plaid_item_id") REFERENCES "public"."plaid_items"("plaid_item_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "balance_history_user_id_idx" ON "balance_history" USING btree ("user_id");
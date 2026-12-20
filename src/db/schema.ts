import { sql } from "drizzle-orm";
import { bigint, boolean, date, index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { authUsers } from "drizzle-orm/supabase";
import type { Card, PayoffPlan } from "../lib/types";

// Every table has row-level security enabled with no policies: the browser's public Supabase
// key can reach the Data API, but these tables are only read and written by server routes,
// which connect directly and scope every query to the signed-in user.

export const plaidItems = pgTable("plaid_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  // RESTRICT: deleting a user must first remove their Items at Plaid, or billing continues.
  userId: uuid("user_id").notNull().references(() => authUsers.id, { onDelete: "restrict" }),
  plaidItemId: text("plaid_item_id").notNull().unique(),
  institution: text("institution").notNull(),
  accessTokenCiphertext: text("access_token_ciphertext").notNull(),
  cards: jsonb("cards").$type<Card[]>().notNull().default(sql`'[]'::jsonb`),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }),
  // When Snowball last tried to refresh this connection (or linked it), whether or not it worked.
  refreshAttemptedAt: timestamp("refresh_attempted_at", { withTimezone: true }),
  error: text("error"),
  // Plaid products this person has allowed for the connection (card details, transactions, statements).
  access: text("access").array().notNull().default(sql`'{}'::text[]`),
  // Plaid products this connection's institution offers, allowed or not.
  offered: text("offered").array().notNull().default(sql`'{}'::text[]`),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index("plaid_items_user_id_idx").on(table.userId)]).enableRLS();

// Each card's balance at the end of a day, in cents. "recorded" days were fetched from Plaid on that
// day; "rebuilt" days were worked out from the card's transactions. Removed with its connection.
export const balanceHistory = pgTable("balance_history", {
  userId: uuid("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
  plaidItemId: text("plaid_item_id").notNull().references(() => plaidItems.plaidItemId, { onDelete: "cascade" }),
  cardId: text("card_id").notNull(),
  day: date("day", { mode: "string" }).notNull(),
  balanceCents: bigint("balance_cents", { mode: "number" }).notNull(),
  source: text("source", { enum: ["recorded", "rebuilt"] }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.plaidItemId, table.cardId, table.day] }),
  index("balance_history_user_id_idx").on(table.userId),
]).enableRLS();

export const payoffPlans = pgTable("payoff_plans", {
  userId: uuid("user_id").primaryKey().references(() => authUsers.id, { onDelete: "cascade" }),
  plan: jsonb("plan").$type<PayoffPlan>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}).enableRLS();

// The pace emails already sent to a person, so each goes out once. A "behind" row's key is the month
// its slip began; a "milestone" row's key names the milestone. Saving a plan clears the behind rows,
// and a new journey clears them all.
export const paceEmails = pgTable("pace_emails", {
  userId: uuid("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["behind", "milestone"] }).notNull(),
  key: text("key").notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.userId, table.kind, table.key] })]).enableRLS();

// Per-person settings. Without a row, pace emails are on. The unsubscribe token is the secret in
// each email's unsubscribe link, created when the first email is sent.
export const accountSettings = pgTable("account_settings", {
  userId: uuid("user_id").primaryKey().references(() => authUsers.id, { onDelete: "cascade" }),
  paceEmails: boolean("pace_emails").notNull().default(true),
  unsubscribeToken: text("unsubscribe_token").unique(),
}).enableRLS();

// Short per-user lease so concurrent account actions (refresh, connect, disconnect, save plan)
// don't overlap, even across multiple server instances.
export const accountLocks = pgTable("account_locks", {
  userId: uuid("user_id").primaryKey().references(() => authUsers.id, { onDelete: "cascade" }),
  lockedUntil: timestamp("locked_until", { withTimezone: true }).notNull(),
}).enableRLS();

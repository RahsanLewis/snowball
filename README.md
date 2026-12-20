# Snowball

Snowball is a local web app prototype for people who want a clearer picture of their credit-card debt. It connects real credit-card accounts through Plaid Production and brings balances, APRs, minimum payments, and due dates into one dashboard. The current prototype supports US credit cards.

## Features

- Sign up or sign in with email and password (with email confirmation and password reset) or Google, through Supabase Auth. Cards and plans belong to the signed-in account.
- Connect credit cards through Plaid Link and the Liabilities API, including banks that sign you in on their own website (OAuth).
- See what matters at a glance on the **Cards** home page: total USD owed, the next payment due, your payoff plan's monthly payment, and every card grouped by institution.
- Sort the cards by balance, APR, or payment due date in one list across banks, and reverse the order with the arrow. The APR is the one the payoff plan uses, and the APR or due date appears on each row. Cards without a value to sort by (such as a past due date or nothing owed, when sorting by due date) stay at the bottom. The choice is remembered in this browser; choose **Bank** to group them again.
- See a **balance change** like "▼ 12.3% from last month" next to the total owed, each card in the list, and each card page. Going down is green, going up is red. It compares today's balance with the same day a month ago. Select any of them to switch them all between a percentage and an amount; the choice is remembered in this browser. On phones, card rows leave out "from last month".
- See your own data drawn and summarised: a **balance history** line under the total owed and on each card page (up to the last 365 days; the total adds the USD cards that have history, from the first day they all have one, and says when that isn't every card), each card's share of the total owed on its row in the card list (such as "42% of debt", with two or more cards that owe money), a **credit use** bar on every card with a reported limit (red from 90% of the limit), and a **payoff projection** on the Plan page: the total owed at the end of each month at the chosen payment, against the lowest payment's, redrawn as the slider moves. When the lowest payment runs much longer, the chart stops at 2.5 times the chosen plan's length (at least 30 months) and says so.
- Open a card for its balance, credit limit, APRs (or a derived APR, marked with a * that explains how it was worked out), minimum payment, due date, latest statement, payments since it, grace-period status, and last-fetched time.
- Connecting a bank asks once for card details, transactions, and (where the bank offers them) statements. Snowball never asks a connected bank for more access, and no page shows what each bank shares; refresh still saves it, and it decides whether transactions are read and statements listed. Statements a bank shares are listed on the card page and open as PDFs streamed from Plaid, never stored; card pages never ask for statements, and Snowball never asks anyone to upload one.
- Refresh available details and disconnect institutions (with confirmation) with all their linked cards.
- Card details refresh on their own: when you open Snowball or return to its tab and any bank is **due for refresh** (its last refresh attempt, successful or not, was more than 12 hours ago), every bank is refreshed in the background while the saved details stay on screen with an "Updating card details…" status. A failed attempt also waits 12 hours; **Refresh** still works anytime.
- Calculate an Avalanche payoff plan on the **Plan** page by sliding to, or typing, what you can pay each month. The debt-free month and estimated interest change as you drag.
- Or pick the month you want to be debt-free, and the slider moves to the payment it takes. See a good value payment marked on the slider, the savings compared with the lowest payment, the total paid, and the first month's split, then save the plan that fits.
- See your **pace** against the saved plan: at each month's end Snowball compares the total owed with what the plan had for that month when it was saved, and says whether you're behind, on pace (within 5% of one monthly payment), or ahead, on the Cards home page and in detail on the Plan page. Behind shows the later month you're heading for and a **catch-up payment** to review and save; ahead shows the earlier month and roughly how much less interest; and **milestones** (a card paid off, the debt down by a quarter, half, and three quarters, debt-free) are listed as they're reached. A chart sets the plan as saved against what was really owed.
- Optionally get **pace emails**: one when you fall behind (once per slip) and one for each milestone, with no amounts, card names, or bank names in them. A scheduled daily check sends them; they're on by default once set up, with a switch on the **Account** page and an unsubscribe link in every email.
- Find calculation assumptions, data notes, and session limitations on the **About** page and in small (i) and * info pop-ups instead of on the main screens.
- Signed-out visitors get a landing page: what Snowball does, a preview of the home page drawn with sample numbers (labelled as an example), how it works in three steps, and how it handles bank data. On wide screens the sign-in, sign-up, and password pages show the form beside a brand panel.
- Use a black-and-white interface with blue as the accent (buttons, links, selection, charts, and the logo): a sidebar on wide screens and a bottom tab bar on phones, figures and lists set straight on the page and divided by hairlines rather than boxed (only controls, notices, and pop-ups keep an edge), the Plus Jakarta Sans typeface, and automatic light and dark mode. It respects the system's reduced-motion setting.

## Tech Stack

**Frontend**

- React
- TypeScript
- Plain CSS
- Recharts for the balance history and payoff projection charts
- React Plaid Link

**Backend**

- Node.js
- Next.js App Router and API route handlers
- Plaid SDK using Production
- Supabase Auth through `@supabase/ssr` (server-side only), with `src/proxy.ts` refreshing sessions and guarding private pages
- Supabase Postgres (Drizzle) for each user's account data: connections, cards, balance history, and the payoff plan. The server closes database connections after 20 seconds unused (and gives up connecting after 10), so a connection the pooler dropped, for example while the computer slept, isn't reused.
- AES-256-GCM encryption for stored Plaid access tokens
- Nodemailer for pace emails over SMTP
- PGlite (in-memory Postgres) for SQL-backed tests

Access tokens are stored encrypted in Postgres, decrypted only for Plaid calls, and excluded from browser responses. Every API route requires a signed-in user (401 otherwise), except the scheduled pace check (which answers only to `CRON_SECRET`) and the unsubscribe link (whose token can only turn pace emails off), and the server verifies the Supabase token's signature rather than trusting the cookie. Sign-in errors never reveal whether an account exists, and post-sign-in redirects only go to paths inside the app. Errors exclude raw Plaid and Supabase responses and credentials. Mutations require the configured origin, and overlapping mutations for the same user are rejected through a per-user database lock that expires after 90 seconds. Local servers bind to loopback, and the development server uses HTTPS.

## Getting Started

### Prerequisites

- Node.js 24 and npm
- A Plaid account approved for Production with the Liabilities product, and its client ID and Production secret
- A Supabase project for sign-in (see [Supabase setup](#supabase-setup))

### Installation

**1. Obtain the project**

If you already have this folder, open it in your terminal. Otherwise, replace `<repository-url>` below with the actual repository URL; no remote URL is configured in this project folder.

```bash
git clone <repository-url> snowball
cd snowball
```

**2. Install dependencies**

Install the versions recorded in `package-lock.json`:

```bash
npm ci
```

**3. Configure environment variables**

Copy the example configuration:

```bash
cp .env.example .env.local
```

Privately fill in your Plaid credentials in `.env.local`:

```env
PLAID_CLIENT_ID=your_plaid_client_id
PLAID_SECRET=your_plaid_production_secret
APP_ORIGIN=https://127.0.0.1:3000
```

The local environment file is covered by `.gitignore`. Never expose credentials through `NEXT_PUBLIC_` variables (the Supabase URL and publishable key are the only public values) or commit secrets. The server always uses Plaid Production and accepts only Production public tokens. Production calls reach your real banks and may be billed to your Plaid account.

In the Plaid Dashboard, under **Developers → API → Allowed redirect URIs**, add `https://127.0.0.1:3000/oauth` (your `APP_ORIGIN` followed by `/oauth`). Banks that use OAuth, such as Chase, Capital One, and Citi, return there to finish connecting. The same page finishes the access steps below.

Linking a bank asks for everything once: `products: ["liabilities"]`, `optional_products: ["statements"]` with the last 3 months (Plaid fetches them where it can, and the connection still succeeds where it can't: a required-if-supported product failed whole connections for Chase, since Plaid supports Statements only for depository accounts), `transactions: { days_requested: 730 }`, and `additional_consented_products: ["transactions"]` (Plaid bills Transactions only when Snowball first uses it). Plaid prices Statements by the number of statements in the range, billed when the connection is created. Snowball doesn't use Link's update mode: a bank linked before transactions or statements were asked for, or whose statements couldn't be fetched at link, gets them only by being disconnected and connected again. Plaid's docs list Statements for bank (depository) accounts only; whether an institution returns credit-card statements has to be checked per bank.

**4. Start the development server**

```bash
npm run dev
```

Open **https://127.0.0.1:3000**. `npm run dev` uses `next dev --experimental-https`: the first run creates a local certificate in `certificates/` (ignored by Git) with mkcert and asks for your computer password to trust it. `APP_ORIGIN` must match the browser origin exactly, including `https`, the hostname, and the port. If you use a different port, update the setting and the Plaid redirect URI to match. `npm start` serves plain HTTP, so OAuth banks can't finish connecting there.

### Pace emails and the scheduled check (optional)

Pace works in the app without any of this. To also send pace emails:

1. Set `CRON_SECRET` in `.env.local` to at least 32 random characters. Without it, `POST /api/cron/pace` answers 404 to everyone.

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

2. Set `SMTP_HOST`, `SMTP_PORT` (587 by default, with STARTTLS required; 465 uses TLS from the start), `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM` for an SMTP provider you control. Each person's email address and the email text go to that provider. Without these, the check still runs and each email counts as failed and is retried later.
3. Call the route once a day while the server is running, from anything that can make a request (cron or launchd on your computer now; a host's scheduler later):

   ```bash
   curl -fsS -X POST -H "Authorization: Bearer $CRON_SECRET" https://127.0.0.1:3000/api/cron/pace
   ```

   It answers with counts only: `{ "accounts", "refreshed", "emails", "skipped", "failed" }`.

For everyone with a saved plan, the check refreshes their banks through Plaid Production when one is due for refresh (with nobody signed in), works out their pace, and sends what's due. A behind email goes out only when the month that just ended is behind and that slip hasn't been emailed; saving a plan again lets a later slip email. A milestone email covers the milestones reached in the month that just ended. Nothing is sent for a month that couldn't be checked, while pace is paused, to an account without an email address, or after the person turned pace emails off. Each email is recorded before it's sent and released if sending fails, so a missed day or a failed send is caught up at the next run, and nothing goes out twice. An account in the middle of another action is skipped until the next run.

Links in the emails use `APP_ORIGIN`, so with the local address they only open on this computer. The unsubscribe link works signed out; a mail scanner that follows links can trigger it, and the Account page turns the emails back on.

### Supabase setup

Snowball requires a Supabase project for sign-in and for storing each user's connections and payoff plan in Postgres.

1. Create a Supabase project (a separate one for development is recommended).
2. In `.env.local`, set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (Project Settings → API), `DATABASE_URL` (transaction pooler, port 6543), and `MIGRATION_DATABASE_URL` (session pooler or direct connection, port 5432). The publishable key is designed to be public; every other value is a secret.
3. Generate `TOKEN_ENCRYPTION_KEY` and add it to `.env.local`. Keep it out of Supabase; losing it makes stored Plaid tokens unusable.

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   ```

4. Apply the migrations in `drizzle/`: `npx drizzle-kit migrate`. This changes the database. `0002_connection_access` and `0003_connection_offered` add the saved access columns and change no data; select **Refresh** afterwards so each bank's access is recorded. `0005_balance_history` adds the balance history table and changes no existing data; history fills in at the next refresh. `0006_pace` adds the tables for pace emails already sent and per-person settings, and changes no existing data. `0004_connection_refresh_attempt` adds when each connection was last refreshed or tried and changes no data; until a connection's first attempt is recorded, its last-fetched time decides when it's due for refresh. `0001_remove_sandbox_data` permanently deletes every saved connection and payoff plan, because everything saved before the switch to Production came from Plaid Sandbox; those Sandbox Items are not revoked at Plaid.
5. In the Supabase dashboard, under **Authentication → URL Configuration**, set the Site URL to `https://127.0.0.1:3000` (your `APP_ORIGIN`) and add `https://127.0.0.1:3000/**` as a redirect URL. (Sign-in links include a return path, so an exact callback URL is not enough.)
6. Optional, and only possible after setting up custom SMTP: under **Authentication → Email Templates**, change the link in **Confirm signup** to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` and in **Reset password** to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery&next=/reset-password`. These links work in any browser. With the default templates, confirmation and reset links go through `/auth/callback` and must be opened in the same browser where you signed up or requested the reset; otherwise sign-in shows that the link has expired.
7. For Google sign-in, create an OAuth client in Google Cloud with the authorized redirect URI `https://<project-ref>.supabase.co/auth/v1/callback`, then enter its client ID and secret under **Authentication → Providers → Google**.

Supabase's built-in email service only delivers to your project's team members and sends very few messages per hour. That's enough to test with your own address; configure custom SMTP before letting anyone else sign up.

The tables (`plaid_items`, `balance_history`, `payoff_plans`, `pace_emails`, `account_settings`, `account_locks`) have row-level security enabled with no policies, so the browser's public key can't read them; only server code connecting with `DATABASE_URL` can. Access tokens are stored encrypted, bound to their user and Item. `plaid_items` blocks deleting a Supabase user who still has Items, so connected banks are removed at Plaid first.

## Usage

1. Open the app and select **Create account** (email and password, then confirm through the emailed link) or **Continue with Google**. Signed-out visitors to private pages are sent to **Sign in** and returned afterwards. Use the sidebar (the tab bar at the bottom on phones) to switch between **Cards** (the home page), **Plan**, and **Account**, where you can change your password, open **About**, or sign out. **About** is also linked at the bottom of every page.
2. Select **Connect credit card** (or **Connect card**, once you have one), choose your bank, and sign in through Plaid. For OAuth banks, Plaid sends you to the bank's website and back to `/oauth`, where Link reopens to finish; the link token is kept in this tab's session storage only for that round trip. Snowball never sees your bank password.
3. The Cards page shows the total owed, the next payment due, your payoff plan, and your cards. Select a card to review its balance, APR categories, minimum payment, and due date.
4. Select **Refresh** on the Cards page to fetch the data currently available from Plaid.
5. To remove an institution's Plaid Item and all its cards from your account, open one of its cards and select **Disconnect**, then confirm. An institution that returned no cards shows **Disconnect** on the Cards page instead. Connections stay saved across server restarts until you disconnect them.

### Payoff plan calculator

Connect your cards and open **Plan**. The slider starts at your saved plan's payment, or at the lowest payment without one. Drag it, or use the arrow keys (Page Up and Page Down move ten stops, Home and End go to the ends), and the debt-free month and estimated interest change immediately. The info icon by the interest shows the savings compared with the lowest payment and the total paid, and **First month by card** opens the first month's split. Select the amount to type one; it rounds up to the next dollar, and an amount outside the slider's range moves to the nearest end with a note. Select **Debt-free by** to pick a month from a grid instead: the payment becomes the lowest whole-dollar amount that finishes in that month. Months that no payment can finish in are disabled. Once something differs from the saved plan, **Save plan** keeps it and **Cancel** returns to the saved one. Nothing is saved until then. There is no method selector: plans always use **Avalanche**.

The slider runs from the least whole-dollar payment that covers every minimum and clears the debt within 100 years, to the point where paying more saves neither time nor interest. That's close to the full balance, less any part that isn't costing interest; the info icon beside the highest payment explains why for the person's own cards. Positions follow 1 ÷ payment, so each extra dollar takes less of the track as it matters less: twice the lowest payment sits about halfway along, and the largest payments share the far right, where the arrow keys or typing are more precise than dragging. It stops every $5 up to $1,000, every $10 up to $5,000, then every $50.

A dot on the slider marks the **good value** payment, and selecting its label moves the slider there. It's twice a month's interest on today's balances (each balance × its APR ÷ 12, cards in a grace period included), rounded up to a slider stop, so at least half of each payment goes to the debt from the start. There's no mark when the lowest payment already does that, as with low or 0% APRs, or when it wouldn't fall below the highest payment. It's a rule of thumb, not advice.

The calculator splits each card's balance into rate balances and simulates the plan day by day in cents, as card issuers charge interest. Each rate balance accrues APR ÷ 365 daily, compounding, from the day after the calculation. Each month, each card is paid on its due day: its minimum goes to its lowest-APR rate balance first, and the rest of the budget goes to the highest-APR rate balance across all cards, paid on that card's due day. Money freed by paying off a balance goes to the next one. The monthly payment stays constant and must cover the minimums; the final payment may be smaller. For a picked month, the calculator searches for the lowest payment that finishes by then. Equal APRs preserve institution/card order.

**Calculation assumptions:**

- Plaid's per-APR amounts split a card's balance when they add up to its current balance (within a cent). Otherwise the whole balance is charged the purchase APR, or the card's only APR; a card with several APRs and no purchase APR holds the estimate. APRs remain unchanged.
- A reported APR, including a 0% purchase or special (promo) APR, is planned like any other and kept until the bank reports a different one, even when a derived APR disagrees. Plaid doesn't report when a promo ends, so a plan made during a promo changes once the bank reports the new rate.
- Accrued interest posts, rounded to the cent, at each card's statement close: the day of the month from Plaid's latest statement date, or the month's end when unknown. Payments can't cover interest that hasn't posted, so paying off a carried balance leaves **trailing interest** for the next statement, and a plan can need a month or two more than its last large payment. A payoff month too soon for that is rejected with an explanation.
- **Grace periods** apply only to cards with a statement date. A card starts in grace only when its latest statement charged no interest and is paid in full by its due date (payments and credits since the close count; when the due date is ahead, the plan's payments by then count). While in grace, a cycle's interest is waived at its close. A statement not paid in full by its due date ends grace; two statements in a row paid in full restore it. Without transaction access, grace is unknown and never assumed. Issuers' grace rules vary; this is the common rule.
- For banks with transaction access, each Refresh (and linking) reads up to 730 days of transactions. It saves the latest statement's payments and credits since it closed and whether it charged interest, and works out a **derived APR** (interest charges are Plaid's `BANK_FEES_INTEREST_CHARGE` category, or a name containing "interest charge"). The newest cycle closes on Plaid's statement date; its interest is the charge posted up to 5 days later, and that gap places earlier closes from earlier interest charges. Each day up to the close is rebuilt backward from the statement's own balance (less its interest when that posts after the close) through the transactions posted up to the close, so the current balance and anything after the close, such as purchases the bank hasn't sent yet, don't matter. Each cycle's daily-compounded APR is worked out twice: with purchases accruing interest from their own date, and from the next day (as Capital One's do); payments and credits count on their own date. An APR is confirmed only when two back-to-back cycles (each 25-35 days, so no cycle without interest lies between) agree within 0.03 points, and the newest agreeing pair wins, since rates change. If the two timings confirm different APRs from the same cycles, the one matching the reported APR wins; otherwise nothing new is confirmed. A transaction missing inside the cycles moves each cycle's APR differently, so the pair rule also guards against incomplete transactions. When nothing new is confirmed (including when the latest statement's date or balance is missing), the earlier derived APR is kept, and its * pop-up on the card page notes when the newest cycle suggests a different rate. Only the results are saved, never the transactions. A card with no reported APR uses its derived APR; otherwise the derived APR is a cross-check, and a mismatch over 0.03 points puts a * on the reported APR, whose pop-up explains it, while plans keep the reported APR. With neither, the estimate is held. If the newest statement charged no interest, or reading transactions fails, the earlier derived APR is kept. A derived APR can't separate purchase and cash rates on the same card.
- Link asks Plaid for 730 days of transaction history, its maximum. Plaid sets that only when a bank's transactions are first read, so banks read before this keep about 90 days; disconnecting and connecting again starts a fresh history.
- Reported minimums remain constant until capped by the remaining balance plus interest. The app does not yet model issuer minimum-payment formulas.
- The first payment is in the month after the calculation month, on each card's due day from Plaid (the 1st when unknown; the month's last day when the month is shorter). Interest also accrues for the rest of the calculation month. Payments the person makes this month aren't modelled. There are no new purchases, fees, or missed payments.
- **Balance history**: each refresh (and linking) saves every card's balance for that day ("recorded"). For banks with transaction access, it also rebuilds each earlier day from the transactions it already reads: a day's balance is the current balance minus every posted transaction after it, starting the day before the earliest posted transaction (up to 730 days). Days up to the latest statement's close are worked out the same way from the statement's own balance instead, so purchases the bank counts in the current balance but hasn't sent yet only affect the days after the close. Pending transactions are skipped. Rebuilt days aren't checked against statements, so a bank with missing transactions can show a wrong change. A recorded day is never replaced by a rebuilt one. Disconnecting deletes the bank's history.
- **Balance changes** compare the current balance with the balance at the end of the same day one month ago, in UTC (months clamp to their last day, so a month before March 31 is February 28). A recorded-only day can stand in for a day up to 3 days later. Cards without a balance for that day show "Not enough history"; the total compares only USD cards that have one, against those same cards' current balances, and says how many it covers. When the earlier balance was $0 or less, the change is shown as an amount.
- Positive debts must have USD balances, usable APRs, and reported minimum payments. Missing or invalid inputs prevent a complete estimate instead of silently omitting debts. Known zero or credit balances require no payment. Failed refreshes can leave cached data; the Plan page identifies this limitation.
- Payoff months run from the soonest possible to the one at the lowest payment, at most 100 years ahead, counted from the current UTC month. Monetary calculations are bounded to $10 billion and APRs to 0–1,000%; unsupported values produce an error.

Results are estimates, not guaranteed payoff outcomes. The app does not schedule or make payments. A lower monthly payment takes longer and generally costs more interest.

The browser calculates while you explore, so dragging makes no requests. Saving sends the payment and the figures shown; the server calculates the plan again from its own saved cards, refuses to save if any figure differs (for example, because cards changed in another tab or the date rolled over), and stores its own result. A plan keeps its monthly payment and the payoff projection it had when saved. It's flagged "Needs update" only when the set of cards changes (a card connected or a bank disconnected), and the Plan page then shows the debt-free month at the same payment for you to review and save. Balance, rate, and month changes don't flag it: the Plan page always shows where today's balances lead at the saved payment, and pace sets that against the plan as saved. If that payment no longer covers the minimums, the slider moves to the lowest one that does. Plans saved before pace existed are flagged once, so saving them again starts their pace. Old manually entered plans require recalculation and are not represented as forecasts.

Each user has one saved payoff plan, stored in Postgres; it remains available across reloads, sign-ins, and server restarts. No plan data is written to browser local storage. Calculating or saving a plan does not call Plaid.

### Pace

Saving a plan freezes its payoff projection: the total owed at the end of each month, down to zero in the **planned payoff month**. From the plan's first payment month on, each month that has ended gets a **pace check**: every USD card's balance on the month's last day (from balance history, in UTC; a credit balance counts as $0) is added up and compared with the projection for that month, or with $0 after the planned payoff month. Within 5% of one monthly payment either way is on pace, with no minimum band; above that is behind, below it ahead. See `docs/adr/0001-pace-against-a-projection-frozen-at-save.md` for why.

- A month has no pace when any USD card has no balance for its last day. Rebuilt days must be the exact day; a recorded day up to 3 days earlier counts. It's checked later if history fills in.
- The **expected payoff month** is the saved payment with today's balances. When behind and heading for a later month, the **catch-up payment** is the lowest whole-dollar payment that still finishes in the planned month (or the nearest earlier month a whole-dollar payment lands in). When even the highest payment finishes later, the Plan page says so. Selecting it only moves the slider; saving is a separate step, and the saved plan's projection becomes the new line.
- When ahead, the interest saved is the interest the saved plan still had ahead of it today (spread evenly within the month) minus the interest of the expected plan. It's an estimate.
- **Milestones** are measured from the **starting total**: what was owed when a plan was first saved for the current set of cards. A card that owed money then reaching $0, the total at or below 75%, 50%, and 25% of the starting total, and $0 overall are each reached once, at the first month end they're true. Saving again for the same cards keeps the starting total; a different set of cards, or saving after everything was paid off, starts over.
- Pace is paused while the plan is out of date. Plans saved before pace existed have no projection and no pace until saved again.
- Nothing is stored for pace itself: checks and milestones are worked out from the saved plan and balance history each time.

### Prototype limitations

This is a local prototype that uses real bank data through Plaid Production. Connections and payoff plans are stored in Postgres and survive restarts. Account actions (connect, refresh, disconnect, save plan) for one user run one at a time; the lock expires after 90 seconds, so an action that runs longer could overlap another.

Loading your connections, saved plan, or a card's statements gives up after 30 seconds and shows that section's error; balance changes are hidden instead. Actions that call Plaid (connect, refresh, disconnect) and saving a plan have no time limit, since a real refresh can take a while.

If `TOKEN_ENCRYPTION_KEY` changes or is lost, stored tokens can't be decrypted. Refresh then marks those connections with an error, and **Disconnect** removes them from Snowball with a warning that they couldn't be revoked at Plaid; remove leftover Items through the Plaid Dashboard or API. If saving a newly linked connection fails, Snowball revokes it at Plaid and asks you to try again.

Debt fields depend on the institution. Missing values display as “Not provided”; zero is preserved. The total owed sums only returned USD balances and shows how many cards are included. After a refresh error, it can include previously fetched data. Refreshing does not guarantee live institution data; the timestamp records when this app fetched details.

Reconnecting the same institution can create duplicate Items/cards and double-count balances. Disconnect the earlier connection first. Returning from an OAuth bank in a different tab or browser can't resume Link; connect again from the Cards page. A bank connected before Snowball asked for transactions and statements must be disconnected and connected again to share them, which also removes its balance history. Snowball lists and opens statements but doesn't read them yet, and plans a 0% promo rate as lasting until the bank reports a new rate. Automatic refresh happens only while Snowball is open, since it runs locally, and the scheduled pace check runs only when something calls its route while the server is up; Plaid webhooks, account deletion, issuer-specific minimum-payment formulas, and payment scheduling are future work.

See the [Plaid Quickstart](https://plaid.com/docs/quickstart/), [Liabilities documentation](https://plaid.com/docs/liabilities/), and [OAuth guide](https://plaid.com/docs/link/oauth/) for integration details.

## Project Structure

```text
snowball/
├── src/
│   ├── app/
│   │   ├── api/
│   │   │   ├── payoff-plan/route.ts     # Save and read the payoff plan, with its frozen payoff projection
│   │   │   ├── pace/route.ts            # Pace checks, the next check, and milestones reached
│   │   │   ├── cron/pace/route.ts       # Scheduled pace check; answers only to CRON_SECRET
│   │   │   ├── email-preferences/route.ts # Unsubscribe link for pace emails
│   │   │   ├── balance-history/route.ts  # Balance changes and chart series for every card and the total
│   │   │   ├── connections/route.ts      # Read, refresh, and disconnect
│   │   │   ├── statements/route.ts       # List one card's statements
│   │   │   ├── statements/[connectionId]/[statementId]/route.ts # Stream one statement PDF
│   │   │   └── plaid/
│   │   │       ├── exchange/route.ts     # Exchange tokens and fetch details
│   │   │       └── link-token/route.ts   # Link tokens for new banks, asking for everything at once
│   │   ├── (auth)/
│   │   │   ├── actions.ts               # Server Actions: sign in/up, Google, reset, sign out
│   │   │   ├── sign-in/page.tsx
│   │   │   ├── sign-up/page.tsx
│   │   │   ├── forgot-password/page.tsx
│   │   │   └── reset-password/page.tsx  # Choose a new password (needs a session)
│   │   ├── auth/
│   │   │   ├── callback/route.ts        # Finishes Google sign-in
│   │   │   └── confirm/route.ts         # Email confirmation and reset links
│   │   ├── about/page.tsx               # Assumptions, pace, data, bank connections, and account notes
│   │   ├── account/page.tsx             # Email, sign-in method, pace emails switch, change password, About, sign out
│   │   ├── cards/
│   │   │   ├── page.tsx                 # Redirects older /cards links home
│   │   │   └── [id]/page.tsx            # One card's details and disconnect
│   │   ├── oauth/page.tsx               # Return page for OAuth banks; Link resumes here
│   │   ├── plan/page.tsx                # Payoff plan calculator
│   │   ├── globals.css                  # Design tokens, light/dark themes, components
│   │   ├── layout.tsx                   # Fonts, navigation, status line, footer, shared connection state
│   │   └── page.tsx                     # Cards home page, or landing when signed out
│   ├── db/
│   │   ├── client.ts                    # Server-only Postgres connection (Drizzle)
│   │   └── schema.ts                    # Tables, row-level security, foreign keys
│   ├── components/
│   │   ├── app-header.tsx               # Logo and navigation: sidebar, or top bar and bottom tab bar
│   │   ├── auth-form.tsx                # Shared sign-in page frame, form, and Google button
│   │   ├── balance-change.tsx           # Balance change label that switches between % and $
│   │   ├── cards.tsx                    # Card list with each card's share of the debt, sorting, card detail, statements
│   │   ├── charts.tsx                   # Balance history, payoff projection, and pace charts, credit use bar
│   │   ├── connections-provider.tsx     # Shared connections, Plaid Link (and OAuth resume), status messages
│   │   ├── dashboard.tsx                # Cards home page: total and its history, next payment, plan summary, cards
│   │   ├── info-tip.tsx                 # (i) and * info pop-ups
│   │   ├── landing.tsx                  # Signed-out home: pitch, sample preview, how it works, data handling
│   │   ├── oauth-return.tsx             # OAuth return status, or an expired-connection message
│   │   └── payoff-plan.tsx              # Payment slider, month picker, live estimate, payoff projection, pace and milestones, plan summary
│   ├── proxy.ts                         # Session refresh and private-page redirects
│   └── lib/
│       ├── auth.ts                      # Current user, redirect safety, auth error messages
│       ├── auth.test.cjs                # Auth helper tests
│       ├── balance-history.ts           # Rebuilt balances, balance changes, and chart series
│       ├── balance-history.test.cjs     # Worked rebuild, month-back, change, and series tests
│       ├── balance-history-api.test.cjs # Recording, rebuilding, history API, and disconnect tests
│       ├── derived-apr.ts               # Derived APRs from recent interest charges
│       ├── derived-apr.test.cjs         # Worked derivation and cross-check tests
│       ├── fetch-json.ts                # Browser API requests; page-load reads time out after 30 seconds
│       ├── fetch-json.test.cjs          # Error message, timeout, and network-failure tests
│       ├── crypto.ts                    # Access-token encryption (AES-256-GCM)
│       ├── crypto.test.cjs              # Encryption tests
│       ├── format.ts                    # Money and date display formatting
│       ├── format.test.cjs              # Formatting tests
│       ├── http.ts                      # Origin checks and safe responses
│       ├── http.test.cjs                # Origin validation tests
│       ├── plaid.ts                     # Production client, field mapping, access, statements, transactions
│       ├── refresh.ts                   # When a connection is due for refresh (12 hours since its last attempt)
│       ├── refresh.test.cjs             # Due-for-refresh rule tests
│       ├── refresh-connections.ts       # Refreshes a person's connections from Plaid, for the Refresh route and the scheduled check
│       ├── sort-cards.ts                # Card sorting rules and the remembered choice's format
│       ├── sort-cards.test.cjs          # Sort order, missing values, and remembered choice tests
│       ├── statement-access.ts          # Ownership and access check for statement routes
│       ├── statements-api.test.cjs      # Statement list and PDF route tests
│       ├── pace.ts                      # Pace rules: month-end checks, slips, milestones, planned interest left
│       ├── pace.test.cjs                # Tolerance, missing balances, slip, milestone, and catch-up payment tests
│       ├── pace-check.ts                # Server side of pace: the card-set fingerprint, one person's pace, and the scheduled check
│       ├── pace-check.test.cjs          # Scheduled check, email wording, unsubscribe, cron secret, and SMTP tests
│       ├── email.ts                     # Pace email wording and SMTP sending
│       ├── pace-api.test.cjs            # Pace API, pausing, journey, and sent-email record tests
│       ├── payoff-plan.ts               # Rate balances, holds, daily payoff simulation, payoff projection, payment range, slider stops, and catch-up payment
│       ├── payoff-plan.test.cjs         # Calculator, ranking, and projection tests
│       ├── payoff-plan-api.test.cjs     # API, sign-in requirement, and user isolation tests
│       ├── connections-api.test.cjs     # Connect, refresh, automatic refresh, disconnect, and failure-handling tests
│       ├── store.ts                     # Account data in Postgres: connections, balance history, payoff plan, pace emails sent, settings, account lock
│       ├── store.test.cjs               # Account lock, encryption-at-rest, saved access, and migration tests
│       ├── test-db.cjs                  # Test helper: PGlite with the real migrations
│       ├── supabase/server.ts           # Server-only Supabase client
│       ├── summary.ts                   # Total owed, next payment due, credit use, and debt split
│       ├── summary.test.cjs             # Total owed, next payment, credit use, and debt split tests
│       └── types.ts
├── docs/agents/                     # Agent skill settings: issue tracker, triage labels, domain docs
├── docs/adr/                        # Architecture decision records (0001: pace against a projection frozen at save)
├── drizzle/                         # SQL migrations (0001 removes Sandbox data) and snapshots
├── .env.example
├── .gitignore
├── AGENTS.md
├── GLOSSARY.md                      # Domain terms (account data, connection, payoff plan, …)
├── drizzle.config.ts                # Migration settings (reads .env.local)
├── next-env.d.ts
├── next.config.ts
├── package.json
├── package-lock.json
├── tsconfig.json
└── README.md
```

## Contributing

Read the shared instructions in `AGENTS.md` in the parent folder (`../AGENTS.md`) and the Snowball-specific [AGENTS.md](AGENTS.md) in this project root before making changes. The shared file contains the universal approval, testing, security, and Git restrictions and how agent skills fit them; the project file contains Snowball README-maintenance requirements and agent skill settings. Claude Code loads the shared file from the parent folder; Codex reaches it through a one-line pointer in `~/.codex/AGENTS.md`. The shared file is local to your machine and is not included in this repository; other computers and cloud environments need their own copy. Start a new agent session after changing instruction files to load the new arrangement. Propose the intended changes, affected files, related tests, risks, and verification commands for approval. Keep edits within the approved scope and present the result for developer review.

Agent skills read their per-repo settings from `docs/agents/`: issues are tracked in GitHub Issues, triage uses the default label names, and domain docs (`GLOSSARY.md`, `docs/adr/`) are created only when needed. The `## Agent skills` section of `AGENTS.md` summarizes them.

Before each commit, review this README and update it when changes affect features, setup, dependencies, configuration, usage, project structure, or limitations. If no documentation change is needed, note that in the change summary. Human contributors should use Conventional Commits. Agents may commit, push feature branches, and open pull requests under the shared rules (never `main`, never force-push); the developer reviews and merges pull requests and handles publication and deployment.

### Review and verification

Automated tests cover origin validation, payoff calculations (hand-worked daily-interest examples, due-day timing, rate balances, the issuer payment rule, 0% APRs planned like any other, and missing-APR holds), interest rounding, minimums, Avalanche allocations, grace periods and trailing interest, derived APRs (worked cycles rebuilt from the statement balance, ignoring activity after the close, back-to-back cycle confirmation within 0.03 points, same-day and next-day purchase timing, keeping the last confirmed APR after a rate change or when statement facts are missing, the timing conflict rule, cycles without a real start, the history window, keep-on-no-interest, and the cross-check), statement activity, 730-day transaction history requests, saving derived APRs only with transaction access, input validation and ordering, signed-in-only, user-isolated plan and connection API behavior, connect/refresh/disconnect failure handling, balance history (worked rebuilds from transactions and from the latest statement's balance, pending and short-history handling, the one-month comparison with month clamping, the recorded-day tolerance, totals over cards with history, $0 baselines, recorded days winning over rebuilt ones, owner-only reads, row-level security, and deletion on disconnect), automatic refresh (the 12-hour due-for-refresh rule, no Plaid calls when nothing is due, refreshing every bank once one is due, failed attempts waiting 12 hours, and the Refresh button ignoring it), the per-user account lock, Production-only public tokens, the OAuth redirect URI, link tokens that always ask for everything at once (never update mode), saved access, statement listing and PDF streaming (owner only, never cached), the Sandbox cleanup migration, sign-in redirect safety and error messages, the total owed and next-payment selection, display formatting, the payment slider (the payment range, payment to month and back, months nothing finishes in, minimums that never clear the debt, slider stops, the good value payment, and typed amounts), pace (the 5% band with no minimum, month-end checks from the first payment month, months without a balance for every card, the recorded-day tolerance, slips, milestones reached once, the journey kept across saves and restarted when cards change or the debt is cleared, pausing when the card set changes, the catch-up payment, and each email recorded once), the scheduled pace check (refreshing only what's due, one behind email per slip, milestone emails only for the month that just ended, nothing for unchecked months or paused plans, retrying failed sends, the email switch and unsubscribe link, busy accounts skipped, the cron secret, email wording without amounts or names, and SMTP settings), access-token encryption (tampering, wrong keys, and tokens moved between users are rejected; tokens are encrypted at rest), and browser API requests (server error messages, the 30-second page-load timeout, network failures, and no timeout on writes). There are no automated React component tests; check UI behavior, HTTPS, and the OAuth return in a browser walkthrough. API tests fake Plaid, Supabase sign-in, and SMTP, and run Snowball's real migration and queries against PGlite (in-memory Postgres); they don't contact Plaid, Supabase, or your database. Developer review remains required.

Available checks, subject to the approval workflow:

- `node --conditions=react-server --experimental-transform-types --test src/lib/*.test.cjs` — local unit and API tests; transforms TypeScript in memory.
- `npm run typecheck` — TypeScript validation without incremental cache output.
- `npm run build` — production compilation; writes `.next/`, may update generated Next.js typings, and downloads the Plus Jakarta Sans font files from Google Fonts.
- `npm run dev` — local browser walkthrough over HTTPS; writes development output to `.next/` and certificates to `certificates/` (first run asks to trust a local certificate authority), and calls Supabase when signing in and Plaid Production (your real banks) when connecting, refreshing (including automatic refreshes when the app is opened and a bank is due), or disconnecting.
- `npx drizzle-kit generate` — writes a new migration to `drizzle/` after schema changes; needs no database.
- `npx drizzle-kit migrate` — applies migrations to the database in `MIGRATION_DATABASE_URL` (or `DATABASE_URL`).

## License

No license is currently specified, and no `LICENSE` file is included.

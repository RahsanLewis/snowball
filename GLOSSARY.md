# Snowball

Snowball helps a signed-in person see their credit card debt and plan how to pay it off.

## Language

**Account data**:
Everything Snowball saves for one signed-in person: their connections and their payoff plan.
_Avoid_: Session, workspace, store

**Connection**:
One bank a person has linked to Snowball, together with the cards it returns. On Plaid's side it is a Plaid Item.
_Avoid_: Item (except when discussing Plaid), linked bank

**Institution**:
The bank or card issuer behind a connection.
_Avoid_: Using it for the connection itself

**Estimate**:
A calculated monthly payment and payoff outcome shown for review, not yet saved.
_Avoid_: Preview plan, quote

**Payoff plan**:
The estimate a person chose to save. It holds on to its monthly payment and to the payoff projection it had when saved, which pace is measured against. It is out of date when its set of cards no longer matches the current one.
_Avoid_: Saved estimate, stale plan, budget

**Monthly payment**:
The fixed amount a person puts toward all their cards together each month. A person chooses it directly, or picks a payoff month and gets the lowest payment that meets it.
_Avoid_: Budget, contribution

**Payoff month**:
The month in which every card is paid off, including any trailing interest. It always follows from the monthly payment.
_Avoid_: Target month, deadline

**Planned payoff month**:
The payoff month a payoff plan had when it was saved. It stays fixed until a plan is saved again.
_Avoid_: Goal month, target month, original payoff month

**Expected payoff month**:
The payoff month a person is heading for at their plan's monthly payment and today's balances. It moves as balances and rates change.
_Avoid_: Current payoff month, projected payoff month

**Pace**:
Whether a person is behind, on pace, or ahead of their payoff plan: the total owed at a month's end compared with the plan's payoff projection for that month. On pace means within 5% of one monthly payment of it. Pace is paused while the plan is out of date.
_Avoid_: Progress, status, performance, on track

**Pace check**:
Working out pace for a month that has ended. A month has no pace when any of the plan's cards has no balance for its last day.
_Avoid_: Verdict, review, checkpoint

**Catch-up payment**:
The lowest monthly payment that, from today's balances, still reaches the planned payoff month. Offered to a person who is behind.
_Avoid_: Recovery payment, corrected payment

**Starting total**:
The total owed when a person first saved a payoff plan for their current set of cards. Milestones are measured from it; saving a plan again keeps it.
_Avoid_: Original debt, baseline

**Milestone**:
A point a person has really reached on the way to being debt-free: a card that owed money at the starting total paid off, the total owed down to three quarters, half, or a quarter of the starting total, or everything paid off. Each is reached once.
_Avoid_: Achievement, badge, streak, reward

**Minimum-payment plan**:
The estimate at the lowest monthly payment that covers every card's minimum and still clears the debt. Other estimates are compared with it.
_Avoid_: Baseline, do-nothing plan

**Good value payment**:
The monthly payment from which at least half goes to the debt rather than to interest, counted on today's balances. A rule of thumb, not a recommendation.
_Avoid_: Optimal payment, sweet spot, recommended payment

**Access**:
What a person has allowed Snowball to read from a connection's institution through Plaid: card details, transactions, or statements. Each kind is allowed separately.
_Avoid_: Permission, scope, product (except when discussing Plaid)

**Statement**:
The monthly document an institution issues for a card. It shows the card's interest table: each balance, the APR charged on it, and when any promo rate ends.
_Avoid_: Bill, invoice

**Promo rate**:
A temporary APR, often 0%, that applies until an end month and then changes to another APR.
_Avoid_: Intro APR, special APR (except when discussing Plaid)

**Reported APR**:
An APR the institution sends through Plaid, including a promo rate. It is taken as the card's rate until the institution reports a different one, even when a derived APR disagrees; a derived APR stands in only when the institution reports no APR.
_Avoid_: Issuer APR, stated APR, official APR

**Rate balance**:
The part of a card's balance charged one particular APR, such as purchases or cash advances.
_Avoid_: Bucket, segment, balance subject to APR (except when discussing Plaid)

**Billing cycle**:
The period between two statements of a card. Interest for the cycle is charged at its end.
_Avoid_: Statement period, month (when the dates differ)

**Grace period**:
The time in which a card charges no interest on purchases, because its earlier statements were paid in full by their due dates. Once a balance is carried, it returns only after two statements in a row are paid in full.
_Avoid_: Interest-free period, 0% period (that is a promo rate)

**Trailing interest**:
Interest charged on a statement after a carried balance is paid in full, covering the days from the statement date until the payment arrived.
_Avoid_: Residual interest, leftover interest

**Derived APR**:
An APR Snowball worked out from the interest a card was actually charged over recent billing cycles, rather than one the institution reported. It counts only when two back-to-back billing cycles give the same rate; when a newer cycle gives a different rate, the last confirmed one stays until the new rate is confirmed the same way, since a card's APR can change over time.
_Avoid_: Estimated APR, calculated APR, effective rate

**Refresh**:
Reading a person's connections again from their institutions through Plaid, updating every connection's cards and access at once. A refresh can partly fail: a connection that couldn't be read keeps its earlier cards.
_Avoid_: Sync, reload, update

**Automatic refresh**:
A refresh Snowball starts on its own when the person opens the app or returns to it and a connection is due for refresh, instead of waiting for them to ask.
_Avoid_: Background sync, auto-update, polling

**Due for refresh**:
A connection whose last refresh attempt, successful or not, was more than 12 hours ago.
_Avoid_: Stale, out of date (that is a payoff plan)

**Balance history**:
A card's balance on each past day. Earlier days are rebuilt from the card's transactions; days on which Snowball refreshed the card are recorded as they were fetched, and a recorded day wins over a rebuilt one.
_Avoid_: Snapshots (except a single recorded day), balance log

**Balance change**:
How much a card's balance, or the total owed, has gone up or down since the same day one month ago, shown as a percentage or an amount. Going down is good.
_Avoid_: Performance, gain, return

**Credit use**:
A card's balance as a share of its credit limit. A card with no reported limit has none; a balance above the limit is over 100%.
_Avoid_: Utilization, usage, credit ratio

**Payoff projection**:
The total owed at the end of each month of an estimate or payoff plan, falling to zero in the payoff month.
_Avoid_: Forecast, schedule, amortization

**Session**:
A person's signed-in state with Snowball, from sign-in until sign-out or expiry.
_Avoid_: Using it for saved account data

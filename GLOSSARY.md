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
The estimate a person chose to save. It is out of date when its cards or start month no longer match the current ones.
_Avoid_: Saved estimate, stale plan, budget

**Access**:
What a person has allowed Snowball to read from a connection's institution through Plaid: card details, transactions, or statements. Each kind is allowed separately.
_Avoid_: Permission, scope, product (except when discussing Plaid)

**Statement**:
The monthly document an institution issues for a card. It shows the card's interest table: each balance, the APR charged on it, and when any promo rate ends.
_Avoid_: Bill, invoice

**Promo rate**:
A temporary APR, often 0%, that applies until an end month and then changes to another APR.
_Avoid_: Intro APR, special APR (except when discussing Plaid)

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
An APR Snowball worked out from the interest a card was actually charged over recent billing cycles, rather than one the institution reported.
_Avoid_: Estimated APR, calculated APR, effective rate

**Session**:
A person's signed-in state with Snowball, from sign-in until sign-out or expiry.
_Avoid_: Using it for saved account data

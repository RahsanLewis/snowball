# Pace is judged at month end against a projection frozen at save

A payoff plan used to float: it kept its monthly payment, and its payoff month moved whenever balances changed, so there was nothing fixed to be behind or ahead of. We decided that saving a plan freezes its payoff projection, and that pace is the total owed on a month's last day compared with that projection, within 5% of one monthly payment.

We compare balances rather than payments made, because new purchases put someone behind even when they pay the full monthly payment, and because balance history exists for every card while payment totals need transaction access. We judge once a month rather than daily, because people pay before or after the due day the plan assumes, and a daily comparison would call them behind for weeks and send emails that flip back and forth. A softer in-app hint covers the days in between and never sends email.

Re-freezing the projection every month was rejected: each month would show only that month's slip, so someone could drift later for a year while never looking more than slightly behind.

## Consequences

- A plan is out of date only when its set of cards changes, not on every balance change or new month. That also pauses pace until the plan is saved again.
- A month whose last-day balance is missing for any planned card has no pace, rather than a guessed one.
- Plans saved before this decision have no frozen projection and no pace until they are saved again.

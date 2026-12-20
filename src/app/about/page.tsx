import Link from "next/link";

export default function AboutPage() {
  return <article className="prose narrow">
    <h1 className="page-title">About Snowball</h1>
    <p className="muted subtitle">How the numbers are worked out, and what this prototype keeps.</p>

    <h2 id="estimates">How estimates work</h2>
    <p>Payoff plans use the <strong>Avalanche</strong> method. Each month, every card receives its reported minimum payment on its due day, and the remaining money goes to the balance with the highest APR. When a balance is paid off, its money moves to the next one.</p>
    <p>You choose one monthly payment for all your cards, and Snowball works out the month you’d be debt-free and the interest you’d pay. Choose a month instead, and it finds the lowest whole-dollar payment that finishes then. Payments range from the least that covers your minimums and clears the debt to the point where paying more saves neither time nor interest. The final payment may be smaller.</p>
    <p>The slider marks a <strong>good value</strong> payment: twice a month’s interest on today’s balances, so at least half of it goes to your debt from the start. Below it, small cuts can add years. Above it, paying more still saves interest, but each extra dollar saves less time. It’s a rule of thumb, not advice, and there’s no mark when your lowest payment already does that.</p>
    <ul>
      <li>Interest is charged daily, as card issuers do: APR ÷ 365 each day, compounding. It’s added to the balance when each card’s statement closes, so interest from before your last payment shows up on the next statement (trailing interest). Rates don’t change.</li>
      <li>A card in its grace period is charged no interest while each statement is paid in full by its due date. Snowball counts a card as in grace only when its latest statement charged no interest and is paid in full. Missing one full payment ends grace; it returns after two statements in a row are paid in full.</li>
      <li>When the bank reports how much of a card’s balance each APR applies to, each part is charged its own rate. Otherwise the whole balance is charged the purchase APR.</li>
      <li>Like card issuers, a card’s minimum pays its lowest-rate balance first, and anything extra pays the highest-rate balance.</li>
      <li>When a bank doesn’t report a card’s APR, Snowball works it out from the interest it charged, using transactions. Balances are worked out backward from the bank’s latest statement balance, and two back-to-back billing cycles must give the same rate (within 0.03 points). Because rates change, when a newer cycle disagrees Snowball keeps the last confirmed rate, notes it on the card, and switches once two cycles confirm the new one. It also uses this to check reported APRs, and the card page says when they don’t match.</li>
      <li>A reported APR, including a 0% promo rate, is kept until the bank reports a different one. Banks don’t report when a promo ends, so a plan made during a promo changes once the bank reports the new rate.</li>
      <li>Reported minimum payments stay constant until a balance is nearly paid off.</li>
      <li>Payments start next month, on each card’s due day. Interest also builds up until then. The plan assumes no new purchases, fees, or missed payments.</li>
      <li>Every card with a balance needs a USD balance, an APR, and a minimum payment, or Snowball can’t give a complete estimate.</li>
    </ul>
    <p>Results are estimates, not guarantees. Snowball doesn’t schedule or make payments. A lower monthly payment takes longer and usually costs more interest.</p>

    <h2 id="pace">Pace</h2>
    <p>Once you save a plan, Snowball checks your <strong>pace</strong> at the end of each month, starting with the plan’s first payment month. It compares the total you owed on the month’s last day with what the plan had for that month when you saved it. Within 5% of one monthly payment is on pace; more than that above is behind, and more than that below is ahead. New purchases count, so you can pay your full monthly payment and still fall behind.</p>
    <ul>
      <li>If any card has no balance for the month’s last day, that month isn’t checked rather than guessed. Banks that share transactions can fill it in at a later refresh; other banks need a refresh within 3 days before the month’s end.</li>
      <li>When you’re behind, Snowball shows the month you’re now heading for at the same payment, and a <strong>catch-up payment</strong>: the lowest whole-dollar payment that still finishes in the month you planned. Nothing changes until you review and save it.</li>
      <li>When you’re ahead, it shows the earlier month you’re heading for and roughly how much less interest that is than planned. The interest figure is an estimate.</li>
      <li>Between checks, the Plan page shows what the plan has you owing by the end of this month next to what you owe today.</li>
      <li><strong>Milestones</strong> are counted from the total you owed when you first saved a plan for your current cards: a card that owed money then reaching $0, the total falling by a quarter, half, and three quarters, and everything paid off. Each is reached once, at a month’s end. Saving a different payment keeps them; they start over when your set of cards changes or after everything was paid off.</li>
      <li>Pace is paused while a plan needs an update, and a plan saved before pace existed has none until it’s saved again.</li>
      <li>Where pace emails are set up, Snowball emails you once when you fall behind (not again until you’re back on pace or save a plan again) and when you reach a milestone. The emails never include amounts, card names, or bank names. Turn them off from <Link href="/account">Account</Link> or the link in any of them.</li>
    </ul>

    <h2 id="data">Your card data</h2>
    <p>Balances, APRs, minimum payments, and due dates come from Plaid. Details an institution doesn’t provide are shown as “Not provided.” The total owed includes only USD balances.</p>
    <p>Refreshing fetches the details Plaid currently has, which may not be a live bank update. When you open Snowball or come back to it and a bank hasn’t been refreshed for more than 12 hours, Snowball refreshes all your banks on its own while showing the saved details. A failed attempt counts too, so it waits another 12 hours before trying again; select Refresh on the Cards page to try sooner. If a refresh fails, Snowball keeps showing the previously fetched details and says so. Each card page shows when its details were last fetched.</p>
    <p>Next to the total owed and each card, a balance change such as “▼ 12.3% from last month” compares today’s balance with the same day a month ago (a month before the 31st is the month’s last day). Going down is green and going up is red. Select it to switch between a percentage and an amount; the choice applies everywhere and is remembered in this browser. For banks that share transactions, earlier balances are worked out backward through each posted transaction, from the latest statement’s balance for days up to its close and from today’s balance after it, for as far back as the bank shares them (up to about 2 years); they aren’t checked against statements, so a bank with missing transactions can show a wrong change. Snowball also saves every card’s balance on each day it refreshes, and those days are used as fetched. A card without a balance for that day shows “Not enough history,” and the total then covers only the cards that have one. When the earlier balance was $0, the change is shown as an amount. Disconnecting a bank deletes its balance history.</p>
    <p>A saved plan keeps its monthly payment and the payoff projection it had when you saved it. It’s flagged “Needs update” only when your set of cards changes (a card connected, or a bank disconnected); balance, rate, and month changes show up as your pace instead.</p>

    <h2 id="connections">Bank connections</h2>
    <p>Snowball connects to your bank through Plaid. You sign in on Plaid’s screen or your bank’s own website, so Snowball never sees your bank password. It reads card balances, APRs, minimum payments, and due dates, and can’t move money.</p>
    <p>When you connect a bank, Snowball asks once for everything it uses: card details, transactions (to check the interest a bank actually charges), and, where the bank offers them, the last 3 months of statements. Statements open as PDFs straight from your bank through Plaid and aren’t stored.</p>
    <p>Reconnecting the same institution can create duplicate cards, so disconnect the earlier connection first.</p>

    <h2 id="session">Sessions and storage</h2>
    <p>You sign in with email and password or Google, and your connections and saved plan belong to your account; nobody else signed in can see them. They’re stored with your account and kept across server restarts.</p>
    <p>Disconnecting removes an institution’s connection at Plaid and from Snowball. Disconnect from a card’s page, or from the Cards page for an institution without cards.</p>

    <p><Link href="/">Back to Snowball</Link></p>
  </article>;
}

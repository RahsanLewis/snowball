import Link from "next/link";
import type { CSSProperties } from "react";

// Made-up cards for the preview: name, balance, share of its limit used, and artwork shade.
const sampleCards = [
  { name: "Everyday Rewards", balance: "$6,240.18", use: 0.62, shade: "26%" },
  { name: "Travel Card", balance: "$4,105.50", use: 0.41, shade: "44%" },
  { name: "Store Card", balance: "$2,134.32", use: 0.85, shade: "58%" },
];

const steps = [
  { title: "Create your account", text: "Sign up with your email and a password, or with Google." },
  { title: "Connect your cards", text: "Choose your bank and sign in through Plaid. Snowball reads each card’s balance, APR, minimum payment, and due date." },
  { title: "Pick your payment", text: "Slide to what you can pay each month, or pick the month you want to be done. You see your debt-free month and the interest it costs." },
];

const promises = [
  { title: "Your bank password stays with your bank", text: "You sign in on Plaid’s screen or your bank’s own website. Snowball never sees your password." },
  { title: "Read-only", text: "Snowball reads card details. It can’t move money, and it doesn’t make or schedule payments." },
  { title: "Yours to remove", text: "Disconnecting a bank removes its connection at Plaid and from Snowball, along with its balance history." },
];

// A picture of the home page with sample numbers, drawn without any real data.
function Preview() {
  return <figure className="preview">
    <div className="preview-frame" aria-hidden="true">
      <div className="preview-total">
        <p className="label">Total owed</p>
        <p className="hero-amount">$12,480.00</p>
        <p className="change-value change-down">▼ 4.2% from last month</p>
        <svg viewBox="0 0 300 60" preserveAspectRatio="none">
          <path d="M0 12 L30 10 L60 16 L90 14 L120 22 L150 20 L180 30 L210 28 L240 38 L270 36 L300 46 L300 60 L0 60 Z" fill="var(--accent)" fillOpacity="0.12" />
          <path d="M0 12 L30 10 L60 16 L90 14 L120 22 L150 20 L180 30 L210 28 L240 38 L270 36 L300 46" fill="none" stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <div className="preview-tiles">
        <div className="tile"><span className="tile-label">Payoff plan</span><span className="tile-value">$450<span className="per"> / month</span></span></div>
        <div className="tile"><span className="tile-label">Debt-free in</span><span className="tile-value">3 yr 3 mo</span></div>
      </div>
      <ul className="rows">{sampleCards.map((card) => <li key={card.name}><div className="row">
        <span className="card-art" style={{ "--shade": card.shade } as CSSProperties} />
        <span className="row-main"><span className="row-title">{card.name}</span><span className="use-bar"><span style={{ width: `${card.use * 100}%` }} /></span></span>
        <span className="amount">{card.balance}</span>
      </div></li>)}</ul>
    </div>
    <figcaption className="muted">An example with sample numbers, not real accounts.</figcaption>
  </figure>;
}

// Signed-out home: what Snowball does, how it works, how it handles data, and the two ways in.
export function Landing() {
  return <div className="landing">
    <section className="landing-hero">
      <div>
        <p className="eyebrow">Credit card payoff planner</p>
        <h1>All your card debt in one place.</h1>
        <p className="lede muted">See what you owe across your credit cards and get a plan to pay it off.</p>
        <div className="actions">
          <Link className="primary large" href="/sign-up">Create account</Link>
          <Link className="secondary large" href="/sign-in">Sign in</Link>
        </div>
      </div>
      <Preview />
    </section>
    <section className="landing-section" aria-labelledby="how-title">
      <h2 id="how-title">How it works</h2>
      <ol className="steps">{steps.map((step, index) => <li key={step.title} className="panel">
        <span className="step-number" aria-hidden="true">{index + 1}</span>
        <h3>{step.title}</h3>
        <p className="muted">{step.text}</p>
      </li>)}</ol>
      <p className="muted landing-note">Plans use the Avalanche method: every card gets its minimum, and the rest goes to the highest APR. Results are estimates, not guarantees. <Link className="link-text" href="/about#estimates">How estimates work</Link></p>
    </section>
    <section className="landing-section" aria-labelledby="data-title">
      <h2 id="data-title">Your data</h2>
      <ul className="promises">{promises.map((promise) => <li key={promise.title}>
        <h3>{promise.title}</h3>
        <p className="muted">{promise.text}</p>
      </li>)}</ul>
      <p className="muted landing-note"><Link className="link-text" href="/about#connections">More about bank connections and storage</Link></p>
    </section>
    <section className="landing-cta hero-panel">
      <h2>See your debt-free month.</h2>
      <Link className="secondary large" href="/sign-up">Create account</Link>
    </section>
  </div>;
}

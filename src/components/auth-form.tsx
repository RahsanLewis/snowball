"use client";

import { useActionState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import type { FormState } from "@/app/(auth)/actions";

type Action = (state: FormState, form: FormData) => Promise<FormState>;
type Field = { name: string; label: string; type: "email" | "password"; autoComplete: string; minLength?: number };

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return <button className="primary large wide" disabled={pending}>{pending ? "One moment…" : label}</button>;
}

// The frame around every sign-in page: a brand panel beside the form on wide screens. The panel is
// left out for someone already signed in (changing their password), who has the sidebar instead.
export function AuthPage({ children }: { children: ReactNode }) {
  return <div className="auth-split">
    <aside className="auth-brand hero-panel">
      <p className="auth-brand-title">Your debt, in focus.</p>
      <ul>
        <li>Every card’s balance, APR, and due date in one place</li>
        <li>A payoff plan built around what you can pay each month</li>
        <li>Read-only: Snowball can’t move your money</li>
      </ul>
    </aside>
    <section className="auth">{children}</section>
  </div>;
}

// One layout for every sign-in form. Errors come from the server, already safe to show.
export function AuthForm({ action, fields, submit, hidden = {}, footer }: {
  action: Action; fields: Field[]; submit: string; hidden?: Record<string, string>; footer?: ReactNode;
}) {
  const [state, formAction] = useActionState(action, {});
  if (state.done) return <p className="notice" role="status">{state.done}</p>;
  return <form className="auth-form" action={formAction}>
    {Object.entries(hidden).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
    {fields.map((field) => <label key={field.name} className="field">
      <span>{field.label}</span>
      <input name={field.name} type={field.type} autoComplete={field.autoComplete} minLength={field.minLength} required />
    </label>)}
    {state.error && <p className="notice error" role="alert">{state.error}</p>}
    <Submit label={submit} />
    {footer}
  </form>;
}

export function GoogleButton({ action, next }: { action: (form: FormData) => Promise<void>; next: string }) {
  return <form action={action}>
    <input type="hidden" name="next" value={next} />
    <GoogleSubmit />
  </form>;
}

function GoogleSubmit() {
  const { pending } = useFormStatus();
  return <button className="secondary large wide" disabled={pending}>{pending ? "Opening Google…" : "Continue with Google"}</button>;
}

export type Outcome<I, O> = { input: I; value: O } | { input: I; error: unknown };

// Runs one request at a time and reports only the latest one. A request made while another is
// running waits for it, and replaces any request already waiting. The server rejects overlapping
// plan requests for one account, so aborting the running one and starting over wouldn't work.
export function latestOnly<I, O>(run: (input: I) => Promise<O>, settle: (outcome: Outcome<I, O>) => void) {
  let waiting: { input: I } | null = null;
  let running = false;
  // Bumped by every request and cancel, so an outdated outcome is recognized and dropped.
  let latest = 0;

  async function drain() {
    if (running) return;
    running = true;
    while (waiting) {
      const { input } = waiting;
      const current = latest;
      waiting = null;
      let outcome: Outcome<I, O>;
      try { outcome = { input, value: await run(input) }; }
      catch (error) { outcome = { input, error }; }
      if (current === latest) settle(outcome);
    }
    running = false;
  }

  return {
    request(input: I) { latest++; waiting = { input }; void drain(); },
    // Drops the waiting request and the running one's outcome.
    cancel() { latest++; waiting = null; },
  };
}

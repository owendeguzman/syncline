import { useEffect, useState } from "react";

export interface Message {
  text: string;
  tone: "ok" | "warn" | "error";
}

/**
 * Runs a user action (a button press that calls the API), then refreshes the data.
 *
 * Why one helper for every action: each one needs the same three things: disable the buttons while
 * it runs (`busy`), show a readable error if it fails (`message`), and re-fetch so the screen catches up.
 * Writing that once means no action can forget a step.
 */
export function useActions(refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);

  // Messages clear themselves after 5 seconds.
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(timer);
  }, [message]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (err) {
      setMessage({ text: err instanceof Error ? err.message : "Something went wrong", tone: "error" });
    } finally {
      setBusy(false);
    }
  }

  return { busy, message, setMessage, run };
}

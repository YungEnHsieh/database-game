/**
 * docs/SPEC-server-guard.md §1.5: a one-line message to the ops alert channel (ALERT_WEBHOOK_URL, the Discord webhook
 * deploy/notify-crash.sh and deploy/digest.mjs post to — docs/SPEC-ops-alerts.md). No URL: nothing is sent.
 * Never throws and never rejects (an unhandled rejection ends the process); a failure is one log line without the URL.
 */
export function discordAlert(url: string | undefined, send: typeof fetch = fetch): (text: string) => void {
  const target = url?.trim();
  if (!target) return () => {};
  return (text) => {
    void send(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: text.slice(0, 1900), allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(5000),
    })
      .then((r) => {
        if (!r.ok) console.error(`[alert] webhook answered ${r.status}`);
      })
      .catch((err: unknown) => console.error(`[alert] webhook failed: ${err instanceof Error ? err.name : 'error'}`));
  };
}

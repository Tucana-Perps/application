// Cloudflare Turnstile server-side verification (security doc 5.2, decision 4).

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export type TurnstileOutcome = "ok" | "failed" | "skipped";

export async function verifyTurnstile(opts: {
  secret: string | undefined;
  token: string | null | undefined;
  ip: string | null;
  fetchImpl?: typeof fetch;
}): Promise<TurnstileOutcome> {
  if (!opts.secret) {
    if (process.env.NODE_ENV === "production") return "failed";
    console.warn(
      "\n[faucet] !!! TURNSTILE_SECRET_KEY is unset: SKIPPING the bot check. Development only; " +
        "production refuses every request without it. !!!\n",
    );
    return "skipped";
  }
  if (!opts.token || opts.token.length > 2048) return "failed";
  const body = new URLSearchParams({ secret: opts.secret, response: opts.token });
  if (opts.ip) body.set("remoteip", opts.ip);
  try {
    const res = await (opts.fetchImpl ?? fetch)(SITEVERIFY, { method: "POST", body, signal: AbortSignal.timeout(8000) });
    const json = (await res.json()) as { success?: boolean };
    return json.success === true ? "ok" : "failed";
  } catch {
    return "failed";
  }
}

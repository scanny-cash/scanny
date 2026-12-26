import { createHmac } from "node:crypto";

export type RewardStanding =
  { state: "paper" } | { state: "ledger"; points: number; suspended: boolean };

// Only derive read endpoints from the configured service, never from request data.
export function privateTraderEndpoint(raw: string, path: "/reward-standing" | "/pilot-export") {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" || url.username || url.password ||
    url.pathname !== "/signals" || url.search || url.hash
  ) return null;
  url.pathname = path;
  return url;
}

export async function loadRewardStanding(
  callerId: number,
  env: NodeJS.ProcessEnv = process.env,
  fetcher = fetch,
): Promise<RewardStanding | null> {
  const secret = env["PRIVATE_TRADER_WEBHOOK_SECRET"];
  const raw = env["PRIVATE_TRADER_WEBHOOK_URL"];
  if (
    !raw ||
    !secret ||
    secret.length < 32 ||
    !Number.isSafeInteger(callerId) ||
    callerId < 1
  )
    return null;
  try {
    const url = privateTraderEndpoint(raw, "/reward-standing");
    if (!url) return null;
    const body = JSON.stringify({ callerId });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac("sha256", secret)
      .update(timestamp + ".reward-standing:" + body)
      .digest("hex");
    const response = await fetcher(url, {
      method: "POST",
      body,
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
      headers: {
        "Content-Type": "application/json",
        "X-Scanny-Timestamp": timestamp,
        "X-Scanny-Signature": signature,
      },
    });
    if (!response.ok) return null;
    const data = (await response.json()) as Record<string, unknown> | null;
    if (data?.["callerId"] !== callerId) return null;
    if (data["state"] === "paper") return { state: "paper" };
    const { points, suspended, calculatedMs } = data;
    if (
      data["state"] !== "ledger" ||
      typeof calculatedMs !== "number" ||
      !Number.isSafeInteger(calculatedMs) ||
      typeof points !== "number" ||
      !Number.isFinite(points) ||
      points > 0 ||
      typeof suspended !== "boolean" ||
      (points <= -10 && !suspended) ||
      (points === 0 && suspended)
    )
      return null;
    const age = Date.now() - calculatedMs;
    if (age < 0 || age > 15 * 60_000) return null;
    return { state: "ledger", points, suspended };
  } catch {
    // Preserve the rest of /callstatus even when the private service is offline.
    return null;
  }
}

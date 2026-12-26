// A separate clock per provider and transport keeps the other feed available.
// Invalid or missing retry instructions fall back to the existing one-minute wait.
function retryAt(header: string | null, now: number) {
  const value = header?.trim() ?? "";
  const until = /^\d+(?:\.\d+)?$/.test(value)
    ? now + Math.ceil(Number(value) * 1000)
    : Date.parse(value);
  return Number.isSafeInteger(until) && until > now ? until : now + 60_000;
}

export function quoteCooldown(provider: string) {
  const deadlines = new WeakMap<typeof fetch, number>();
  const remaining = (fetcher: typeof fetch) =>
    Math.max(0, (deadlines.get(fetcher) ?? 0) - Date.now());
  async function request(fetcher: typeof fetch, url: string, options: RequestInit) {
    if (remaining(fetcher)) throw new Error(provider + " cooling down");
    const response = await fetcher(url, options);
    // Record before a partial result or an optional enrichment can swallow the error.
    // A slower concurrent response must never shorten an existing window.
    if (response.status === 429) {
      const until = retryAt(response.headers?.get("Retry-After") ?? null, Date.now());
      deadlines.set(fetcher, Math.max(until, deadlines.get(fetcher) ?? 0));
    }
    return response;
  }
  return { remaining, request };
}

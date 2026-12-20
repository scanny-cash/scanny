export type EarningsSharePlatform = "Discord" | "Telegram";

export function formatEarningsShareText(
  amountUsd: number,
  platform: EarningsSharePlatform,
): string {
  const amount = amountUsd.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `I just earned $${amount} calling coins on ${platform} via @ScannyBot!`;
}

export function createEarningsShareUrl(
  amountUsd: number,
  platform: EarningsSharePlatform,
): string {
  const url = new URL("https://twitter.com/intent/tweet");
  url.searchParams.set("text", formatEarningsShareText(amountUsd, platform));
  return url.toString();
}

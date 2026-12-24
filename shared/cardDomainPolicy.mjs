export const PNL_CARD_ORIGIN = "https://scanny.cash";
const cardHosts = new Set(["scannycards.fun", "www.scannycards.fun"]);

export function isCardDomain(host, forwardedHost) {
  return [host, forwardedHost].some((value) =>
    typeof value === "string" &&
    value.split(",").some((part) =>
      cardHosts.has(part.trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "")),
    ),
  );
}

export function isPublicCardRequest(method, path) {
  return (method === "GET" || method === "HEAD") &&
    /^\/api\/share\/(?:pnl|earnings)\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\/image\.(?:png|gif|webp)|\/x)?$/.test(path);
}

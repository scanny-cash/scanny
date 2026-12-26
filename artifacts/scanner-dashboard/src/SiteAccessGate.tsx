import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAdminWalletSessionQueryKey,
  useCreateAdminWalletChallenge,
  useGetAdminWalletSession,
  useLogoutAdminWalletSession,
  useVerifyAdminWalletSignature,
} from "@workspace/api-client-react";
import { LogOut } from "lucide-react";
import LandingPage from "./LandingPage";
import LoginPage from "./LoginPage";

function isLoginPathname(pathname: string, search: string): boolean {
  const normalized = pathname.replace(/\/+$/, "") || "/";
  return normalized === "/login" || window.location.hash === "#scan-cards" || new URLSearchParams(search).has("discord_error");
}

const signedOutSession = {
  authenticated: false,
  walletAddress: null,
  role: null,
  discordUserId: null,
  discordUsername: null,
  guildIds: [],
};

const ROLE_LABEL: Record<string, string> = {
  team: "Scanny team",
  owner: "Server owner",
  viewer: "Viewer",
};

export default function SiteAccessGate({ children }: { children: ReactNode }) {
  const client = useQueryClient();
  const session = useGetAdminWalletSession({
    query: {
      retry: false,
      refetchInterval: 15_000,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: "always",
      staleTime: 0,
    },
  });
  const challenge = useCreateAdminWalletChallenge();
  const verify = useVerifyAdminWalletSignature();
  const logout = useLogoutAdminWalletSession();
  const [connectedWallet, setConnectedWallet] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showLogin, setShowLogin] = useState(() =>
    isLoginPathname(window.location.pathname, window.location.search),
  );
  const generation = useRef(0);

  useEffect(() => {
    const syncRoute = () => {
      setShowLogin(isLoginPathname(window.location.pathname, window.location.search));
    };
    window.addEventListener("popstate", syncRoute);
    window.addEventListener("hashchange", syncRoute);
    return () => {
      window.removeEventListener("popstate", syncRoute);
      window.removeEventListener("hashchange", syncRoute);
    };
  }, []);

  // A wallet session only counts while that wallet is still connected.
  const permitted =
    !session.isError &&
    session.data?.authenticated === true &&
    ((session.data.role === "team" && !!session.data.discordUserId && !session.data.walletAddress) ||
      (connectedWallet !== null && connectedWallet === session.data.walletAddress));

  const clearPrivateCache = useCallback(() => {
    void client.cancelQueries({
      predicate: (query) => query.queryKey[0] !== getGetAdminWalletSessionQueryKey()[0],
    });
    client.removeQueries({
      predicate: (query) => query.queryKey[0] !== getGetAdminWalletSessionQueryKey()[0],
    });
  }, [client]);

  async function signOut() {
    generation.current++;
    setConnectedWallet(null);
    clearPrivateCache();
    client.setQueryData(getGetAdminWalletSessionQueryKey(), signedOutSession);
    try {
      await logout.mutateAsync();
    } catch {
      setError(
        "Access is locked here. The server could not confirm sign-out; retry before leaving this device.",
      );
    }
  }

  const authenticatedWallet = session.data?.authenticated ? session.data.walletAddress : null;
  useEffect(() => {
    if (!authenticatedWallet) {
      setConnectedWallet(null);
      clearPrivateCache();
      return;
    }
    const provider = window.phantom?.solana ?? window.solana;
    if (!provider) return;
    let cancelled = false;
    void provider
      .connect({ onlyIfTrusted: true })
      .then((connection) => {
        const address = connection.publicKey?.toString() ?? provider.publicKey?.toString();
        if (!cancelled && address === authenticatedWallet) setConnectedWallet(address);
      })
      .catch(() => {
        /* A manual connection is required when trust has expired. */
      });
    return () => {
      cancelled = true;
    };
  }, [authenticatedWallet, clearPrivateCache]);

  useEffect(() => {
    const provider = window.phantom?.solana ?? window.solana;
    if (!provider || !connectedWallet) return;
    const lock = () => {
      generation.current++;
      setConnectedWallet(null);
      clearPrivateCache();
      client.setQueryData(getGetAdminWalletSessionQueryKey(), signedOutSession);
      void fetch("/api/admin/auth/logout", { method: "POST", credentials: "same-origin" }).catch(
        () => {},
      );
    };
    const checkAccount = () => {
      if (provider.publicKey?.toString() !== connectedWallet) lock();
    };
    provider.on?.("disconnect", lock);
    provider.on?.("accountChanged", lock);
    const timer = window.setInterval(checkAccount, 1_000);
    return () => {
      window.clearInterval(timer);
      provider.removeListener?.("disconnect", lock);
      provider.removeListener?.("accountChanged", lock);
    };
  }, [connectedWallet, clearPrivateCache, client]);

  // Surface a failed Discord redirect (bad state, exchange failed, …).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const discordError = params.get("discord_error");
    if (discordError === "team_required") setError("Access requires an accepted Scanny developer team membership. Check your Discord account and try again.");
    else if (discordError) setError(`Discord sign-in failed (${discordError}). Try again.`);
  }, []);

  async function signIn() {
    const attempt = ++generation.current;
    setBusy(true);
    setError(null);
    try {
      const provider = window.phantom?.solana ?? window.solana;
      if (!provider) throw new Error("Install or unlock a compatible Solana wallet, then try again.");
      const connection = await provider.connect();
      const walletAddress = connection.publicKey?.toString() ?? provider.publicKey?.toString();
      if (!walletAddress) throw new Error("The wallet did not provide an address.");
      const issued = await challenge.mutateAsync({ data: { walletAddress } });
      const signed = await provider.signMessage(new TextEncoder().encode(issued.message), "utf8");
      await verify.mutateAsync({
        data: { walletAddress, nonce: issued.nonce, signature: Array.from(signed.signature) },
      });
      const confirmed = await session.refetch();
      if (
        !confirmed.data?.authenticated ||
        confirmed.data.walletAddress !== walletAddress ||
        provider.publicKey?.toString() !== walletAddress
      ) {
        throw new Error("The server could not verify this connected wallet.");
      }
      if (attempt === generation.current) setConnectedWallet(walletAddress);
    } catch (err) {
      if (attempt === generation.current) {
        setConnectedWallet(null);
        setError(err instanceof Error ? err.message : "Wallet verification failed.");
      }
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (permitted && (window.location.pathname.replace(/\/+$/, "") === "/login" || new URLSearchParams(window.location.search).has("discord_signed_in"))) {
      window.history.replaceState(null, "", window.location.hash === "#scan-cards" ? "/#scan-cards" : "/");
      setShowLogin(false);
    }
  }, [permitted]);

  if (!permitted) {
    if (showLogin) {
      return (
        <LoginPage
          onWalletSignIn={() => void signIn()}
          onBackToSite={() => {
            window.history.pushState(null, "", "/");
            setShowLogin(false);
          }}
          busy={busy}
          isLoading={session.isLoading}
          error={error}
          sessionError={session.isError}
        />
      );
    }
    return <LandingPage />;
  }

  const role = session.data?.role ?? "viewer";
  return (
    <>
      <div className="flex items-center justify-end gap-4 border-b border-scanny-border/70 bg-scanny-bg-elevated/80 px-4 py-2 text-[11px] text-scanny-muted sm:px-6">
        <span data-testid="text-site-session-role">
          {session.data?.discordUserId ? `Discord · @${session.data.discordUsername} · Scanny team` : `Wallet verified · ${ROLE_LABEL[role] ?? role}`}
        </span>
        <button
          className="inline-flex min-h-9 items-center gap-1.5 text-scanny-muted transition hover:text-scanny-cyan"
          onClick={() => void signOut()}
        >
          <LogOut className="h-3.5 w-3.5" /> Sign out
        </button>
      </div>
      {children}
    </>
  );
}

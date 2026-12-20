import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAdminWalletSessionQueryKey,
  useCreateAdminWalletChallenge,
  useGetAdminWalletSession,
  useLogoutAdminWalletSession,
  useVerifyAdminWalletSignature,
} from "@workspace/api-client-react";
import { ShieldCheck, Wallet } from "lucide-react";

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
  const generation = useRef(0);
  const permitted = session.data?.authenticated === true &&
    !session.isError && connectedWallet !== null &&
    connectedWallet === session.data.walletAddress;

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
    client.setQueryData(getGetAdminWalletSessionQueryKey(), { authenticated: false, walletAddress: null });
    try {
      await logout.mutateAsync();
    } catch {
      setError("Access is locked here. The server could not confirm sign-out; retry before leaving this device.");
    }
  }

  // Restore only a trusted wallet connection, never show private content merely
  // because an old authenticated cookie exists.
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
    void provider.connect({ onlyIfTrusted: true }).then((connection) => {
      const address = connection.publicKey?.toString() ?? provider.publicKey?.toString();
      if (!cancelled && address === authenticatedWallet) setConnectedWallet(address);
    }).catch(() => { /* A manual connection is required when trust has expired. */ });
    return () => { cancelled = true; };
  }, [authenticatedWallet, clearPrivateCache]);

  useEffect(() => {
    const provider = window.phantom?.solana ?? window.solana;
    if (!provider || !connectedWallet) return;
    const lock = () => {
      generation.current++;
      setConnectedWallet(null);
      clearPrivateCache();
      client.setQueryData(getGetAdminWalletSessionQueryKey(), { authenticated: false, walletAddress: null });
      void fetch("/api/admin/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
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
      await verify.mutateAsync({ data: { walletAddress, nonce: issued.nonce, signature: Array.from(signed.signature) } });
      const confirmed = await session.refetch();
      if (!confirmed.data?.authenticated || confirmed.data.walletAddress !== walletAddress ||
          provider.publicKey?.toString() !== walletAddress) {
        throw new Error("The server could not verify this connected wallet as an approved admin.");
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

  if (!permitted) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#060913] p-6 text-slate-100">
        <section className="w-full max-w-md rounded-xl border border-slate-800 bg-slate-900/60 p-8" data-testid="site-access-gate">
          <ShieldCheck className="mb-5 h-9 w-9 text-cyan-300" />
          <h1 className="text-2xl font-bold">Scanny Admin</h1>
          <p className="mt-3 text-sm leading-6 text-slate-400">This site is private. Connect an approved admin wallet and sign the verification message to continue.</p>
          <p className="mt-2 text-xs text-slate-500">Connecting a wallet alone does not grant access. No transaction or payment is required.</p>
          {error && <p role="alert" className="mt-4 text-sm text-rose-300">{error}</p>}
          {session.isError && <p role="alert" className="mt-4 text-sm text-rose-300">Unable to check access. Please retry.</p>}
          <button onClick={() => void signIn()} disabled={busy || session.isLoading}
            data-testid="button-site-wallet-login"
            className="mt-6 inline-flex w-full items-center justify-center gap-2 rounded-lg bg-cyan-400 px-4 py-3 text-sm font-semibold text-slate-950 disabled:opacity-50">
            <Wallet className="h-4 w-4" />
            {busy ? "Verifying wallet…" : session.isLoading ? "Checking access…" : "Connect admin wallet"}
          </button>
        </section>
      </main>
    );
  }

  return (
    <>
      <div className="flex items-center justify-end gap-4 border-b border-slate-800 bg-[#080d1a] px-6 py-2 text-xs text-slate-400">
        <span>Admin wallet verified</span>
        <button className="text-cyan-300" onClick={() => void signOut()}>Lock and sign out</button>
      </div>
      {children}
    </>
  );
}

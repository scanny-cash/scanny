import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAdminCallerDetailsQueryKey,
  getGetAdminCallersQueryKey,
  getGetAdminManualActionsQueryKey,
  getGetAdminOperationsStatusQueryKey,
  getGetAdminRecommendationsQueryKey,
  getGetAdminWalletSessionQueryKey,
  useCertifyCaller,
  useCreateAdminManualAction,
  useCreateAdminWalletChallenge,
  useGetAdminCallerDetails,
  useGetAdminCallers,
  useGetAdminManualActions,
  useGetAdminOperationsStatus,
  useGetAdminRecommendations,
  useGetAdminWalletSession,
  useLogoutAdminWalletSession,
  useSendManualPayoutCard,
  useVerifyAdminWalletSignature,
} from "@workspace/api-client-react";
import {
  AlertTriangle,
  ArrowDownRight,
  CheckCircle2,
  Clock3,
  Coins,
  ExternalLink,
  Fingerprint,
  KeyRound,
  LoaderCircle,
  LogOut,
  RefreshCw,
  Shield,
  ShieldCheck,
  UserRound,
  Wallet,
  X,
} from "lucide-react";
import CopyAddressButton from "./CopyAddressButton";
import OperationsPanel from "./OperationsPanel";
import MarketChartDialog from "./MarketChartDialog";

type SolanaProvider = {
  isPhantom?: boolean;
  publicKey?: { toString(): string } | null;
  connect: (options?: { onlyIfTrusted?: boolean }) => Promise<{ publicKey?: { toString(): string } }>;
  signMessage: (
    message: Uint8Array,
    display?: "utf8",
  ) => Promise<{ signature: Uint8Array }>;
  on?: (event: string, handler: () => void) => void;
  removeListener?: (event: string, handler: () => void) => void;
};

declare global {
  interface Window {
    solana?: SolanaProvider;
    phantom?: { solana?: SolanaProvider };
  }
}

const panel = "scanny-panel rounded-xl";
const formatDate = (value: string | null | undefined) =>
  value
    ? new Date(value).toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "—";
const usd = (value: number | null | undefined) =>
  value == null || Number.isNaN(value)
    ? "—"
    : `$${value < 0 ? "-" : ""}${Math.abs(value).toLocaleString(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 6,
      })}`;
const pct = (value: number | null | undefined) =>
  value == null || Number.isNaN(value) ? "—" : `${value.toFixed(1)}%`;
const sol = (lamports: number | null | undefined) =>
  lamports == null ? "—" : `${(lamports / 1_000_000_000).toFixed(5)} SOL`;
const short = (value: string | null | undefined, length = 9) =>
  value ? `${value.slice(0, length)}…${value.slice(-5)}` : "Not configured";
const isUnauthorized = (error: unknown) =>
  typeof error === "object" &&
  error !== null &&
  "status" in error &&
  (error as { status?: number }).status === 401;

function Status({ value }: { value: string }) {
  const tone: Record<string, string> = {
    certified: "border-scanny-accent/30 bg-scanny-accent/10 text-scanny-accent",
    eligible: "border-scanny-amber/30 bg-scanny-amber/10 text-scanny-amber",
    revoked: "border-scanny-rose/30 bg-scanny-rose/10 text-scanny-rose",
    unqualified: "border-scanny-border bg-scanny-surface-raised/80 text-scanny-muted",
  };
  return (
    <span
      data-testid={`status-certification-${value}`}
      className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] ${tone[value] ?? tone.unqualified}`}
    >
      {value}
    </span>
  );
}

function Metric({
  label,
  value,
  detail,
  accent = "text-scanny-text",
}: {
  label: string;
  value: string;
  detail?: string;
  accent?: string;
}) {
  return (
    <div className="border-l border-scanny-border pl-3 first:border-0 first:pl-0">
      <p className="text-[10px] uppercase tracking-[0.16em] text-scanny-faint">
        {label}
      </p>
      <p className={`mt-1 font-mono text-lg font-semibold ${accent}`}>{value}</p>
      {detail && <p className="mt-0.5 text-[10px] text-scanny-faint">{detail}</p>}
    </div>
  );
}

function SectionHeading({
  eyebrow,
  title,
  count,
}: {
  eyebrow: string;
  title: string;
  count?: number;
}) {
  return (
    <div className="mb-3 flex items-end justify-between gap-3">
      <div>
        <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-scanny-cyan/80">
          {eyebrow}
        </p>
        <h3 className="mt-1 text-sm font-semibold text-scanny-text">{title}</h3>
      </div>
      {count !== undefined && (
        <span className="font-mono text-[11px] text-scanny-faint">{count} records</span>
      )}
    </div>
  );
}

export default function AdminPanel() {
  const queryClient = useQueryClient();
  const [adminView, setAdminView] = useState<"callers" | "operations">("callers");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [certificationFeedback, setCertificationFeedback] = useState<{
    kind: "success" | "warning";
    message: string;
  } | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [manualPayoutAmount, setManualPayoutAmount] = useState("");
  const [manualPayoutConfirmed, setManualPayoutConfirmed] = useState(false);
  const [sendPayoutPrivate, setSendPayoutPrivate] = useState(true);
  const [sendPayoutServer, setSendPayoutServer] = useState(true);
  const [manualPayoutFeedback, setManualPayoutFeedback] = useState<{
    kind: "success" | "warning";
    message: string;
  } | null>(null);
  const [marketChartCallId, setMarketChartCallId] = useState<number | null>(null);
  const [manualActionCallId, setManualActionCallId] = useState<number | null>(null);
  const [manualActionType, setManualActionType] = useState<
    "buy" | "sell" | "caller_reward"
  >("buy");
  const [manualActionAmount, setManualActionAmount] = useState("");
  const [manualActionNote, setManualActionNote] = useState("");
  const [manualActionFeedback, setManualActionFeedback] = useState<{
    kind: "success" | "warning";
    message: string;
  } | null>(null);

  const session = useGetAdminWalletSession({
    query: { queryKey: getGetAdminWalletSessionQueryKey(), retry: false },
  });
  const isAuthenticated = session.data?.authenticated === true;
  const callers = useGetAdminCallers({
    query: {
      enabled: isAuthenticated,
      queryKey: getGetAdminCallersQueryKey(),
      retry: false,
    },
  });
  const recommendations = useGetAdminRecommendations({
    query: {
      enabled: isAuthenticated,
      queryKey: getGetAdminRecommendationsQueryKey(),
      retry: false,
      refetchInterval: 30_000,
    },
  });
  const operations = useGetAdminOperationsStatus({
    query: {
      enabled: isAuthenticated && adminView === "operations",
      queryKey: getGetAdminOperationsStatusQueryKey(),
      retry: false,
      refetchInterval: 30_000,
    },
  });
  const activeId = selectedId ?? callers.data?.entries[0]?.caller.id ?? 0;
  const manualActions = useGetAdminManualActions(
    { callerId: activeId },
    {
      query: {
        enabled: isAuthenticated && activeId > 0,
        queryKey: getGetAdminManualActionsQueryKey({ callerId: activeId }),
        retry: false,
        refetchInterval: 30_000,
      },
    },
  );
  const details = useGetAdminCallerDetails(activeId, {
    query: {
      enabled: isAuthenticated && activeId > 0,
      queryKey: getGetAdminCallerDetailsQueryKey(activeId),
      retry: false,
    },
  });
  const challenge = useCreateAdminWalletChallenge();
  const verify = useVerifyAdminWalletSignature();
  const logout = useLogoutAdminWalletSession();
  const certify = useCertifyCaller();
  const manualPayoutCard = useSendManualPayoutCard();
  const createManualAction = useCreateAdminManualAction();
  const accessExpired =
    isUnauthorized(callers.error) ||
    isUnauthorized(details.error) ||
    isUnauthorized(recommendations.error) ||
    isUnauthorized(manualActions.error) ||
    isUnauthorized(operations.error);

  useEffect(() => {
    if (!accessExpired) return;
    queryClient.setQueryData(getGetAdminWalletSessionQueryKey(), {
      authenticated: false,
      walletAddress: null,
      role: null,
      discordUserId: null,
      discordUsername: null,
      guildIds: [],
    });
    queryClient.removeQueries({
      predicate: (query) =>
        String(query.queryKey[0]).startsWith("/api/admin/callers") ||
        String(query.queryKey[0]) === "/api/admin/manual-actions" ||
        String(query.queryKey[0]).startsWith("/api/admin/calls/") ||
        String(query.queryKey[0]) === "/api/admin/recommendations" ||
        String(query.queryKey[0]) === "/api/admin/operations",
    });
  }, [accessExpired, queryClient]);

  useEffect(() => {
    setManualPayoutAmount("");
    setManualPayoutConfirmed(false);
    setSendPayoutPrivate(true);
    setSendPayoutServer(true);
    setManualPayoutFeedback(null);
    setManualActionCallId(null);
    setManualActionType("buy");
    setManualActionAmount("");
    setManualActionNote("");
    setManualActionFeedback(null);
  }, [activeId]);

  async function signIn() {
    setAuthError(null);
    const provider = window.phantom?.solana ?? window.solana;
    if (!provider) {
      setAuthError("No injected Solana wallet found. Install or unlock a wallet extension, then retry.");
      return;
    }
    setSigningIn(true);
    try {
      const connected = await provider.connect();
      const walletAddress = connected.publicKey?.toString() ?? provider.publicKey?.toString();
      if (!walletAddress) throw new Error("Wallet connection returned no public key.");
      const challengeData = await challenge.mutateAsync({ data: { walletAddress } });
      const signed = await provider.signMessage(
        new TextEncoder().encode(challengeData.message),
        "utf8",
      );
      await verify.mutateAsync({
        data: {
          walletAddress,
          nonce: challengeData.nonce,
          signature: Array.from(signed.signature),
        },
      });
      await queryClient.invalidateQueries({
        queryKey: getGetAdminWalletSessionQueryKey(),
      });
      const confirmed = await session.refetch();
      if (!confirmed.data?.authenticated) {
        throw new Error("The server did not confirm an authenticated admin session.");
      }
      setAuthError(null);
    } catch (error) {
      setAuthError(
        error instanceof Error ? error.message : "Wallet sign-in could not be completed.",
      );
    } finally {
      setSigningIn(false);
    }
  }

  async function signOut() {
    setAuthError(null);
    try {
      const ended = await logout.mutateAsync();
      setSelectedId(null);
      queryClient.setQueryData(getGetAdminWalletSessionQueryKey(), ended);
      queryClient.removeQueries({
        predicate: (query) =>
          String(query.queryKey[0]).startsWith("/api/admin/callers") ||
          String(query.queryKey[0]) === "/api/admin/manual-actions" ||
          String(query.queryKey[0]).startsWith("/api/admin/calls/") ||
          String(query.queryKey[0]) === "/api/admin/recommendations" ||
          String(query.queryKey[0]) === "/api/admin/operations",
      });
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Logout failed.");
    }
  }

  async function updateCertification(
    action: "approve" | "approve_exception" | "revoke",
  ) {
    if (!details.data) return;
    if (
      action === "approve_exception" &&
      !window.confirm(
        `Monetize @${details.data.caller.username} as a one-time exception? This skips the call-count and hit-rate requirements for this caller in this group only, and sends the private welcome plus public announcement. Other callers' requirements stay unchanged.`,
      )
    ) {
      return;
    }
    setAuthError(null);
    setCertificationFeedback(null);
    try {
      const result = await certify.mutateAsync({
        id: details.data.caller.id,
        data: { action, reason: reason.trim() || undefined },
      });
      if (action === "approve" || action === "approve_exception") {
        const notification = (
          result as {
            notification?: {
              status?: string;
              message?: string;
            } | null;
          }
        ).notification;
        setCertificationFeedback({
          kind: notification?.status === "sent" ? "success" : "warning",
          message:
            notification?.message ??
            "Caller approved, but notification delivery status was not returned.",
        });
      } else {
        setCertificationFeedback({
          kind: "success",
          message: "Caller monetization access was revoked.",
        });
      }
      setReason("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetAdminCallersQueryKey() }),
        queryClient.invalidateQueries({
          queryKey: getGetAdminRecommendationsQueryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: getGetAdminCallerDetailsQueryKey(details.data.caller.id),
        }),
      ]);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Certification update failed.");
    }
  }

  async function sendManualPaymentCard() {
    if (!details.data) return;
    const amountUsd = Number(manualPayoutAmount);
    if (!Number.isFinite(amountUsd) || amountUsd < 0.01) {
      setManualPayoutFeedback({
        kind: "warning",
        message: "Enter a valid amount of at least $0.01.",
      });
      return;
    }
    if (!manualPayoutConfirmed) {
      setManualPayoutFeedback({
        kind: "warning",
        message: "Confirm that the transfer has already been sent.",
      });
      return;
    }
    if (!sendPayoutPrivate && !sendPayoutServer) {
      setManualPayoutFeedback({
        kind: "warning",
        message: "Select at least one delivery destination.",
      });
      return;
    }

    const destinationLabel = [
      sendPayoutPrivate ? "private DM" : null,
      sendPayoutServer ? "original call chat" : null,
    ]
      .filter(Boolean)
      .join(" and ");
    if (
      !window.confirm(
        `Confirm the transfer was already sent. Send a $${amountUsd.toFixed(2)} payment card to @${details.data.caller.username} in the ${destinationLabel}?`,
      )
    ) {
      return;
    }

    setManualPayoutFeedback(null);
    try {
      const result = await manualPayoutCard.mutateAsync({
        id: details.data.caller.id,
        data: {
          amountUsd: Math.round(amountUsd * 100) / 100,
          confirmedTransferSent: true,
          sendPrivate: sendPayoutPrivate,
          sendServer: sendPayoutServer,
        },
      });
      setManualPayoutFeedback({
        kind: result.status === "sent" ? "success" : "warning",
        message: result.message,
      });
      if (result.status === "sent") {
        setManualPayoutAmount("");
        setManualPayoutConfirmed(false);
        setSendPayoutPrivate(true);
        setSendPayoutServer(true);
      } else {
        setSendPayoutPrivate(sendPayoutPrivate && !result.privateSent);
        setSendPayoutServer(sendPayoutServer && !result.serverSent);
      }
    } catch (error) {
      setManualPayoutFeedback({
        kind: "warning",
        message:
          error instanceof Error ? error.message : "The payment card could not be sent.",
      });
    }
  }

  async function saveManualAction() {
    if (!data) return;
    const callId = manualActionCallId ?? data.calls[0]?.id;
    const amountUsd = Number(manualActionAmount);
    if (!callId) {
      setManualActionFeedback({
        kind: "warning",
        message: "Select a call before recording an action.",
      });
      return;
    }
    if (!Number.isFinite(amountUsd) || amountUsd <= 0 || amountUsd > 1_000_000_000) {
      setManualActionFeedback({
        kind: "warning",
        message: "Enter a valid USD amount greater than $0 and no more than $1 billion.",
      });
      return;
    }
    setManualActionFeedback(null);
    try {
      await createManualAction.mutateAsync({
        data: {
          callId,
          action: manualActionType,
          amountUsd,
          note: manualActionNote.trim() || undefined,
        },
      });
      await queryClient.invalidateQueries({
        queryKey: getGetAdminManualActionsQueryKey({ callerId: activeId }),
      });
      setManualActionAmount("");
      setManualActionNote("");
      setManualActionFeedback({
        kind: "success",
        message: "Manual action recorded. No trade, transfer, or payment card was sent.",
      });
    } catch (error) {
      setManualActionFeedback({
        kind: "warning",
        message: error instanceof Error ? error.message : "The manual action could not be recorded.",
      });
    }
  }

  if (session.isLoading) {
    return (
      <div className={`${panel} mt-6 p-6`} data-testid="admin-session-loading">
        <div className="h-4 w-32 animate-pulse rounded bg-scanny-surface-raised" />
        <div className="mt-4 h-20 animate-pulse rounded-lg bg-scanny-surface-raised/70" />
        <div className="mt-3 h-10 w-48 animate-pulse rounded-lg bg-scanny-surface-raised/70" />
      </div>
    );
  }

  if (session.isError) {
    return (
      <section className={`${panel} mt-6 max-w-2xl p-6`} data-testid="admin-session-error">
        <div className="flex gap-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 text-scanny-amber" />
          <div>
            <h2 className="font-semibold text-scanny-text">Session check unavailable</h2>
            <p className="mt-1 text-sm text-scanny-muted">
              Caller data stays concealed until the server confirms an allowlisted session.
            </p>
            <button
              data-testid="button-retry-session"
              onClick={() => void session.refetch()}
              className="mt-4 inline-flex items-center gap-2 rounded-lg border border-scanny-border-strong px-3 py-2 text-xs text-scanny-text hover:bg-scanny-surface-raised"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Retry session check
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (!isAuthenticated || accessExpired) {
    const providerAvailable = Boolean(window.phantom?.solana ?? window.solana);
    return (
      <section className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]" data-testid="admin-signin">
        <div className={`${panel} relative overflow-hidden p-6 sm:p-8`}>
          <div className="absolute right-0 top-0 h-44 w-44 translate-x-1/3 -translate-y-1/3 rounded-full border border-scanny-cyan/10" />
          <div className="absolute right-7 top-7 hidden h-24 w-24 rounded-full border border-scanny-border-strong/50 sm:block" />
          <div className="relative max-w-xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-scanny-cyan/20 bg-scanny-cyan/10 px-3 py-1 text-[10px] uppercase tracking-[0.18em] text-scanny-cyan">
              <Shield className="h-3 w-3" /> Restricted console
            </div>
            <h2 className="mt-6 text-3xl font-semibold tracking-tight text-scanny-text sm:text-4xl">
              Caller operations
              <span className="block font-mono text-scanny-cyan">admin / access</span>
            </h2>
            <p className="mt-4 max-w-lg text-sm leading-6 text-scanny-muted">
              Review caller qualification, token-call outcomes, and certification history.
              Access is granted only when the server confirms the connected wallet is allowlisted.
            </p>
            {authError && (
              <div className="mt-5 rounded-lg border border-scanny-rose/30 bg-scanny-rose/10 p-3 text-xs text-scanny-rose" data-testid="admin-auth-error">
                {authError}
              </div>
            )}
            <button
              data-testid="button-admin-wallet-login"
              onClick={() => void signIn()}
              disabled={signingIn}
              className="mt-6 inline-flex min-h-11 items-center gap-2.5 rounded-lg border border-scanny-accent/30 bg-scanny-accent px-5 py-3 text-sm font-semibold text-scanny-bg transition hover:bg-scanny-accent-strong disabled:cursor-wait disabled:opacity-70"
            >
              {signingIn ? (
                <LoaderCircle className="h-4 w-4 animate-spin" />
              ) : (
                <Wallet className="h-4 w-4" />
              )}
              {signingIn ? "Verifying wallet…" : "Connect admin wallet"}
            </button>
            <p className="mt-3 text-[11px] text-scanny-faint" data-testid="status-wallet-provider">
              {providerAvailable
                ? "Injected wallet detected · message signing required"
                : "No injected wallet detected · install a compatible Solana wallet"}
            </p>
          </div>
        </div>
        <aside className={`${panel} flex flex-col justify-between p-5`}>
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-scanny-muted">
              <Fingerprint className="h-4 w-4 text-scanny-cyan" /> Sign-in protocol
            </div>
            <ol className="mt-5 space-y-4">
              {[
                ["01", "Connect", "Read the public key from your injected wallet."],
                ["02", "Challenge", "Request a one-time server message."],
                ["03", "Verify", "Sign exact UTF-8 message bytes; server decides access."],
              ].map(([step, title, text]) => (
                <li key={step} className="flex gap-3" data-testid={`admin-auth-step-${step}`}>
                  <span className="font-mono text-[11px] text-scanny-cyan">{step}</span>
                  <span>
                    <b className="block text-xs font-medium text-scanny-text">{title}</b>
                    <span className="mt-1 block text-[11px] leading-5 text-scanny-faint">{text}</span>
                  </span>
                </li>
              ))}
            </ol>
          </div>
          <div className="mt-6 border-t border-scanny-border pt-4 text-[10px] leading-5 text-scanny-faint">
            Wallet addresses and private caller records are not shown before authenticated session confirmation.
          </div>
        </aside>
      </section>
    );
  }

  const data = details.data;
  const evaluation = data?.evaluation;
  return (
    <section className="mt-6 space-y-4" data-testid="admin-review-surface">
      <div className={`${panel} flex flex-wrap items-center justify-between gap-4 px-4 py-3`}>
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-scanny-accent/20 bg-scanny-accent/10 text-scanny-accent">
            <ShieldCheck className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[10px] uppercase tracking-[0.18em] text-scanny-accent">Admin session confirmed</span>
              <span className="h-1 w-1 rounded-full bg-scanny-accent" />
            </div>
            <div className="mt-1 flex items-center gap-2">
              <p className="font-mono text-xs text-scanny-muted" data-testid="text-admin-wallet">
                {session.data?.discordUserId ? `Discord · @${session.data.discordUsername}` : short(session.data?.walletAddress, 12)}
              </p>
              {session.data?.walletAddress && (
                <CopyAddressButton
                  address={session.data.walletAddress}
                  label="Copy admin wallet address"
                  compact
                />
              )}
            </div>
          </div>
        </div>
        <button
          data-testid="button-admin-logout"
          onClick={() => void signOut()}
          disabled={logout.isPending}
          className="inline-flex items-center gap-2 rounded-lg border border-scanny-border-strong px-3 py-2 text-xs text-scanny-muted hover:border-scanny-rose/40 hover:text-scanny-rose disabled:opacity-60"
        >
          <LogOut className="h-3.5 w-3.5" /> {logout.isPending ? "Signing out…" : "End session"}
        </button>
      </div>

      {authError && (
        <div className="flex items-center justify-between rounded-lg border border-scanny-rose/30 bg-scanny-rose/10 px-4 py-3 text-xs text-scanny-rose" data-testid="admin-operation-error">
          <span>{authError}</span>
          <button aria-label="Dismiss error" data-testid="button-dismiss-admin-error" onClick={() => setAuthError(null)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div
        className="flex flex-wrap items-center gap-2 border-b border-scanny-border pb-3"
        role="tablist"
        aria-label="Caller Admin sections"
        data-testid="admin-view-switcher"
      >
        <button
          type="button"
          role="tab"
          aria-selected={adminView === "callers"}
          data-testid="tab-caller-administration"
          onClick={() => setAdminView("callers")}
          className={`rounded-lg border px-3.5 py-2 text-xs font-medium transition ${
            adminView === "callers"
              ? "border-scanny-accent/35 bg-scanny-accent/10 text-scanny-accent"
              : "border-transparent text-scanny-muted hover:bg-scanny-surface-raised/60 hover:text-scanny-text"
          }`}
        >
          Caller administration
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={adminView === "operations"}
          data-testid="tab-operations"
          onClick={() => setAdminView("operations")}
          className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition ${
            adminView === "operations"
              ? "border-scanny-cyan/35 bg-scanny-cyan/10 text-scanny-cyan"
              : "border-transparent text-scanny-muted hover:bg-scanny-surface-raised/60 hover:text-scanny-text"
          }`}
        >
          Operations
          <span className="h-1.5 w-1.5 rounded-full bg-scanny-cyan" />
        </button>
      </div>

      {adminView === "operations" ? (
        <OperationsPanel
          data={operations.data}
          isLoading={operations.isLoading}
          isError={operations.isError}
          isFetching={operations.isFetching}
          refetch={() => operations.refetch()}
        />
      ) : (
      <>
      {certificationFeedback && (
        <div
          role="status"
          data-testid="admin-certification-feedback"
          className={`flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-xs ${
            certificationFeedback.kind === "success"
              ? "border-scanny-accent/30 bg-scanny-accent/10 text-scanny-accent"
              : "border-scanny-amber/30 bg-scanny-amber/10 text-scanny-amber"
          }`}
        >
          <span>{certificationFeedback.message}</span>
          <button
            aria-label="Dismiss certification notice"
            data-testid="button-dismiss-certification-notice"
            onClick={() => setCertificationFeedback(null)}
            className="shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="grid gap-4 2xl:grid-cols-2" data-testid="admin-recommendations">
        <section className={`${panel} p-4 sm:p-5`} data-testid="monetization-recommendations">
          <SectionHeading
            eyebrow="Manual qualification"
            title="Recommended callers to monetize"
            count={recommendations.data?.monetizationCandidates.length ?? 0}
          />
          <p className="mb-4 text-[11px] leading-5 text-scanny-faint">
            A hit requires a recorded market-cap peak at least 1.5× the entry market cap. Callers need 10 all-time calls and a 60% hit rate to qualify.
            You still review and approve each person.
          </p>
          {recommendations.isLoading ? (
            <div className="space-y-2">
              {[1, 2].map((item) => (
                <div key={item} className="h-16 animate-pulse rounded-lg bg-scanny-surface-raised/70" />
              ))}
            </div>
          ) : recommendations.isError ? (
            <div className="rounded-lg border border-scanny-amber/20 bg-scanny-amber/5 p-4 text-xs text-scanny-amber">
              <p>Monetization recommendations could not be loaded.</p>
              <button
                data-testid="button-retry-recommendations"
                onClick={() => void recommendations.refetch()}
                className="mt-2 inline-flex items-center gap-1.5 text-scanny-amber hover:text-scanny-text"
              >
                <RefreshCw className="h-3 w-3" /> Retry
              </button>
            </div>
          ) : recommendations.data?.monetizationCandidates.length ? (
            <div className="space-y-2">
              {recommendations.data.monetizationCandidates.map((entry, index) => (
                <article
                  key={entry.caller.id}
                  data-testid={`card-monetization-recommendation-${entry.caller.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-scanny-border bg-scanny-surface-muted/60 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[10px] text-scanny-cyan">#{index + 1}</span>
                      <b className="truncate text-xs text-scanny-text">
                        {entry.caller.displayName || entry.caller.username}
                      </b>
                      <Status value={entry.caller.certificationStatus} />
                    </div>
                    <p className="mt-1 text-[10px] text-scanny-muted">
                      @{entry.caller.username} · {entry.allTimeCalls} calls · {pct(entry.certification.hitRatePct)} hit rate
                    </p>
                    <p className="mt-1 text-[10px] text-scanny-faint">
                      {entry.certification.positiveCallsCount} calls reached 1.5× market cap · {pct(entry.certification.aggregateReturnPct)} total return
                    </p>
                  </div>
                  <button
                    data-testid={`button-review-monetization-${entry.caller.id}`}
                    onClick={() => setSelectedId(entry.caller.id)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-scanny-accent/30 bg-scanny-accent/10 px-3 py-2 text-[10px] font-medium text-scanny-accent hover:bg-scanny-accent/20"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Review + qualify
                  </button>
                </article>
              ))}
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-scanny-border p-5 text-center text-xs text-scanny-faint">
              No unapproved caller currently meets both qualification rules.
            </p>
          )}
        </section>

        <section className={`${panel} p-4 sm:p-5`} data-testid="buy-call-recommendations">
          <SectionHeading
            eyebrow="Certified callers / last 24 hours"
            title="Recommended calls to buy"
            count={recommendations.data?.buyCallRecommendations.length ?? 0}
          />
          <p className="mb-4 text-[11px] leading-5 text-scanny-faint">
            Ranked by caller hit rate, then lower scan risk, liquidity, and recency.
            Review only; this does not place trades.
          </p>
          {recommendations.isLoading ? (
            <div className="space-y-2">
              {[1, 2].map((item) => (
                <div key={item} className="h-24 animate-pulse rounded-lg bg-scanny-surface-raised/70" />
              ))}
            </div>
          ) : recommendations.isError ? (
            <div className="rounded-lg border border-scanny-amber/20 bg-scanny-amber/5 p-4 text-xs text-scanny-amber">
              <p>Call recommendations could not be loaded.</p>
              <button
                data-testid="button-retry-call-recommendations"
                onClick={() => void recommendations.refetch()}
                className="mt-2 inline-flex items-center gap-1.5 text-scanny-amber hover:text-scanny-text"
              >
                <RefreshCw className="h-3 w-3" /> Retry
              </button>
            </div>
          ) : recommendations.data?.buyCallRecommendations.length ? (
            <div className="max-h-[580px] space-y-2 overflow-auto pr-1">
              {recommendations.data.buyCallRecommendations.map((item, index) => {
                const risk = item.scan?.riskLevel.toLowerCase() ?? "unknown";
                const riskTone =
                  risk === "low"
                    ? "text-scanny-accent"
                    : risk === "medium"
                      ? "text-scanny-amber"
                      : risk === "high" || risk === "critical"
                        ? "text-scanny-rose"
                        : "text-scanny-muted";
                return (
                  <article
                    key={item.id}
                    data-testid={`card-buy-call-recommendation-${item.id}`}
                    className="rounded-lg border border-scanny-border bg-scanny-surface-muted/60 p-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[10px] text-scanny-cyan">#{index + 1}</span>
                          <b className="text-xs text-scanny-text">${item.symbol}</b>
                          <span className="max-w-[220px] truncate text-[10px] text-scanny-faint">{item.name}</span>
                        </div>
                        <p className="mt-1 text-[10px] text-scanny-muted">
                          {item.caller.displayName || item.caller.username} · @{item.caller.username}
                        </p>
                        <p className="mt-1 text-[10px] text-scanny-faint">
                          {item.caller.allTimeCalls} calls · {pct(item.caller.hitRatePct)} all-time hit rate · {formatDate(item.calledAt)}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className={`text-[10px] font-semibold uppercase ${riskTone}`}>
                          {item.scan ? `${item.scan.riskLevel} risk` : "No scan"}
                        </p>
                        <p className={`mt-1 font-mono text-[10px] ${item.netReturnPct >= 0 ? "text-scanny-accent" : "text-scanny-rose"}`}>
                          {item.currentMultiplier.toFixed(2)}× · {pct(item.netReturnPct)}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-scanny-border pt-2">
                      <p className="text-[10px] text-scanny-faint">
                        Current cap {usd(item.currentMarketCapUsd)}
                        {item.scan ? ` · Liquidity ${usd(item.scan.liquidityUsd)}` : " · No post-call scan"}
                      </p>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          data-testid={`button-chart-buy-call-${item.id}`}
                          onClick={() => setMarketChartCallId(item.id)}
                          className="rounded-lg border border-scanny-cyan/30 px-2.5 py-1.5 text-[10px] text-scanny-cyan hover:bg-scanny-cyan/10"
                        >
                          View chart
                        </button>
                        <button
                          data-testid={`button-review-buy-caller-${item.id}`}
                          onClick={() => setSelectedId(item.caller.profileId)}
                          className="rounded-lg border border-scanny-border-strong px-2.5 py-1.5 text-[10px] text-scanny-muted hover:bg-scanny-surface-raised"
                        >
                          Review caller
                        </button>
                        <a
                          href={`https://solscan.io/token/${encodeURIComponent(item.mint)}`}
                          target="_blank"
                          rel="noreferrer"
                          data-testid={`link-review-buy-token-${item.id}`}
                          className="inline-flex items-center gap-1 rounded-lg border border-scanny-cyan/25 px-2.5 py-1.5 text-[10px] text-scanny-cyan hover:bg-scanny-cyan/10"
                        >
                          Inspect token <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
                    </div>
                    {item.scan?.riskFlags.length ? (
                      <p className="mt-2 text-[10px] text-scanny-rose/80">
                        Risk flags: {item.scan.riskFlags.slice(0, 3).join(" · ")}
                      </p>
                    ) : null}
                  </article>
                );
              })}
            </div>
          ) : (
            <p className="rounded-lg border border-dashed border-scanny-border p-5 text-center text-xs text-scanny-faint">
              No recent calls from monetized callers are available to review.
            </p>
          )}
        </section>
      </div>

      <section className={`${panel} p-4 sm:p-5`} data-testid="auto-certified-callers">
        <SectionHeading
          eyebrow="Happy path / system"
          title="Auto-certified callers"
          count={(callers.data?.entries ?? []).filter((entry) => entry.caller.certificationStatus === "certified" && entry.caller.certifiedBy === "system:auto-certify").length}
        />
        <p className="mb-4 text-[11px] leading-5 text-scanny-faint">
          Callers monetized automatically when they hit the 10-call / 60% hit-rate gate. Discord team can still revoke or re-review any profile below.
        </p>
        {callers.isLoading ? (
          <div className="space-y-2">
            {[1, 2].map((item) => (
              <div key={item} className="h-12 animate-pulse rounded-lg bg-scanny-surface-raised/70" />
            ))}
          </div>
        ) : (callers.data?.entries ?? []).filter((entry) => entry.caller.certificationStatus === "certified" && entry.caller.certifiedBy === "system:auto-certify").length ? (
          <div className="grid gap-2 md:grid-cols-2">
            {(callers.data?.entries ?? [])
              .filter((entry) => entry.caller.certificationStatus === "certified" && entry.caller.certifiedBy === "system:auto-certify")
              .map((entry) => (
                <article
                  key={entry.caller.id}
                  data-testid={`card-auto-certified-${entry.caller.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-scanny-accent/20 bg-scanny-accent/5 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <b className="truncate text-xs text-scanny-text">{entry.caller.displayName || entry.caller.username}</b>
                      <Status value={entry.caller.certificationStatus} />
                      <span className="rounded-full border border-scanny-accent/25 px-2 py-0.5 text-[9px] uppercase tracking-[0.14em] text-scanny-accent">auto</span>
                    </div>
                    <p className="mt-1 text-[10px] text-scanny-muted">
                      @{entry.caller.username} · {entry.allTimeCalls} calls · {pct(entry.hitRatePct)} hit rate
                      {entry.caller.certifiedAt ? ` · ${formatDate(entry.caller.certifiedAt)}` : ""}
                    </p>
                  </div>
                  <button
                    data-testid={`button-review-auto-certified-${entry.caller.id}`}
                    onClick={() => setSelectedId(entry.caller.id)}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-scanny-accent/30 bg-scanny-accent/10 px-3 py-2 text-[10px] font-medium text-scanny-accent hover:bg-scanny-accent/20"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" /> Review
                  </button>
                </article>
              ))}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-scanny-border p-5 text-center text-xs text-scanny-faint" data-testid="auto-certified-empty">
            No system auto-certifications recorded yet.
          </p>
        )}
      </section>

      {callers.isError ? (
        <div className={`${panel} p-6`} data-testid="admin-callers-error">
          <AlertTriangle className="h-5 w-5 text-scanny-amber" />
          <p className="mt-3 text-sm font-medium text-scanny-text">
            {isUnauthorized(callers.error) ? "Admin authorization is no longer valid." : "Caller directory could not be loaded."}
          </p>
          {isUnauthorized(callers.error) && <p className="mt-1 text-xs text-scanny-faint">Private caller records have been concealed. Recheck the server session to continue.</p>}
          <button
            data-testid="button-retry-callers"
            onClick={() => {
              if (isUnauthorized(callers.error)) void session.refetch();
              else void callers.refetch();
            }}
            className="mt-3 inline-flex items-center gap-2 rounded-lg border border-scanny-border-strong px-3 py-2 text-xs text-scanny-text hover:bg-scanny-surface-raised"
          >
            <RefreshCw className="h-3.5 w-3.5" /> {isUnauthorized(callers.error) ? "Recheck session" : "Retry"}
          </button>
        </div>
      ) : callers.isLoading ? (
        <div className={`${panel} grid gap-3 p-4`} data-testid="admin-callers-loading">
          {[1, 2, 3].map((row) => <div key={row} className="h-14 animate-pulse rounded-lg bg-scanny-surface-raised/70" />)}
        </div>
      ) : !callers.data?.entries.length ? (
        <div className={`${panel} p-10 text-center`} data-testid="admin-callers-empty">
          <UserRound className="mx-auto h-7 w-7 text-scanny-faint" />
          <h2 className="mt-3 text-sm font-medium text-scanny-text">No callers in the review queue</h2>
          <p className="mt-1 text-xs text-scanny-faint">The authenticated directory returned no caller records.</p>
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[minmax(280px,0.34fr)_minmax(0,1fr)]">
          <aside className={`${panel} overflow-hidden`}>
            <div className="border-b border-scanny-border px-4 py-4">
              <p className="text-[9px] uppercase tracking-[0.2em] text-scanny-cyan/80">Directory / {callers.data.entries.length}</p>
              <h2 className="mt-1 text-sm font-semibold text-scanny-text">Caller review queue</h2>
            </div>
            <div className="max-h-[720px] overflow-auto p-2">
              {callers.data.entries.map((entry) => {
                const active = activeId === entry.caller.id;
                return (
                  <button
                    key={entry.caller.id}
                    data-testid={`button-select-caller-${entry.caller.id}`}
                    onClick={() => setSelectedId(entry.caller.id)}
                    className={`mb-1 flex w-full items-center gap-3 rounded-lg border px-3 py-3 text-left transition ${
                      active ? "border-scanny-cyan/30 bg-scanny-cyan/10" : "border-transparent hover:border-scanny-border-strong hover:bg-scanny-surface-raised/50"
                    }`}
                  >
                    {entry.caller.avatarUrl ? (
                      <img src={entry.caller.avatarUrl} alt="" className="h-9 w-9 rounded-full border border-scanny-border-strong object-cover" data-testid={`img-caller-avatar-${entry.caller.id}`} />
                    ) : (
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-scanny-border-strong bg-scanny-surface-raised font-mono text-xs text-scanny-cyan">
                        {(entry.caller.displayName || entry.caller.username).slice(0, 2).toUpperCase()}
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <b className="truncate text-xs font-medium text-scanny-text" data-testid={`text-caller-name-${entry.caller.id}`}>
                          {entry.caller.displayName || entry.caller.username}
                        </b>
                        <span className="font-mono text-[10px] text-scanny-faint">#{entry.rank}</span>
                      </span>
                      <span className="mt-1 flex items-center justify-between gap-2">
                        <span className="truncate text-[10px] text-scanny-faint">
                          @{entry.caller.username} · {short(entry.caller.guildId, 8)}
                        </span>
                        <Status value={entry.caller.certificationStatus} />
                      </span>
                      <span className="mt-2 flex gap-3 font-mono text-[10px] text-scanny-muted">
                        <span>{entry.allTimeCalls} calls</span>
                        <span>{pct(entry.hitRatePct)} hit</span>
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          <div className="min-w-0 space-y-4">
            {details.isError ? (
              <div className={`${panel} p-6`} data-testid="admin-details-error">
                <AlertTriangle className="h-5 w-5 text-scanny-amber" />
                <p className="mt-3 text-sm text-scanny-text">Caller details are unavailable.</p>
                <button data-testid="button-retry-details" onClick={() => void details.refetch()} className="mt-3 rounded-lg border border-scanny-border-strong px-3 py-2 text-xs text-scanny-text hover:bg-scanny-surface-raised">Retry details</button>
              </div>
            ) : details.isLoading || !data ? (
              <div className={`${panel} space-y-4 p-5`} data-testid="admin-details-loading">
                <div className="h-12 animate-pulse rounded bg-scanny-surface-raised/70" />
                <div className="h-24 animate-pulse rounded bg-scanny-surface-raised/70" />
                <div className="h-40 animate-pulse rounded bg-scanny-surface-raised/70" />
              </div>
            ) : (
              <>
                <div className={`${panel} p-4 sm:p-5`}>
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex min-w-0 items-center gap-3">
                      {data.caller.avatarUrl ? (
                        <img src={data.caller.avatarUrl} alt="" className="h-12 w-12 rounded-xl border border-scanny-border-strong object-cover" />
                      ) : (
                        <div className="flex h-12 w-12 items-center justify-center rounded-xl border border-scanny-cyan/20 bg-scanny-cyan/10 font-mono text-sm text-scanny-cyan">
                          {(data.caller.displayName || data.caller.username).slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="truncate text-lg font-semibold text-scanny-text" data-testid={`text-selected-caller-${data.caller.id}`}>
                            {data.caller.displayName || data.caller.username}
                          </h2>
                          <Status value={data.caller.certificationStatus} />
                        </div>
                        <p className="mt-1 truncate font-mono text-[11px] text-scanny-faint">
                          @{data.caller.username} · Discord {short(data.caller.discordUserId)} · Guild {short(data.caller.guildId)}
                        </p>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {data.caller.payoutWallet ? (
                        <CopyAddressButton
                          address={data.caller.payoutWallet}
                          label="Copy payout wallet address"
                          buttonText="Copy payout wallet"
                          className="rounded-lg px-3 py-2 text-xs"
                          dataTestId="button-copy-payout-wallet"
                        />
                      ) : (
                        <span className="rounded-lg border border-scanny-border px-3 py-2 text-xs text-scanny-faint">
                          Payout wallet not configured
                        </span>
                      )}
                      <a
                        href={data.caller.payoutWallet ? `https://solscan.io/account/${encodeURIComponent(data.caller.payoutWallet)}` : undefined}
                        target="_blank"
                        rel="noreferrer"
                        data-testid="link-solscan-payout-wallet"
                        className={`inline-flex items-center gap-2 rounded-lg border border-scanny-border-strong px-3 py-2 text-xs text-scanny-muted hover:bg-scanny-surface-raised ${!data.caller.payoutWallet ? "pointer-events-none opacity-40" : ""}`}
                      >
                        <ExternalLink className="h-3.5 w-3.5" /> Solscan
                      </a>
                    </div>
                  </div>
                  <div className="mt-4 grid grid-cols-2 gap-y-4 border-t border-scanny-border pt-4 sm:grid-cols-4">
                    <Metric label="Call count" value={String(evaluation?.totalCallsCount ?? 0)} detail={`${evaluation?.positiveCallsCount ?? 0} reached 1.5×`} />
                    <Metric label="Hit rate" value={pct(evaluation?.hitRatePct)} detail="1.5× peak, all-time" accent="text-scanny-accent" />
                    <Metric label="Aggregate return" value={pct(evaluation?.aggregateReturnPct)} detail={`avg ${pct(evaluation?.avgReturnPct)}`} accent={(evaluation?.aggregateReturnPct ?? 0) >= 0 ? "text-scanny-accent" : "text-scanny-rose"} />
                    <Metric label="Average / peak ATH" value={`${evaluation?.avgAthMultiplier.toFixed(2) ?? "—"}× / ${evaluation?.bestAthMultiplier.toFixed(2) ?? "—"}×`} detail={`avg entry ${evaluation?.avgMultiplier.toFixed(2) ?? "—"}×`} accent="text-scanny-cyan" />
                  </div>
                </div>

                <div className={`${panel} p-4 sm:p-5`}>
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <SectionHeading eyebrow="Qualification / automated" title="Eligibility assessment" />
                      <div className="flex flex-wrap gap-2">
                        <span className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] ${evaluation?.meetsCallCount ? "bg-scanny-accent/10 text-scanny-accent" : "bg-scanny-rose/10 text-scanny-rose"}`}>
                          {evaluation?.meetsCallCount ? <CheckCircle2 className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />} Call volume
                        </span>
                        <span className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] ${evaluation?.meetsHitRate ? "bg-scanny-accent/10 text-scanny-accent" : "bg-scanny-rose/10 text-scanny-rose"}`}>
                          {evaluation?.meetsHitRate ? <CheckCircle2 className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />} Hit-rate threshold
                        </span>
                        <span className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[11px] ${evaluation?.meetsAllAutomatedCriteria ? "bg-scanny-accent/10 text-scanny-accent" : "bg-scanny-amber/10 text-scanny-amber"}`}>
                          <ShieldCheck className="h-3.5 w-3.5" /> {evaluation?.meetsAllAutomatedCriteria ? "Automated criteria met" : "Manual review required"}
                        </span>
                      </div>
                    </div>
                    <div className="min-w-[220px] flex-1 lg:max-w-sm">
                      <label htmlFor="certification-reason" className="mb-1.5 block text-[10px] uppercase tracking-[0.15em] text-scanny-faint">Audit reason · optional</label>
                      <input id="certification-reason" data-testid="input-certification-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} placeholder="Add context to the audit entry" className="w-full rounded-lg border border-scanny-border-strong bg-scanny-surface-muted/90 px-3 py-2 text-xs text-scanny-text outline-none placeholder:text-scanny-faint focus:border-scanny-cyan/50" />
                    </div>
                  </div>
                  {evaluation?.failureReasons?.length ? (
                    <div className="mt-3 flex flex-wrap gap-2" data-testid="list-qualification-failures">
                      {evaluation.failureReasons.map((failure, index) => (
                        <span key={`${index}-${failure}`} className="inline-flex items-center gap-1.5 rounded-md border border-scanny-amber/15 bg-scanny-amber/5 px-2 py-1 text-[10px] text-scanny-amber/80">
                          <AlertTriangle className="h-3 w-3" /> {failure}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-scanny-border pt-3">
                    <div className="min-w-0 text-[10px] leading-5 text-scanny-faint">
                      <div className="flex flex-wrap items-center gap-2">
                        <span>Wallet:</span>
                        {data.caller.payoutWallet ? (
                          <>
                            <code className="break-all font-mono text-scanny-muted" data-testid="text-caller-payout-wallet">
                              {data.caller.payoutWallet}
                            </code>
                            <CopyAddressButton
                              address={data.caller.payoutWallet}
                              label="Copy payout wallet address"
                              compact
                            />
                          </>
                        ) : (
                          <span data-testid="text-caller-payout-wallet">Not configured</span>
                        )}
                      </div>
                      <p className="mt-1">Since {formatDate(data.caller.createdAt)}</p>
                      {data.caller.certifiedBy === "system:auto-certify" && (
                        <p className="mt-1 text-scanny-accent" data-testid="text-auto-certified-badge">
                          Auto-certified by system · override available below
                        </p>
                      )}
                    </div>
                    <button data-testid="button-approve-caller" disabled={certify.isPending} onClick={() => void updateCertification("approve")} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-scanny-accent/30 bg-scanny-accent/10 px-3 py-2 text-xs font-medium text-scanny-accent hover:bg-scanny-accent/20 disabled:cursor-not-allowed disabled:opacity-40">
                      {certify.isPending ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />} {data.caller.certificationStatus === "certified" ? "Resend welcome" : "Approve + notify"}
                    </button>
                  </div>
                </div>

                <section
                  className={`${panel} scanny-accent-ring border-scanny-amber/35 bg-scanny-amber/[0.06] p-4 sm:p-5`}
                  data-testid="manual-monetize-override"
                >
                  <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-scanny-amber">
                        Discord team · primary control
                      </p>
                      <h3 className="mt-1 text-sm font-semibold text-scanny-text">Manual Monetize Override</h3>
                      <p className="mt-1 max-w-2xl text-[11px] leading-5 text-scanny-muted">
                        One-time exception monetizes this caller without the call-count / hit-rate gate. Revoke removes monetization access. Auto-certify is the happy path elsewhere — these controls stay first-class for Discord developers.
                      </p>
                    </div>
                    <span className="rounded-full border border-scanny-amber/30 bg-scanny-amber/10 px-2.5 py-1 text-[9px] font-semibold uppercase tracking-[0.14em] text-scanny-amber">
                      Override
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      data-testid="button-one-time-certification-exception"
                      disabled={certify.isPending || data.caller.certificationStatus === "certified"}
                      onClick={() => void updateCertification("approve_exception")}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-scanny-amber/40 bg-scanny-amber/15 px-4 py-2.5 text-xs font-semibold text-scanny-amber hover:bg-scanny-amber/25 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {certify.isPending ? (
                        <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5" />
                      )}
                      Monetize by exception
                    </button>
                    <button
                      data-testid="button-revoke-caller"
                      disabled={certify.isPending || data.caller.certificationStatus !== "certified"}
                      onClick={() => void updateCertification("revoke")}
                      className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-scanny-rose/35 bg-scanny-rose/10 px-4 py-2.5 text-xs font-semibold text-scanny-rose hover:bg-scanny-rose/20 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <X className="h-3.5 w-3.5" /> Revoke monetization
                    </button>
                  </div>
                </section>

                <div className={`${panel} p-4 sm:p-5`}>
                  <SectionHeading eyebrow="Performance / all-time" title="Call history" count={data.calls.length} />
                  {data.calls.length ? (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[760px] text-left text-[11px]">
                        <thead className="border-y border-scanny-border text-[9px] uppercase tracking-[0.14em] text-scanny-faint">
                          <tr>{["Asset / mint", "Called", "Entry", "Current", "ATH", "Net return", "Route"].map((heading) => <th key={heading} className="px-3 py-2.5 font-medium">{heading}</th>)}</tr>
                        </thead>
                        <tbody>
                          {data.calls.map((call) => (
                            <tr key={call.id} data-testid={`row-admin-call-${call.id}`} className="border-b border-scanny-border/70 last:border-0">
                              <td className="px-3 py-3">
                                <button
                                  type="button"
                                  data-testid={`button-chart-call-${call.id}`}
                                  aria-label={`View market-cap chart for ${call.symbol}`}
                                  onClick={() => setMarketChartCallId(call.id)}
                                  className="text-left"
                                >
                                  <b className="text-scanny-cyan underline decoration-scanny-cyan/30 underline-offset-2">{call.symbol}</b>
                                  <span className="ml-2 text-scanny-faint">{call.name}</span>
                                </button>
                                <span className="mt-1 flex items-center gap-1.5 font-mono text-[9px] text-scanny-faint">
                                  {short(call.mint, 8)}
                                  <CopyAddressButton address={call.mint} label="Copy contract address" compact />
                                </span>
                              </td>
                              <td className="whitespace-nowrap px-3 py-3 text-scanny-muted">{formatDate(call.calledAt)}</td>
                              <td className="px-3 py-3 font-mono text-scanny-muted">{usd(call.entryPriceUsd)}<span className="block text-[9px] text-scanny-faint">{usd(call.entryMarketCapUsd)} cap</span></td>
                              <td className="px-3 py-3 font-mono text-scanny-muted">{usd(call.currentPriceUsd)}<span className="block text-[9px] text-scanny-faint">{call.currentMultiplier.toFixed(2)}×</span></td>
                              <td className="px-3 py-3 font-mono text-scanny-cyan">{usd(call.athPriceUsd)}<span className="block text-[9px] text-scanny-cyan/70">{call.athMultiplier.toFixed(2)}×</span></td>
                              <td className={`px-3 py-3 font-mono ${(call.netReturnPct ?? 0) >= 0 ? "text-scanny-accent" : "text-scanny-rose"}`}>{pct(call.netReturnPct)}</td>
                              <td className="px-3 py-3 text-scanny-faint">Tracked</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : <p className="rounded-lg border border-dashed border-scanny-border p-6 text-center text-xs text-scanny-faint">No call history recorded.</p>}
                </div>

                <details className={`${panel} group p-4 sm:p-5`} data-testid="admin-advanced-tools">
                  <summary className="cursor-pointer list-none">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-[9px] font-semibold uppercase tracking-[0.2em] text-scanny-faint">Collapsed · secondary</p>
                        <h3 className="mt-1 text-sm font-semibold text-scanny-text">Buy / Sell / Reward audit &amp; manual payout card</h3>
                        <p className="mt-1 text-[11px] text-scanny-faint">Recording-only action log and payment-card send. Manual Monetize Override stays above.</p>
                      </div>
                      <span className="rounded-full border border-scanny-border px-2.5 py-1 text-[10px] text-scanny-muted group-open:border-scanny-cyan/30 group-open:text-scanny-cyan">Expand</span>
                    </div>
                  </summary>
                  <div className="mt-4 space-y-4 border-t border-scanny-border pt-4">
                    <section className={`${panel} p-4 sm:p-5`} data-testid="admin-manual-action-log">
                  <SectionHeading
                    eyebrow="Admin log / recording only"
                    title="Manual action log"
                    count={manualActions.data?.entries.length ?? 0}
                  />
                  <p className="mb-4 text-[11px] leading-5 text-scanny-faint">
                    Record a manual Buy, Sell, or Caller Reward for one of this caller’s coins. Saving only creates an audit record; it never submits a trade, transfer, or payment notification.
                  </p>
                  <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                    <label className="text-[10px] text-scanny-faint">
                      Call and coin
                      <select
                        data-testid="select-manual-action-call"
                        value={manualActionCallId ?? data.calls[0]?.id ?? ""}
                        onChange={(event) => setManualActionCallId(Number(event.target.value))}
                        disabled={!data.calls.length}
                        className="mt-1 block w-full rounded-lg border border-scanny-border-strong bg-scanny-surface-muted px-3 py-2 text-xs text-scanny-text"
                      >
                        {data.calls.map((call) => (
                          <option key={call.id} value={call.id}>
                            ${call.symbol} · {formatDate(call.calledAt)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="text-[10px] text-scanny-faint">
                      Action
                      <select
                        data-testid="select-manual-action-type"
                        value={manualActionType}
                        onChange={(event) => setManualActionType(event.target.value as typeof manualActionType)}
                        className="mt-1 block w-full rounded-lg border border-scanny-border-strong bg-scanny-surface-muted px-3 py-2 text-xs text-scanny-text"
                      >
                        <option value="buy">Buy</option>
                        <option value="sell">Sell</option>
                        <option value="caller_reward">Caller Reward</option>
                      </select>
                    </label>
                    <label className="text-[10px] text-scanny-faint">
                      Amount in USD
                      <input
                        type="number"
                        min="0.01"
                        max="1000000000"
                        step="0.01"
                        inputMode="decimal"
                        data-testid="input-manual-action-amount"
                        value={manualActionAmount}
                        onChange={(event) => setManualActionAmount(event.target.value)}
                        className="mt-1 block w-full rounded-lg border border-scanny-border-strong bg-scanny-surface-muted px-3 py-2 text-xs text-scanny-text"
                      />
                    </label>
                    <label className="text-[10px] text-scanny-faint">
                      Note · optional
                      <input
                        maxLength={500}
                        data-testid="input-manual-action-note"
                        value={manualActionNote}
                        onChange={(event) => setManualActionNote(event.target.value)}
                        className="mt-1 block w-full rounded-lg border border-scanny-border-strong bg-scanny-surface-muted px-3 py-2 text-xs text-scanny-text"
                      />
                    </label>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
                    {manualActionFeedback ? (
                      <p
                        role="status"
                        data-testid="status-manual-action-feedback"
                        className={`text-xs ${manualActionFeedback.kind === "success" ? "text-scanny-accent" : "text-scanny-amber"}`}
                      >
                        {manualActionFeedback.message}
                      </p>
                    ) : (
                      <span className="text-[10px] text-scanny-faint">Actor wallet and timestamp are recorded by the server.</span>
                    )}
                    <button
                      type="button"
                      data-testid="button-save-manual-action"
                      disabled={createManualAction.isPending || !data.calls.length}
                      onClick={() => void saveManualAction()}
                      className="rounded-lg border border-scanny-amber/30 bg-scanny-amber/10 px-3 py-2 text-xs font-medium text-scanny-amber hover:bg-scanny-amber/20 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {createManualAction.isPending ? "Recording…" : "Record action"}
                    </button>
                  </div>
                  {manualActions.isLoading ? (
                    <p className="mt-4 text-xs text-scanny-faint" role="status" data-testid="status-manual-actions-loading">Loading manual records…</p>
                  ) : manualActions.isError ? (
                    <p className="mt-4 text-xs text-scanny-amber" role="alert" data-testid="status-manual-actions-error">Manual records could not be loaded.</p>
                  ) : manualActions.data?.entries.length ? (
                    <div className="mt-4 space-y-2 border-t border-scanny-border pt-3" data-testid="list-manual-actions">
                      {manualActions.data.entries.map((entry) => (
                        <article
                          key={entry.id}
                          data-testid={`row-manual-action-${entry.id}`}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-scanny-border bg-scanny-surface-muted/70 px-3 py-2"
                        >
                          <div className="text-xs text-scanny-text">
                            <b className="text-scanny-amber">{entry.action.replace("_", " ")}</b>
                            <span className="ml-2">${entry.symbol} · {usd(entry.amountUsd)}</span>
                            {entry.note && <p className="mt-1 text-[10px] text-scanny-faint">{entry.note}</p>}
                          </div>
                          <div className="text-right text-[9px] text-scanny-faint">
                            <time>{formatDate(entry.createdAt)}</time>
                            <span className="block font-mono">{short(entry.actorWallet, 10)}</span>
                          </div>
                        </article>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-4 border-t border-scanny-border pt-3 text-xs text-scanny-faint" data-testid="status-manual-actions-empty">No manual actions recorded for this caller.</p>
                  )}
                </section>
                    <div className={`${panel} p-4 sm:p-5`}>
                      <SectionHeading eyebrow="Manual payment" title="Send a payment card" />
                      <p className="mb-4 text-[11px] leading-5 text-scanny-muted">
                        This sends a card only; it does not transfer funds. Use it after the payment has already been sent.
                      </p>
                      <label htmlFor="manual-payout-amount" className="mb-1.5 block text-[10px] uppercase tracking-[0.15em] text-scanny-faint">
                        Amount in USD
                      </label>
                      <input
                        id="manual-payout-amount"
                        data-testid="input-manual-payout-amount"
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={manualPayoutAmount}
                        onChange={(event) => setManualPayoutAmount(event.target.value)}
                        placeholder="0.00"
                        className="w-full rounded-lg border border-scanny-border-strong bg-scanny-surface-muted/90 px-3 py-2 text-sm text-scanny-text outline-none placeholder:text-scanny-faint focus:border-scanny-cyan/50"
                      />
                      <div className="mt-3 grid gap-2 sm:grid-cols-2">
                        <label className="flex items-center gap-2 rounded-lg border border-scanny-border px-3 py-2 text-xs text-scanny-muted">
                          <input
                            type="checkbox"
                            checked={sendPayoutPrivate}
                            onChange={(event) => setSendPayoutPrivate(event.target.checked)}
                          />
                          Private DM
                        </label>
                        <label className="flex items-center gap-2 rounded-lg border border-scanny-border px-3 py-2 text-xs text-scanny-muted">
                          <input
                            type="checkbox"
                            checked={sendPayoutServer}
                            onChange={(event) => setSendPayoutServer(event.target.checked)}
                          />
                          Original call chat
                        </label>
                      </div>
                      <label className="mt-3 flex items-start gap-2 rounded-lg border border-scanny-amber/20 bg-scanny-amber/5 px-3 py-2.5 text-[11px] leading-5 text-scanny-amber/90">
                        <input
                          type="checkbox"
                          checked={manualPayoutConfirmed}
                          onChange={(event) => setManualPayoutConfirmed(event.target.checked)}
                          className="mt-1"
                        />
                        I confirm the payment has already been sent.
                      </label>
                      <button
                        data-testid="button-send-manual-payout-card"
                        disabled={
                          manualPayoutCard.isPending ||
                          !manualPayoutConfirmed ||
                          (!sendPayoutPrivate && !sendPayoutServer)
                        }
                        onClick={() => void sendManualPaymentCard()}
                        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-lg border border-scanny-cyan/30 bg-scanny-cyan/10 px-3 py-2.5 text-xs font-medium text-scanny-cyan hover:bg-scanny-cyan/20 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {manualPayoutCard.isPending ? (
                          <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Coins className="h-3.5 w-3.5" />
                        )}
                        {manualPayoutCard.isPending ? "Sending card…" : "Send payment card"}
                      </button>
                      {manualPayoutFeedback && (
                        <p
                          role="status"
                          data-testid="status-manual-payout-card"
                          className={`mt-3 rounded-lg border px-3 py-2 text-[11px] leading-5 ${
                            manualPayoutFeedback.kind === "success"
                              ? "border-scanny-accent/20 bg-scanny-accent/5 text-scanny-accent"
                              : "border-scanny-amber/20 bg-scanny-amber/5 text-scanny-amber"
                          }`}
                        >
                          {manualPayoutFeedback.message}
                        </p>
                      )}
                    </div>
                  </div>
                </details>

                <div className="grid gap-4 2xl:grid-cols-2">
                  <div className={`${panel} p-4 sm:p-5`}>
                    <SectionHeading eyebrow="Scanner / point-in-time" title="Scan snapshots & risk" count={data.scans.length} />
                    {data.scans.length ? (
                      <div className="space-y-2">
                        {data.scans.map((scan) => {
                          const riskTone = ["critical", "high"].includes(scan.riskLevel.toLowerCase()) ? "text-scanny-rose" : scan.riskLevel.toLowerCase() === "medium" ? "text-scanny-amber" : "text-scanny-accent";
                          return (
                            <article key={scan.id} data-testid={`card-admin-scan-${scan.id}`} className="rounded-lg border border-scanny-border bg-scanny-surface-muted/60 p-3">
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div><b className="text-xs text-scanny-text">{scan.symbol}</b><span className="ml-2 text-[10px] text-scanny-faint">{scan.name}</span><p className="mt-1 flex items-center gap-1.5 font-mono text-[9px] text-scanny-faint">{short(scan.mint, 8)}<CopyAddressButton address={scan.mint} label="Copy contract address" compact /></p></div>
                                <div className="text-right"><span className={`font-mono text-[10px] font-semibold uppercase ${riskTone}`}>{scan.riskLevel} risk</span><p className="mt-1 text-[9px] text-scanny-faint">{formatDate(scan.scannedAt)}</p></div>
                              </div>
                              <div className="mt-3 grid grid-cols-3 gap-2 font-mono text-[10px]">
                                <span className="text-scanny-muted">Price <b className="block mt-1 text-scanny-text">{usd(scan.priceUsd)}</b></span>
                                <span className="text-scanny-muted">Liquidity <b className="block mt-1 text-scanny-text">{usd(scan.liquidityUsd)}</b></span>
                                <span className="text-scanny-muted">Top 10 <b className="block mt-1 text-scanny-text">{pct(scan.top10HolderPct)}</b></span>
                              </div>
                              <div className="mt-3 flex flex-wrap gap-1.5">
                                <span className="rounded border border-scanny-border px-1.5 py-1 text-[9px] text-scanny-muted">Risk {scan.riskScore ?? "N/A"}</span>
                                <span className={`rounded border px-1.5 py-1 text-[9px] ${scan.mintAuthorityRevoked ? "border-scanny-accent/20 text-scanny-accent" : "border-scanny-amber/20 text-scanny-amber"}`}>Mint auth {scan.mintAuthorityRevoked === null ? "unknown" : scan.mintAuthorityRevoked ? "revoked" : "active"}</span>
                                <span className={`rounded border px-1.5 py-1 text-[9px] ${scan.freezeAuthorityRevoked ? "border-scanny-accent/20 text-scanny-accent" : "border-scanny-amber/20 text-scanny-amber"}`}>Freeze auth {scan.freezeAuthorityRevoked === null ? "unknown" : scan.freezeAuthorityRevoked ? "revoked" : "active"}</span>
                                <span className="rounded border border-scanny-border px-1.5 py-1 text-[9px] text-scanny-muted">LP burned {pct(scan.lpBurnedPct)}</span>
                              </div>
                              {scan.riskFlags.length > 0 && (
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  {scan.riskFlags.map((flag, index) => <span key={`${index}-${flag}`} className="rounded bg-scanny-rose/10 px-1.5 py-1 text-[9px] text-scanny-rose/80">{flag}</span>)}
                                </div>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    ) : <p className="rounded-lg border border-dashed border-scanny-border p-6 text-center text-xs text-scanny-faint">No scan snapshots recorded.</p>}
                  </div>

                  
                  <div className="space-y-4">
                    <div className={`${panel} p-4 sm:p-5`}>
                      <SectionHeading eyebrow="Governance / immutable trail" title="Certification audit" count={data.auditLog.length} />
                      {data.auditLog.length ? (
                        <div className="relative space-y-0 before:absolute before:bottom-4 before:left-[5px] before:top-2 before:w-px before:bg-scanny-surface-raised">
                          {data.auditLog.map((audit) => (
                            <div key={audit.id} data-testid={`row-admin-audit-${audit.id}`} className="relative flex gap-3 pb-4 last:pb-0">
                              <span className="relative z-10 mt-1 h-2.5 w-2.5 shrink-0 rounded-full border border-scanny-cyan/60 bg-scanny-surface-muted" />
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <p className="text-[11px] font-medium text-scanny-text">
                                    <span className="capitalize">{audit.previousStatus}</span><ArrowDownRight className="mx-1 inline h-3 w-3 text-scanny-faint" /><span className="capitalize">{audit.newStatus}</span>
                                  </p>
                                  <span className="font-mono text-[9px] text-scanny-faint">{formatDate(audit.createdAt)}</span>
                                </div>
                                <p className="mt-1 text-[10px] text-scanny-faint">Actor <span className="text-scanny-muted">{audit.actor}</span>{audit.reason && <span> · {audit.reason}</span>}</p>
                                {audit.metricsSnapshot && <p className="mt-1 text-[9px] text-scanny-faint">Metrics snapshot captured at action</p>}
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : <p className="rounded-lg border border-dashed border-scanny-border p-5 text-center text-xs text-scanny-faint">No certification actions recorded.</p>}
                    </div>
                  </div>
                </div>
                <div className={`${panel} flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[10px] text-scanny-faint`}>
                  <span className="inline-flex items-center gap-2"><KeyRound className="h-3.5 w-3.5 text-scanny-cyan" /> Caller records are served only within this authenticated session.</span>
                  <span className="inline-flex items-center gap-1.5 font-mono"><Clock3 className="h-3 w-3" /> Updated {formatDate(data.caller.updatedAt)}</span>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      </>
      )}
      <MarketChartDialog
        callId={marketChartCallId}
        onClose={() => setMarketChartCallId(null)}
      />
    </section>
  );
}

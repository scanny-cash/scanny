import { useState } from "react";
import { ArrowLeft, Moon, Sun, Wallet } from "lucide-react";
import "./lander.css";

export interface LoginPageProps {
  onWalletSignIn: () => void;
  onBackToSite: () => void;
  busy: boolean;
  isLoading: boolean;
  error: string | null;
  sessionError: boolean;
}

const FACE = "/images/scanny-shades-phone.webp";

function DiscordIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

export default function LoginPage({
  onWalletSignIn,
  onBackToSite,
  busy,
  isLoading,
  error,
  sessionError,
}: LoginPageProps) {
  const [theme, setTheme] = useState<"light" | "dark">("light");

  return (
    <div
      className="guide-shell login-shell"
      data-theme={theme}
      data-testid="site-access-gate"
    >
      <div className="login-wrap">
        <div className="login-top">
          <a
            href="/"
            className="guide-pill"
            onClick={(event) => {
              event.preventDefault();
              onBackToSite();
            }}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            Back to Scanny
          </a>
          <button
            type="button"
            className="guide-icon-btn"
            onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
            aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
            title={theme === "dark" ? "Light mode" : "Dark mode"}
          >
            {theme === "dark" ? (
              <Sun size={16} aria-hidden="true" />
            ) : (
              <Moon size={16} aria-hidden="true" />
            )}
          </button>
        </div>

        <main className="login-card" aria-labelledby="login-title">
          <img
            src={FACE}
            width="84"
            height="84"
            alt=""
            className="login-avatar"
          />
          <h1 id="login-title" className="login-title">
            Admin &amp; Caller Login
          </h1>
          <p className="login-subtitle">
            Sign in with Discord or verify an allowlisted Solana wallet to open the Scanny dashboard.
          </p>

          {(error || sessionError) && (
            <div className="guide-auth-alert login-alert" role="alert">
              {error ?? "Could not check dashboard session status. Try signing in again."}
            </div>
          )}

          <div className="login-actions">
            <a
              className="invite invite-discord login-btn"
              href="/api/admin/auth/discord"
              data-testid="button-site-discord-login"
            >
              <DiscordIcon />
              Sign in with Discord
            </a>
            <button
              type="button"
              className="invite invite-plain login-btn"
              onClick={onWalletSignIn}
              disabled={busy || isLoading}
              data-testid="button-site-wallet-login"
            >
              <Wallet size={20} aria-hidden="true" />
              {busy ? "Verifying wallet…" : "Sign in with Solana Wallet"}
            </button>
          </div>
        </main>
      </div>
    </div>
  );
}

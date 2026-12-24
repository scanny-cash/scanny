import { useEffect, useRef, useState, type ReactNode } from "react";
import { Moon, Pause, Play, Send, Sun } from "lucide-react";
import "./lander.css";

const DISCORD_URL =
  "https://discord.com/oauth2/authorize?client_id=1585112363684864002";
const TELEGRAM_URL = "https://t.me/Scannydotbot?startgroup=true";
const X_URL = "https://x.com/scannycash";
const HIT = 1.5;

const FACE = "/images/scanny-face.jpg";

const MONETIZED_CONFETTI = [
  { x: 590, y: 105, color: "#ff7a45", rotate: -24, shape: "rect" },
  { x: 691, y: 143, color: "#31e3df", rotate: 28, shape: "circle" },
  { x: 793, y: 95, color: "#ffd166", rotate: 15, shape: "rect" },
  { x: 894, y: 128, color: "#d99aff", rotate: -39, shape: "circle" },
  { x: 1017, y: 91, color: "#65e88c", rotate: 31, shape: "rect" },
  { x: 1102, y: 158, color: "#ff7a45", rotate: -17, shape: "circle" },
  { x: 572, y: 505, color: "#ffd166", rotate: 34, shape: "circle" },
  { x: 705, y: 549, color: "#ff7a45", rotate: -32, shape: "rect" },
  { x: 852, y: 526, color: "#65e88c", rotate: 22, shape: "circle" },
  { x: 1009, y: 550, color: "#31e3df", rotate: -18, shape: "rect" },
  { x: 1123, y: 492, color: "#d99aff", rotate: 39, shape: "circle" },
  { x: 537, y: 220, color: "#ffd166", rotate: -31, shape: "rect" },
  { x: 1140, y: 236, color: "#65e88c", rotate: 19, shape: "rect" },
  { x: 548, y: 420, color: "#d99aff", rotate: 26, shape: "circle" },
  { x: 1070, y: 201, color: "#ff7a45", rotate: -14, shape: "circle" },
  { x: 638, y: 507, color: "#31e3df", rotate: 37, shape: "rect" },
  { x: 1050, y: 500, color: "#ffd166", rotate: -28, shape: "rect" },
  { x: 760, y: 116, color: "#ff7a45", rotate: 12, shape: "circle" },
  { x: 952, y: 529, color: "#d99aff", rotate: -11, shape: "circle" },
  { x: 1128, y: 403, color: "#31e3df", rotate: 33, shape: "rect" },
  { x: 610, y: 170, color: "#65e88c", rotate: -22, shape: "rect" },
] as const;

function DiscordIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M20.317 4.37a19.79 19.79 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028c.462-.63.874-1.295 1.226-1.994a.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.028zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
    </svg>
  );
}

function TelegramIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z" />
    </svg>
  );
}

function XIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
    </svg>
  );
}

function Arrow() {
  return (
    <div className="step-arrow" aria-hidden="true">
      <svg viewBox="0 0 120 120" fill="none">
        <path
          d="M10 110C12 62 46 24 106 22L106 28C54 31 21 64 10 110Z"
          fill="currentColor"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
        <path
          d="M86 7C94 13 102 19 111 25C104 31 97 38 92 47"
          stroke="currentColor"
          strokeWidth="5.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </div>
  );
}

/* ---------- Falling glimmering bills background ---------- */
interface BillParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  scale: number;
  rot: number;
  vrot: number;
  flipPhase: number;
  flipSpeed: number;
  glintPhase: number;
  hueOffset: number;
}

interface Sparkle {
  x: number;
  y: number;
  phase: number;
  speed: number;
  size: number;
  colorIndex: number;
}

const PRISM_COLORS = ["#00e5ff", "#38ff9c", "#fff05a", "#ff6b1a", "#ff2e97", "#8c52ff"];

function createParticles(width: number, height: number): {
  bills: BillParticle[];
  sparkles: Sparkle[];
} {
  const billCount = width < 720 ? 9 : 16;
  const bills: BillParticle[] = [];
  for (let i = 0; i < billCount; i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    const cellW = width / 4;
    const cellH = height / Math.ceil(billCount / 4);
    bills.push({
      x: (col + 0.15 + Math.random() * 0.7) * cellW,
      y: (row + 0.15 + Math.random() * 0.7) * cellH,
      vx: (Math.random() - 0.5) * 0.2,
      vy: 0.18 + Math.random() * 0.26,
      scale: 0.68 + Math.random() * 0.54,
      rot: (Math.random() - 0.5) * 0.85,
      vrot: (Math.random() - 0.5) * 0.004,
      flipPhase: Math.random() * Math.PI * 2,
      flipSpeed: 0.008 + Math.random() * 0.011,
      glintPhase: Math.random() * Math.PI * 2,
      hueOffset: i % PRISM_COLORS.length,
    });
  }

  const sparkleCount = width < 720 ? 12 : 22;
  const sparkles: Sparkle[] = [];
  for (let i = 0; i < sparkleCount; i++) {
    sparkles.push({
      x: Math.random() * width,
      y: Math.random() * height,
      phase: Math.random() * Math.PI * 2,
      speed: 0.016 + Math.random() * 0.02,
      size: 2.2 + Math.random() * 3.2,
      colorIndex: i % PRISM_COLORS.length,
    });
  }

  return { bills, sparkles };
}

function drawBill(
  ctx: CanvasRenderingContext2D,
  bill: BillParticle,
  theme: "dark" | "light",
  time: number,
) {
  const w = 68 * bill.scale;
  const h = 32 * bill.scale;
  const scaleY = Math.max(0.24, Math.abs(Math.cos(bill.flipPhase)));
  const glint = Math.pow(Math.max(0, Math.sin(bill.glintPhase + time * 0.0014)), 6);

  ctx.save();
  ctx.globalAlpha = theme === "dark" ? 0.48 : 0.42;
  ctx.translate(bill.x, bill.y);
  ctx.rotate(bill.rot);
  ctx.scale(1, scaleY);

  const isDark = theme === "dark";
  const baseFill = isDark ? "rgba(20, 32, 29, 0.78)" : "rgba(218, 245, 228, 0.82)";
  const borderInk = isDark ? "rgba(56, 255, 156, 0.56)" : "rgba(17, 17, 22, 0.42)";
  const shadowInk = isDark ? "rgba(0, 229, 255, 0.18)" : "rgba(17, 17, 22, 0.12)";

  ctx.fillStyle = shadowInk;
  ctx.fillRect(-w / 2 + 3, -h / 2 + 3, w, h);

  ctx.fillStyle = baseFill;
  ctx.fillRect(-w / 2, -h / 2, w, h);

  const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  grad.addColorStop(0, PRISM_COLORS[bill.hueOffset % PRISM_COLORS.length]!);
  grad.addColorStop(0.5, PRISM_COLORS[(bill.hueOffset + 2) % PRISM_COLORS.length]!);
  grad.addColorStop(1, PRISM_COLORS[(bill.hueOffset + 4) % PRISM_COLORS.length]!);
  ctx.save();
  ctx.globalAlpha = (isDark ? 0.16 + glint * 0.42 : 0.14 + glint * 0.34) * ctx.globalAlpha;
  ctx.fillStyle = grad;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.restore();

  ctx.strokeStyle = borderInk;
  ctx.lineWidth = 1.4;
  ctx.strokeRect(-w / 2, -h / 2, w, h);
  ctx.strokeRect(-w / 2 + 4, -h / 2 + 4, w - 8, h - 8);

  ctx.beginPath();
  ctx.ellipse(0, 0, w * 0.16, h * 0.34, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = isDark ? "#38ff9c" : "#0b5c38";
  ctx.font = `700 ${Math.round(13 * bill.scale)}px "IBM Plex Mono", monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("$", 0, 1);

  ctx.font = `700 ${Math.max(6, Math.round(6.5 * bill.scale))}px "IBM Plex Mono", monospace`;
  ctx.fillStyle = isDark ? "rgba(244, 243, 236, 0.55)" : "rgba(17, 17, 22, 0.52)";
  ctx.fillText("100", -w / 2 + 12, -h / 2 + 9);
  ctx.fillText("100", w / 2 - 12, h / 2 - 8);

  if (glint > 0.18) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(-w / 2, -h / 2, w, h);
    ctx.clip();
    const sweepX = ((time * 0.06 + bill.glintPhase * 30) % (w * 1.8)) - w * 0.9;
    ctx.fillStyle = `rgba(255, 255, 255, ${0.42 * glint})`;
    ctx.beginPath();
    ctx.moveTo(sweepX - 6, -h);
    ctx.lineTo(sweepX + 7, -h);
    ctx.lineTo(sweepX - 4, h);
    ctx.lineTo(sweepX - 17, h);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}

function drawSparkle(ctx: CanvasRenderingContext2D, sp: Sparkle, theme: "dark" | "light") {
  const pulse = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(sp.phase), 3);
  const r = sp.size * (0.65 + pulse * 0.65);

  ctx.save();
  ctx.translate(sp.x, sp.y);
  ctx.globalAlpha = theme === "dark" ? pulse * 0.62 : pulse * 0.42;
  ctx.fillStyle = PRISM_COLORS[sp.colorIndex]!;

  ctx.beginPath();
  ctx.moveTo(0, -r * 1.6);
  ctx.lineTo(r * 0.35, -r * 0.35);
  ctx.lineTo(r * 1.6, 0);
  ctx.lineTo(r * 0.35, r * 0.35);
  ctx.lineTo(0, r * 1.6);
  ctx.lineTo(-r * 0.35, r * 0.35);
  ctx.lineTo(-r * 1.6, 0);
  ctx.lineTo(-r * 0.35, -r * 0.35);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function GlimmeringBills({ theme, paused }: { theme: "dark" | "light"; paused: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const shouldAnimate = !paused && !reduceMotion;

    const pixelScale = 0.75;
    let width = Math.max(320, Math.floor(window.innerWidth * pixelScale));
    let height = Math.max(320, Math.floor(window.innerHeight * pixelScale));
    canvas.width = width;
    canvas.height = height;

    let { bills, sparkles } = createParticles(width, height);
    let rafId = 0;

    const renderFrame = (time: number, advance: boolean) => {
      ctx.clearRect(0, 0, width, height);
      for (const sp of sparkles) {
        if (advance) sp.phase += sp.speed;
        drawSparkle(ctx, sp, theme);
      }
      for (const bill of bills) {
        if (advance) {
          bill.x += bill.vx;
          bill.y += bill.vy;
          bill.rot += bill.vrot;
          bill.flipPhase += bill.flipSpeed;
          bill.glintPhase += 0.015;
          const pad = 64;
          if (bill.y > height + pad) {
            bill.y = -pad;
            bill.x = Math.random() * width;
          }
          if (bill.x < -pad) bill.x = width + pad;
          if (bill.x > width + pad) bill.x = -pad;
        }
        drawBill(ctx, bill, theme, time);
      }
    };

    const onResize = () => {
      width = Math.max(320, Math.floor(window.innerWidth * pixelScale));
      height = Math.max(320, Math.floor(window.innerHeight * pixelScale));
      canvas.width = width;
      canvas.height = height;
      const next = createParticles(width, height);
      bills = next.bills;
      sparkles = next.sparkles;
      renderFrame(performance.now(), false);
    };

    window.addEventListener("resize", onResize);
    if (!shouldAnimate) {
      renderFrame(0, false);
    } else {
      const tick = (time: number) => {
        renderFrame(time, true);
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    return () => {
      window.removeEventListener("resize", onResize);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [theme, paused]);

  return <canvas ref={canvasRef} aria-hidden="true" className="guide-bills-stage" />;
}

/* ---------- Examples & interactive controls ---------- */
function InviteLinks({ place, includeX = false }: { place: string; includeX?: boolean }) {
  return (
    <div className="invites">
      <a
        className="invite invite-discord"
        href={DISCORD_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-testid={`link-discord-${place}`}
      >
        <DiscordIcon />
        Add to Discord
      </a>
      <a
        className="invite invite-telegram"
        href={TELEGRAM_URL}
        target="_blank"
        rel="noopener noreferrer"
        data-testid={`link-telegram-${place}`}
      >
        <TelegramIcon />
        Add to Telegram
      </a>
      {includeX && (
        <a
          className="invite invite-x"
          href={X_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid={`link-x-${place}`}
        >
          <XIcon />
          Follow @scannycash
        </a>
      )}
    </div>
  );
}

function Example({ children, caption }: { children: ReactNode; caption?: string }) {
  return (
    <figure className="example">
      {children}
      {caption ? <figcaption className="example-label">{caption}</figcaption> : null}
    </figure>
  );
}

const members = [
  { name: "mossy", role: "Group owner", color: "hsl(44 98% 52%)" },
  { name: "tinaflips", role: "Member", color: "hsl(330 90% 66%)" },
  { name: "okjun", role: "Member", color: "hsl(145 72% 48%)" },
];

function GroupPhone() {
  return (
    <Example>
      <div className="phone">
        <div className="phone-screen">
          <div className="phone-group">
            <div className="phone-group-mark" aria-hidden="true">LS</div>
            <div className="phone-group-title">Late Shift Calls</div>
            <div className="phone-group-count">38 members</div>
          </div>
          <div className="phone-members">
            {members.map((member) => (
              <div className="phone-member" key={member.name}>
                <span style={{ background: member.color }} aria-hidden="true">
                  {member.name.slice(0, 1).toUpperCase()}
                </span>
                <div>
                  {member.name}
                  <small>{member.role}</small>
                </div>
              </div>
            ))}
            <div className="phone-member phone-scanny">
              <img src={FACE} width="42" height="42" alt="" />
              <div>
                <strong className="font-semibold">Scanny</strong>
                <small>Just joined the group</small>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Example>
  );
}

const scanRows = [
  { label: "Market cap", value: "$42.6K" },
  { label: "24h volume", value: "$118.3K" },
  { label: "Age", value: "3h" },
  { label: "Holders", value: "614" },
  { label: "Top holders", value: "38.6%", warning: true },
  { label: "Snipers", value: "4.2%" },
  { label: "Fresh wallets", value: "31.4%", warning: true },
  { label: "Dev holds", value: "1.8%" },
];

function ScanExample() {
  return (
    <Example caption="High top-holder and fresh-wallet numbers are warning signs.">
      <div className="chat">
        <div className="chat-line">
          <span className="chat-avatar" aria-hidden="true">M</span>
          <div className="chat-body">
            <div className="chat-name">mossy</div>
            <div className="chat-address">7mPk...sample...q4Zt</div>
          </div>
        </div>
        <div className="chat-line">
          <img className="chat-avatar chat-avatar-img" src={FACE} width="40" height="40" alt="" />
          <div className="chat-body">
            <div className="chat-name">Scanny</div>
            <div className="scan">
              <div className="scan-title">Pocket Lobster $PINCH</div>
              <dl>
                {scanRows.map((row) => (
                  <div className="scan-row" key={row.label}>
                    <dt>{row.label}</dt>
                    <dd>{row.value}</dd>
                    {row.warning ? (
                      <svg
                        className="scan-circle"
                        viewBox="0 0 300 40"
                        preserveAspectRatio="none"
                        fill="none"
                        aria-hidden="true"
                      >
                        <path
                          d="M34 5C96 -1 246 0 285 10C311 20 287 35 214 37C132 40 20 39 6 25C-4 13 32 3 104 3"
                          stroke="hsl(22 92% 60%)"
                          strokeWidth="3"
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      </svg>
                    ) : null}
                  </div>
                ))}
              </dl>
            </div>
          </div>
        </div>
      </div>
    </Example>
  );
}

const ENTRY_K = 42.6;
const cap = (multiple: number) => `$${(ENTRY_K * multiple).toFixed(1)}K`;

function PnlCard({ peak }: { peak: number }) {
  const current = 1 + (peak - 1) * 0.72;
  return (
    <Example>
      <svg
        className="share-card"
        viewBox="0 0 1200 675"
        role="img"
        aria-label={`Example PnL card: mossy called Pocket Lobster at ${cap(1)} and it peaked at ${peak.toFixed(1)}x`}
      >
        <defs>
          <linearGradient id="pnl-shade">
            <stop offset="0" stopColor="#111318" stopOpacity="0" />
            <stop offset=".4" stopColor="#111318" stopOpacity=".42" />
            <stop offset="1" stopColor="#111318" stopOpacity=".78" />
          </linearGradient>
        </defs>
        <image href="/images/pnl-card-background.jpg" width="1200" height="675" />
        <rect x="330" width="870" height="675" fill="url(#pnl-shade)" />
        <g textAnchor="end" fill="#f7f7fa">
          <text className="ol" x="1112" y="138" fontSize="50">POCKET LOBSTER</text>
          <text className="ol" x="1112" y="186" fontSize="30" letterSpacing="3">$PINCH</text>
          <text className="ol" x="1112" y="366" fontSize="176" letterSpacing="-3">
            {peak.toFixed(1)}x
          </text>
          <text className="ol" x="1112" y="432" fontSize="34">Called at {cap(1)}</text>
          <text className="ol" x="1112" y="478" fontSize="28">
            Current {cap(current)} | Peak {cap(peak)}
          </text>
        </g>
        <path d="M680 504H1112" stroke="#e4e8ee" strokeOpacity=".7" strokeWidth="2" />
        <circle cx="944" cy="556" r="26" fill="#ffd66b" stroke="#16181d" strokeWidth="3" />
        <text x="944" y="566" textAnchor="middle" fontSize="26" fill="#211f30">M</text>
        <text className="ol" x="1112" y="567" textAnchor="end" fontSize="32" fill="#f7f7fa">@mossy</text>
      </svg>
    </Example>
  );
}

function MonetizedCard() {
  return (
    <Example>
      <svg
        className="share-card"
        viewBox="0 0 1200 675"
        role="img"
        aria-label="Example welcome card: Congratulations, you've been monetized"
      >
        <defs>
          <linearGradient id="guide-gold" x2="0" y2="1">
            <stop offset="0" stopColor="#fff1a3" />
            <stop offset=".45" stopColor="#ffd458" />
            <stop offset="1" stopColor="#d78b17" />
          </linearGradient>
        </defs>
        <image href="/images/monetization-card-background.jpg" width="1200" height="675" />
        <rect
          x="478"
          y="146"
          width="680"
          height="388"
          rx="38"
          fill="#14141d"
          fillOpacity=".74"
          stroke="#ffe08a"
          strokeOpacity=".8"
          strokeWidth="3"
        />
        {MONETIZED_CONFETTI.map((piece, idx) =>
          piece.shape === "circle" ? (
            <circle
              key={idx}
              cx={piece.x}
              cy={piece.y}
              r="8"
              fill={piece.color}
              stroke="#171820"
              strokeWidth="2"
            />
          ) : (
            <rect
              key={idx}
              x={piece.x - 5}
              y={piece.y - 11}
              width="10"
              height="22"
              rx="2"
              fill={piece.color}
              stroke="#171820"
              strokeWidth="2"
              transform={`rotate(${piece.rotate} ${piece.x} ${piece.y})`}
            />
          ),
        )}
        <g textAnchor="middle" fill="#fbf8ee">
          <text className="ol" x="818" y="246" fontSize="31">CONGRATULATIONS, YOU&apos;VE BEEN</text>
          <text
            x="818"
            y="366"
            fontSize="98"
            letterSpacing="-2"
            fill="url(#guide-gold)"
            stroke="#4b2b16"
            strokeWidth="7"
            strokeLinejoin="round"
            paintOrder="stroke"
          >
            MONETIZED
          </text>
          <text className="ol" x="818" y="452" fontSize="27">Welcome to Scanny Caller Rewards</text>
        </g>
      </svg>
    </Example>
  );
}

function EarningsCard() {
  return (
    <Example caption="Example">
      <svg
        className="share-card"
        viewBox="0 0 1200 675"
        role="img"
        aria-label="Example earnings card showing a made-up amount of $87.50"
      >
        <defs>
          <linearGradient id="earn-shade">
            <stop offset="0" stopColor="#111318" stopOpacity="0" />
            <stop offset=".45" stopColor="#111318" stopOpacity=".4" />
            <stop offset="1" stopColor="#111318" stopOpacity=".78" />
          </linearGradient>
        </defs>
        <image href="/images/earnings-card-background.jpg" width="1200" height="675" />
        <rect x="330" width="870" height="675" fill="url(#earn-shade)" />
        <g textAnchor="end">
          <text className="ol" x="1120" y="232" fontSize="42" fill="#f7f7fa">YOU EARNED</text>
          <text className="ol" x="1120" y="394" fontSize="156" letterSpacing="-2" fill="#57f08a">$87.50</text>
          <text className="ol" x="1120" y="470" fontSize="29" fill="#f7f7fa">Scanny Caller Rewards</text>
        </g>
      </svg>
    </Example>
  );
}

function PeakPlay() {
  const [peak, setPeak] = useState(3.2);
  const isHit = peak >= HIT;
  return (
    <section className="peak" aria-labelledby="peak-title">
      <div className="peak-intro">
        <h2 id="peak-title">See how far it ran</h2>
        <p>Scanny keeps track of your call&apos;s peak. Reach 1.5x and it counts as a hit.</p>
      </div>
      <PnlCard peak={peak} />
      <div className="peak-control">
        <div className="peak-readout">
          <label htmlFor="peak">Drag the peak: {peak.toFixed(1)}x</label>
          <span data-testid="status-hit">{isHit ? "That counts as a hit" : "Not a hit yet"}</span>
        </div>
        <input
          id="peak"
          className="peak-range"
          type="range"
          min="1"
          max="5"
          step="0.1"
          value={peak}
          aria-valuetext={`${peak.toFixed(1)}x, ${isHit ? "a hit" : "not a hit yet"}`}
          onChange={(event) => setPeak(Number(event.target.value))}
          data-testid="input-peak"
        />
      </div>
    </section>
  );
}

function ShareButton() {
  const [message, setMessage] = useState("Send to a friend");

  async function share() {
    const url = window.location.href.split("#")[0] ?? window.location.href;
    try {
      if (navigator.share) {
        await navigator.share({ title: "How Scanny works", url });
        return;
      }
      await navigator.clipboard.writeText(url);
      setMessage("Link copied");
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setMessage("Copy the link from your address bar");
    }
  }

  return (
    <button type="button" className="invite invite-plain" onClick={share} data-testid="button-share">
      <Send aria-hidden="true" />
      <span aria-live="polite">{message}</span>
    </button>
  );
}

export default function LandingPage() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [motionPaused, setMotionPaused] = useState(false);

  return (
    <div
      className="guide-shell"
      data-theme={theme}
      data-testid="site-access-gate"
    >
      <GlimmeringBills theme={theme} paused={motionPaused} />

      <div className="guide">
        <header className="guide-header">
          <div className="guide-brand">Scanny</div>

          <div className="guide-controls">
            <a
              className="guide-icon-btn"
              href={X_URL}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Follow Scanny on X"
              title="Follow Scanny on X"
              data-testid="link-x-header"
            >
              <XIcon />
            </a>
            <button
              type="button"
              className="guide-icon-btn"
              onClick={() => setMotionPaused((prev) => !prev)}
              aria-label={motionPaused ? "Resume motion" : "Pause motion"}
              title={motionPaused ? "Resume motion" : "Pause motion"}
            >
              {motionPaused ? (
                <Play size={16} aria-hidden="true" />
              ) : (
                <Pause size={16} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className="guide-icon-btn"
              onClick={() => setTheme((prev) => (prev === "dark" ? "light" : "dark"))}
              aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
              title={theme === "dark" ? "Light mode" : "Dark mode"}
              data-testid="button-theme-toggle"
            >
              {theme === "dark" ? (
                <Sun size={16} aria-hidden="true" />
              ) : (
                <Moon size={16} aria-hidden="true" />
              )}
            </button>
          </div>
        </header>

        <main>
          <section className="step step-add" aria-labelledby="add-title">
            <div className="step-text">
              <h1 id="add-title">Add Scanny to your group</h1>
              <p>You call coins. Scanny remembers who called what, and how it did.</p>
            </div>
            <div className="step-actions">
              <InviteLinks place="top" />
            </div>
            <Arrow />
            <div className="step-image">
              <GroupPhone />
            </div>
          </section>

          <section className="step step-call" aria-labelledby="call-title">
            <div className="step-text">
              <h2 id="call-title">Call</h2>
              <p>Drop a coin&apos;s address in the chat. Scanny replies with a scan, and your call is on the record.</p>
              <div className="timer">
                <div className="timer-bar" aria-hidden="true">
                  <span />
                  <span />
                </div>
                <div className="timer-labels">
                  <div>
                    <strong>First 15 seconds</strong>
                    Remove it and it won&apos;t count
                  </div>
                  <div className="pl-3">
                    <strong>After that</strong>
                    It counts as your call
                  </div>
                </div>
              </div>
            </div>
            <Arrow />
            <div className="step-image">
              <ScanExample />
            </div>
          </section>

          <PeakPlay />

          <section className="step step-monetized" aria-labelledby="monetized-title">
            <div className="step-text">
              <h2 id="monetized-title">Get monetized</h2>
              <p>Monetized callers can earn rewards for their calls.</p>
              <p className="note">Subject to Review.</p>
            </div>
            <Arrow />
            <div className="step-image">
              <MonetizedCard />
            </div>
          </section>

          <section className="step step-paid" aria-labelledby="paid-title">
            <div className="step-text">
              <h2 id="paid-title">Get paid</h2>
              <p>When you earn rewards, you get a card to show for it.</p>
              <p className="note">Amounts change, and rewards are not guaranteed.</p>
            </div>
            <Arrow />
            <div className="step-image">
              <EarningsCard />
            </div>
          </section>

          <section className="closing" aria-labelledby="closing-title">
            <h2 id="closing-title">Your group&apos;s next call could be on the record</h2>
            <div className="closing-actions">
              <a
                className="invite invite-discord"
                href={DISCORD_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="link-discord-bottom"
              >
                <DiscordIcon />
                Add to Discord
              </a>
              <a
                className="invite invite-telegram"
                href={TELEGRAM_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="link-telegram-bottom"
              >
                <TelegramIcon />
                Add to Telegram
              </a>
              <a
                className="invite invite-x"
                href={X_URL}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="link-x-bottom"
              >
                <XIcon />
                Follow @scannycash
              </a>
              <ShareButton />
            </div>
          </section>
        </main>

        <footer className="guide-footer">
          <p className="note">
            Coins are risky, and a scan can&apos;t catch everything. Nothing here is financial advice.
          </p>
          <a href={X_URL} target="_blank" rel="noopener noreferrer" data-testid="link-x">
            <XIcon />
            @scannycash
          </a>
          <a href="https://github.com/scanny-cash/scanny" target="_blank" rel="noopener noreferrer" data-testid="link-github">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
              <path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.7 5.39-5.26 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z" />
            </svg>
            GitHub
          </a>
        </footer>
      </div>
    </div>
  );
}

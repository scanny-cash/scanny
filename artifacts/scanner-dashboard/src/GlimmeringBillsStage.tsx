import { useEffect, useRef } from "react";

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

const PRISM_COLORS = [
  "#00e5ff", // Pit Viper cyan
  "#38ff9c", // dollar emerald mint
  "#fff05a", // acid yellow
  "#ff6b1a", // Meeseeks orange
  "#ff2e97", // 80s neon magenta
  "#8c52ff", // 90s ultraviolet
];

function createParticles(width: number, height: number): {
  bills: BillParticle[];
  sparkles: Sparkle[];
} {
  const billCount = width < 720 ? 9 : 16;
  const bills: BillParticle[] = [];
  for (let i = 0; i < billCount; i++) {
    // Spread cleanly across the viewport with deterministic-feeling balance
    const col = i % 4;
    const row = Math.floor(i / 4);
    const cellW = width / 4;
    const cellH = height / Math.ceil(billCount / 4);
    bills.push({
      x: (col + 0.15 + Math.random() * 0.7) * cellW,
      y: (row + 0.15 + Math.random() * 0.7) * cellH,
      vx: (Math.random() - 0.5) * 0.22,
      vy: 0.16 + Math.random() * 0.26,
      scale: 0.68 + Math.random() * 0.58,
      rot: (Math.random() - 0.5) * 0.9,
      vrot: (Math.random() - 0.5) * 0.0045,
      flipPhase: Math.random() * Math.PI * 2,
      flipSpeed: 0.008 + Math.random() * 0.011,
      glintPhase: Math.random() * Math.PI * 2,
      hueOffset: i % PRISM_COLORS.length,
    });
  }

  const sparkleCount = width < 720 ? 14 : 26;
  const sparkles: Sparkle[] = [];
  for (let i = 0; i < sparkleCount; i++) {
    sparkles.push({
      x: Math.random() * width,
      y: Math.random() * height,
      phase: Math.random() * Math.PI * 2,
      speed: 0.018 + Math.random() * 0.022,
      size: 2.5 + Math.random() * 3.5,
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
  const tilt = Math.cos(bill.flipPhase);
  const scaleY = Math.max(0.24, Math.abs(tilt));
  const glint = Math.pow(Math.max(0, Math.sin(bill.glintPhase + time * 0.0014)), 6);

  ctx.save();
  ctx.globalAlpha = theme === "dark" ? 0.56 : 0.48;
  ctx.translate(bill.x, bill.y);
  ctx.rotate(bill.rot);
  ctx.scale(1, scaleY);

  const isDark = theme === "dark";
  const baseFill = isDark ? "rgba(24, 34, 32, 0.72)" : "rgba(222, 246, 232, 0.78)";
  const borderInk = isDark ? "rgba(56, 255, 156, 0.58)" : "rgba(17, 17, 22, 0.44)";
  const shadowInk = isDark ? "rgba(0, 229, 255, 0.22)" : "rgba(17, 17, 22, 0.14)";

  // Crisp hard retro shadow (no blur)
  ctx.fillStyle = shadowInk;
  ctx.fillRect(-w / 2 + 3, -h / 2 + 3, w, h);

  // Bill body
  ctx.fillStyle = baseFill;
  ctx.fillRect(-w / 2, -h / 2, w, h);

  // Diagonal 80s/90s Pit Viper holographic prism sheen across bill
  const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  const c1 = PRISM_COLORS[bill.hueOffset % PRISM_COLORS.length];
  const c2 = PRISM_COLORS[(bill.hueOffset + 2) % PRISM_COLORS.length];
  const c3 = PRISM_COLORS[(bill.hueOffset + 4) % PRISM_COLORS.length];
  const sheenAlpha = isDark ? 0.16 + glint * 0.44 : 0.14 + glint * 0.36;
  ctx.save();
  ctx.globalAlpha = sheenAlpha;
  grad.addColorStop(0, c1);
  grad.addColorStop(0.5, c2);
  grad.addColorStop(1, c3);
  ctx.fillStyle = grad;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.restore();

  // Outer + inner currency frame
  ctx.strokeStyle = borderInk;
  ctx.lineWidth = 1.4;
  ctx.strokeRect(-w / 2, -h / 2, w, h);
  ctx.strokeRect(-w / 2 + 4, -h / 2 + 4, w - 8, h - 8);

  // Center oval medallion + $ glyph
  ctx.beginPath();
  ctx.ellipse(0, 0, w * 0.16, h * 0.34, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = isDark ? "#38ff9c" : "#0b5c38";
  ctx.font = `700 ${Math.round(13 * bill.scale)}px "IBM Plex Mono", monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("$", 0, 1);

  // Corner denomination marks
  ctx.font = `700 ${Math.max(6, Math.round(6.5 * bill.scale))}px "IBM Plex Mono", monospace`;
  ctx.fillStyle = isDark ? "rgba(246, 245, 238, 0.55)" : "rgba(17, 17, 22, 0.55)";
  ctx.fillText("100", -w / 2 + 12, -h / 2 + 9);
  ctx.fillText("100", w / 2 - 12, h / 2 - 8);

  // Specular glint flash bar when bill catches the light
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

function drawSparkle(
  ctx: CanvasRenderingContext2D,
  sp: Sparkle,
  theme: "dark" | "light",
) {
  const pulse = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(sp.phase), 3);
  const r = sp.size * (0.65 + pulse * 0.65);

  ctx.save();
  ctx.translate(sp.x, sp.y);
  ctx.globalAlpha = theme === "dark" ? pulse * 0.72 : pulse * 0.5;
  ctx.fillStyle = PRISM_COLORS[sp.colorIndex];

  // Crisp 4-point chrome glint star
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

export default function GlimmeringBillsStage({
  theme,
  paused,
}: {
  theme: "dark" | "light";
  paused: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const shouldAnimate = !paused && !reduceMotion;

    // Render at slightly chunky retro pixel density (like MintMark's pixelated WebGL stage)
    const pixelScale = 0.75;
    let width = Math.max(320, Math.floor(window.innerWidth * pixelScale));
    let height = Math.max(320, Math.floor(window.innerHeight * pixelScale));
    canvas.width = width;
    canvas.height = height;

    let { bills, sparkles } = createParticles(width, height);
    let rafId = 0;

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

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 h-full w-full"
      style={{ imageRendering: "pixelated" }}
    />
  );
}

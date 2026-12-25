/**
 * GlimmeringBillsStage — Portable Animated Background (HTML5 Canvas 2D)
 * =====================================================================
 * Zero-dependency falling holographic $100 bills + twinkling 4-point sparkles.
 * No Three.js, WebGL, Tailwind, or external images required — just React + Canvas 2D.
 *
 * QUICK USE IN ANY REACT APP:
 *   import GlimmeringBillsStage from "./GlimmeringBillsStage";
 *
 *   // Drop it inside a relatively-positioned page shell (make sure page content has z-index >= 1)
 *   <GlimmeringBillsStage theme="dark" />
 *   <GlimmeringBillsStage theme="light" paused={isPaused} />
 *
 * PORTING TO VANILLA JS / ANOTHER FRAMEWORK:
 *   Everything outside the React component at the bottom (`createParticles`, `drawBill`,
 *   `drawSparkle`, and the `requestAnimationFrame` loop inside `useEffect`) is pure
 *   browser Canvas 2D code and can be copied straight into a plain `<script>` tag.
 *
 * MAIN KNOBS TO TWEAK:
 *   - `PRISM_COLORS`     -> Rainbow/holographic sheen + sparkle color palette
 *   - `createParticles`  -> Bill & sparkle counts (mobile vs desktop), fall speed, size, tumble speed
 *   - `drawBill`         -> Bill geometry (68x32), dark/light colors, opacity, "$" / "100" text, shine sweep
 *   - `drawSparkle`      -> Sparkle twinkle curve and 4-point star shape
 *   - `pixelScale`       -> Lower = chunkier retro pixel look (0.75 default; set 1 for crisp native res)
 */

import { useEffect, useRef, type CSSProperties } from "react";

/* ============================================================================
 * 1. TYPES & PALETTE
 * ========================================================================== */

/** State for a single falling, tumbling, holographic bill. */
interface BillParticle {
  x: number; // Horizontal position in canvas pixels
  y: number; // Vertical position in canvas pixels
  vx: number; // Horizontal drift speed (px/frame; slight left/right sway)
  vy: number; // Downward fall speed (px/frame)
  scale: number; // Size multiplier relative to base 68x32 bill size
  rot: number; // Current 2D rotation angle in radians
  vrot: number; // Angular spin speed (radians/frame)
  flipPhase: number; // Drives fake 3D vertical tumble via cos(flipPhase)
  flipSpeed: number; // How fast the bill tumbles/flips end-over-end
  glintPhase: number; // Phase offset so bills flash their specular sheen at different times
  hueOffset: number; // Starting index in PRISM_COLORS for this bill's diagonal gradient
}

/** State for a single stationary twinkling background star/sparkle. */
interface Sparkle {
  x: number; // Horizontal position in canvas pixels
  y: number; // Vertical position in canvas pixels
  phase: number; // Current twinkle phase in radians
  speed: number; // How fast the sparkle pulses in/out
  size: number; // Base star radius in canvas pixels
  colorIndex: number; // Color index into PRISM_COLORS
}

/**
 * Holographic 80s/90s prism palette shared by bill gradients and background sparkles.
 * Swap these hex values to re-theme the entire animation.
 */
const PRISM_COLORS = [
  "#00e5ff", // Pit Viper cyan
  "#38ff9c", // Dollar emerald mint
  "#fff05a", // Acid yellow
  "#ff6b1a", // Neon orange
  "#ff2e97", // 80s neon magenta
  "#8c52ff", // 90s ultraviolet
];

/* ============================================================================
 * 2. PARTICLE SPAWNING (COUNTS, POSITIONS & SPEEDS)
 * ========================================================================== */

/**
 * Generates the initial bills and sparkles sized to the current canvas dimensions.
 * Bills are spawned in a jittered 4-column grid instead of pure random (x, y)
 * so the screen starts evenly balanced with no awkward clumps or empty corners.
 */
function createParticles(width: number, height: number): {
  bills: BillParticle[];
  sparkles: Sparkle[];
} {
  // Density: fewer particles on narrow/mobile viewports to keep visuals clean & fast
  const billCount = width < 720 ? 9 : 16;
  const bills: BillParticle[] = [];

  for (let i = 0; i < billCount; i++) {
    const col = i % 4;
    const row = Math.floor(i / 4);
    const cellW = width / 4;
    const cellH = height / Math.ceil(billCount / 4);

    bills.push({
      // Place inside this grid cell with 15%..85% random jitter
      x: (col + 0.15 + Math.random() * 0.7) * cellW,
      y: (row + 0.15 + Math.random() * 0.7) * cellH,
      // Gentle sideways drift (-0.10 to +0.10 px/frame)
      vx: (Math.random() - 0.5) * 0.2,
      // Steady downward fall (0.18 to 0.44 px/frame)
      vy: 0.18 + Math.random() * 0.26,
      // Depth variety via size (0.68x to 1.22x)
      scale: 0.68 + Math.random() * 0.54,
      // Starting tilt angle + slow spin
      rot: (Math.random() - 0.5) * 0.85,
      vrot: (Math.random() - 0.5) * 0.004,
      // Fake-3D tumble phase & speed
      flipPhase: Math.random() * Math.PI * 2,
      flipSpeed: 0.008 + Math.random() * 0.011,
      // Offset the periodic foil glint flash so bills don't shine in sync
      glintPhase: Math.random() * Math.PI * 2,
      hueOffset: i % PRISM_COLORS.length,
    });
  }

  // Stationary twinkling sparkles scattered randomly across the viewport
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

/* ============================================================================
 * 3. DRAWING ROUTINES (BILLS & SPARKLES)
 * ========================================================================== */

/**
 * Renders one stylized $100 bill onto the 2D canvas:
 *   1) Hard retro drop shadow
 *   2) Tinted paper body + diagonal 3-color holographic prism sheen
 *   3) Double currency border, center oval medallion, "$" and corner "100" labels
 *   4) Periodic diagonal white specular glint sweep when catching the "light"
 */
function drawBill(
  ctx: CanvasRenderingContext2D,
  bill: BillParticle,
  theme: "dark" | "light",
  time: number,
) {
  // Base bill aspect ratio (roughly US currency ~2.1:1) scaled per particle
  const w = 68 * bill.scale;
  const h = 32 * bill.scale;

  // Fake 3D tumble: squashes vertical height between 24% and 100% as the bill "flips"
  const scaleY = Math.max(0.24, Math.abs(Math.cos(bill.flipPhase)));

  // Periodic bright flash: raising sin() to the 6th power keeps it low most of the time
  // and spikes sharply when the bill hits its "glint" angle
  const glint = Math.pow(Math.max(0, Math.sin(bill.glintPhase + time * 0.0014)), 6);

  ctx.save();
  // Master bill opacity (subtle enough to sit behind foreground copy without clashing)
  ctx.globalAlpha = theme === "dark" ? 0.48 : 0.42;
  ctx.translate(bill.x, bill.y);
  ctx.rotate(bill.rot);
  ctx.scale(1, scaleY);

  // Theme-aware ink & paper colors
  const isDark = theme === "dark";
  const baseFill = isDark ? "rgba(20, 32, 29, 0.78)" : "rgba(218, 245, 228, 0.82)";
  const borderInk = isDark ? "rgba(56, 255, 156, 0.56)" : "rgba(17, 17, 22, 0.42)";
  const shadowInk = isDark ? "rgba(0, 229, 255, 0.18)" : "rgba(17, 17, 22, 0.12)";

  // 1) Crisp hard offset shadow (no blur — faster to render and keeps the retro feel)
  ctx.fillStyle = shadowInk;
  ctx.fillRect(-w / 2 + 3, -h / 2 + 3, w, h);

  // 2) Bill paper base fill
  ctx.fillStyle = baseFill;
  ctx.fillRect(-w / 2, -h / 2, w, h);

  // 3) Diagonal holographic prism gradient overlay (brightens during a glint spike)
  const grad = ctx.createLinearGradient(-w / 2, -h / 2, w / 2, h / 2);
  grad.addColorStop(0, PRISM_COLORS[bill.hueOffset % PRISM_COLORS.length]!);
  grad.addColorStop(0.5, PRISM_COLORS[(bill.hueOffset + 2) % PRISM_COLORS.length]!);
  grad.addColorStop(1, PRISM_COLORS[(bill.hueOffset + 4) % PRISM_COLORS.length]!);
  ctx.save();
  ctx.globalAlpha = (isDark ? 0.16 + glint * 0.42 : 0.14 + glint * 0.34) * ctx.globalAlpha;
  ctx.fillStyle = grad;
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.restore();

  // 4) Outer + inner currency border rectangles
  ctx.strokeStyle = borderInk;
  ctx.lineWidth = 1.4;
  ctx.strokeRect(-w / 2, -h / 2, w, h);
  ctx.strokeRect(-w / 2 + 4, -h / 2 + 4, w - 8, h - 8);

  // 5) Center oval medallion + "$" symbol (falls back to system monospace if IBM Plex Mono isn't loaded)
  ctx.beginPath();
  ctx.ellipse(0, 0, w * 0.16, h * 0.34, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = isDark ? "#38ff9c" : "#0b5c38";
  ctx.font = `700 ${Math.round(13 * bill.scale)}px "IBM Plex Mono", monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("$", 0, 1);

  // 6) Top-left and bottom-right "100" denomination marks
  ctx.font = `700 ${Math.max(6, Math.round(6.5 * bill.scale))}px "IBM Plex Mono", monospace`;
  ctx.fillStyle = isDark ? "rgba(244, 243, 236, 0.55)" : "rgba(17, 17, 22, 0.52)";
  ctx.fillText("100", -w / 2 + 12, -h / 2 + 9);
  ctx.fillText("100", w / 2 - 12, h / 2 - 8);

  // 7) Specular shine bar: diagonal white streak clipped inside the bill when glint peaks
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

/**
 * Renders one 4-point chrome glint star that smoothly pulses in size and opacity.
 */
function drawSparkle(ctx: CanvasRenderingContext2D, sp: Sparkle, theme: "dark" | "light") {
  // Cubic pulse curve keeps stars dim between bright twinkles
  const pulse = 0.25 + 0.75 * Math.pow(0.5 + 0.5 * Math.sin(sp.phase), 3);
  const r = sp.size * (0.65 + pulse * 0.65);

  ctx.save();
  ctx.translate(sp.x, sp.y);
  ctx.globalAlpha = theme === "dark" ? pulse * 0.62 : pulse * 0.42;
  ctx.fillStyle = PRISM_COLORS[sp.colorIndex]!;

  // 8-vertex 4-point star polygon (long tips at 1.6r, pinched inner corners at 0.35r)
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

/* ============================================================================
 * 4. REACT COMPONENT & ANIMATION LOOP
 * ========================================================================== */

export interface GlimmeringBillsStageProps {
  /** Adjusts bill ink/paper colors and alpha for dark or light page backgrounds. */
  theme?: "dark" | "light";
  /** Freezes animation on a single static frame when true (also auto-freezes on prefers-reduced-motion). */
  paused?: boolean;
  /** Optional className (e.g. "guide-bills-stage"). Inline styles below handle positioning even without CSS/Tailwind. */
  className?: string;
  /** Optional style overrides merged over the default full-viewport fixed background styles. */
  style?: CSSProperties;
}

/** Default positioning styles so the component works standalone with zero external CSS. */
const DEFAULT_CANVAS_STYLE: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 0,
  width: "100%",
  height: "100%",
  pointerEvents: "none", // Lets clicks/scrolls pass right through to page content
  imageRendering: "pixelated", // Pairs with pixelScale < 1 for the chunky retro edge look
};

export default function GlimmeringBillsStage({
  theme = "dark",
  paused = false,
  className,
  style,
}: GlimmeringBillsStageProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Respect OS-level "Reduce Motion" accessibility setting automatically
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const shouldAnimate = !paused && !reduceMotion;

    // Render internal buffer at 75% resolution, then upscale via CSS `image-rendering: pixelated`
    // for a slightly chunky retro look (and ~44% fewer pixels to draw each frame).
    // Change to `1` (or `window.devicePixelRatio`) if you want crisp high-DPI vectors instead.
    const pixelScale = 0.75;
    let width = Math.max(320, Math.floor(window.innerWidth * pixelScale));
    let height = Math.max(320, Math.floor(window.innerHeight * pixelScale));
    canvas.width = width;
    canvas.height = height;

    let { bills, sparkles } = createParticles(width, height);
    let rafId = 0;

    /** Clears canvas, optionally advances particle physics by 1 frame, then draws sparkles + bills. */
    const renderFrame = (time: number, advance: boolean) => {
      ctx.clearRect(0, 0, width, height);

      // Draw sparkles first so bills float visually on top of them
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

          // Seamless edge wraparound with offscreen padding so bills never pop in/out abruptly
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

    // Re-fit canvas buffer and redistribute particles cleanly when the browser window resizes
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
      // Render one still frame when paused or prefers-reduced-motion is enabled
      renderFrame(0, false);
    } else {
      const tick = (time: number) => {
        renderFrame(time, true);
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }

    // Cleanup listener & animation frame on unmount or prop change
    return () => {
      window.removeEventListener("resize", onResize);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [theme, paused]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className={className}
      style={className ? style : { ...DEFAULT_CANVAS_STYLE, ...style }}
    />
  );
}

import { useEffect, useRef } from "react";
import { THEME_EVENT } from "@/lib/theme";

const LIT = ".card, .sub, .kpi, .bh, .price-item, .stc, .cmode, .cbox, .ptab";

/** The light that follows the pointer over a card: sets --mx / --my (read by src/styles/cyber.css) on the surface under it. Renders nothing. */
export function PointerLight() {
  useEffect(() => {
    if (!window.matchMedia("(hover: hover)").matches) return;
    let frame = 0;
    let last: HTMLElement | null = null;
    const clear = () => { last?.style.removeProperty("--mx"); last?.style.removeProperty("--my"); last = null; };
    const move = (event: PointerEvent) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const hit = event.target instanceof Element ? event.target.closest<HTMLElement>(LIT) : null;
        if (hit !== last) clear();
        if (!hit) return;
        const box = hit.getBoundingClientRect();
        hit.style.setProperty("--mx", `${event.clientX - box.left}px`);
        hit.style.setProperty("--my", `${event.clientY - box.top}px`);
        last = hit;
      });
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => { window.removeEventListener("pointermove", move); cancelAnimationFrame(frame); clear(); };
  }, []);
  return null;
}

const GLYPHS = "01<>/#$%&*+=ABCDEF";

/** Falling code behind the sign-in card. Decoration only: it stays still for people who ask for less motion. */
export function CodeRain() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const style = getComputedStyle(document.documentElement);
    let colors: string[] = [];
    // Read again when the look changes (light / dark), so the falling code keeps the page's colours.
    const paint = () => { colors = [style.getPropertyValue("--acc").trim(), style.getPropertyValue("--acc2").trim(), style.getPropertyValue("--hot").trim()]; };
    paint();
    window.addEventListener(THEME_EVENT, paint);
    const size = 16;
    let drops: number[] = [];
    const fit = () => {
      // One canvas pixel per CSS pixel: the glyphs are soft on purpose, and a sharp phone screen would otherwise repaint 6x the pixels on every tick.
      const ratio = 1;
      canvas.width = canvas.clientWidth * ratio;
      canvas.height = canvas.clientHeight * ratio;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      drops = Array.from({ length: Math.ceil(canvas.clientWidth / size) }, () => Math.random() * -40);
    };
    fit();
    let timer = 0;
    const draw = () => {
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "rgba(0,0,0,0.09)";
      ctx.fillRect(0, 0, canvas.clientWidth, canvas.clientHeight);
      ctx.globalCompositeOperation = "source-over";
      ctx.font = `${size - 3}px ui-monospace, monospace`;
      drops.forEach((row, column) => {
        ctx.fillStyle = colors[column % colors.length] ?? "";
        ctx.fillText(GLYPHS.charAt(Math.floor(Math.random() * GLYPHS.length)), column * size, row * size);
        drops[column] = row * size > canvas.clientHeight && Math.random() > 0.975 ? 0 : row + 1;
      });
    };
    if (still) { for (let i = 0; i < 60; i++) draw(); } else timer = window.setInterval(() => { if (!document.hidden) draw(); }, 80);
    window.addEventListener("resize", fit);
    return () => { window.clearInterval(timer); window.removeEventListener("resize", fit); window.removeEventListener(THEME_EVENT, paint); };
  }, []);
  return <canvas ref={ref} className="login-fx" aria-hidden="true" />;
}

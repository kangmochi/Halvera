"use client";

import { useEffect, useRef, useState } from "react";

interface Dot {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly opacity: number;
}

interface DotMatrixWordmarkProps {
  readonly text?: string;
}

function seededUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Renders the giant editorial dot-matrix SVG wordmark ("HALVERA") at the footer,
 * using a print-raster technique (9-row grid, 3x3 coverage threshold,
 * deterministic micro-jitter, nonlinear vertical opacity fade).
 */
export function DotMatrixWordmark({ text = "HALVERA" }: DotMatrixWordmarkProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [matrix, setMatrix] = useState<{
    width: number;
    height: number;
    dots: readonly Dot[];
  } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    if (reducedMotion || typeof IntersectionObserver === "undefined") {
      setVisible(true);
    } else {
      const io = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            setVisible(true);
            io.disconnect();
          }
        },
        { threshold: 0.1 }
      );
      io.observe(el);
      return () => io.disconnect();
    }
  }, []);

  useEffect(() => {
    if (!visible || matrix) return;

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return;

    const fontSpec = "700 132px Arial, Helvetica, sans-serif";
    ctx.font = fontSpec;
    const measured = ctx.measureText(text);
    const padX = 24;
    const capHeight = 136;
    const cw = Math.ceil(measured.width + padX * 2);
    const ch = 168;
    canvas.width = cw;
    canvas.height = ch;

    ctx.clearRect(0, 0, cw, ch);
    ctx.fillStyle = "#ffffff";
    ctx.font = fontSpec;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(text, padX, capHeight);

    const img = ctx.getImageData(0, 0, cw, ch).data;

    // Locate vertical ink bounds to map the 7-row dot raster tightly across letter height
    let minY = ch;
    let maxY = 0;
    let minX = cw;
    let maxX = 0;
    for (let y = 0; y < ch; y += 1) {
      for (let x = 0; x < cw; x += 1) {
        const alpha = img[(y * cw + x) * 4 + 3] ?? 0;
        if (alpha > 40) {
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
        }
      }
    }
    if (maxY <= minY || maxX <= minX) return;

    const rows = 9;
    const spanY = maxY - minY;
    const stepY = spanY / (rows - 1);
    const stepX = stepY * 0.92;
    const baseRadius = stepY * 0.34;
    const cols = Math.floor((maxX - minX) / stepX) + 1;

    const dots: Dot[] = [];
    for (let r = 0; r < rows; r += 1) {
      const cyBase = minY + r * stepY;
      const verticalFrac = rows > 1 ? r / (rows - 1) : 0;
      const opacity = Number(
        (0.34 * Math.pow(1 - verticalFrac, 1.45) + 0.045).toFixed(3)
      );

      for (let c = 0; c < cols; c += 1) {
        const cxBase = minX + c * stepX;

        // 3x3 coverage sampling
        let hits = 0;
        for (let sy = -1; sy <= 1; sy += 1) {
          for (let sx = -1; sx <= 1; sx += 1) {
            const px = Math.round(cxBase + sx * (stepX * 0.28));
            const py = Math.round(cyBase + sy * (stepY * 0.28));
            if (px >= 0 && px < cw && py >= 0 && py < ch) {
              const a = img[(py * cw + px) * 4 + 3] ?? 0;
              if (a > 100) hits += 1;
            }
          }
        }
        const coverage = hits / 9;
        if (coverage < 0.38) continue;

        const seed = r * 997 + c * 31 + 17;
        const jx = (seededUnit(seed) - 0.5) * 1.4;
        const jy = (seededUnit(seed + 1) - 0.5) * 1.4;
        const radiusVar = 0.88 + seededUnit(seed + 2) * 0.22;

        dots.push({
          cx: Number((cxBase - minX + baseRadius * 2 + jx).toFixed(2)),
          cy: Number((cyBase - minY + baseRadius * 2 + jy).toFixed(2)),
          r: Number((baseRadius * radiusVar * (0.85 + coverage * 0.15)).toFixed(2)),
          opacity,
        });
      }
    }

    setMatrix({
      width: Math.ceil(maxX - minX + baseRadius * 4),
      height: Math.ceil(spanY + baseRadius * 4),
      dots,
    });
  }, [visible, matrix, text]);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="mx-auto mt-14 w-full max-w-[1120px] select-none overflow-hidden px-4 pb-6"
    >
      {matrix ? (
        <svg
          viewBox={`0 0 ${matrix.width} ${matrix.height}`}
          className="h-auto w-full transition-opacity duration-700"
          style={{ opacity: visible ? 1 : 0 }}
        >
          {matrix.dots.map((dot, idx) => (
            <circle
              key={idx}
              cx={dot.cx}
              cy={dot.cy}
              r={dot.r}
              fill="#ffffff"
              fillOpacity={dot.opacity}
            />
          ))}
        </svg>
      ) : (
        <div className="h-24 w-full" />
      )}
    </div>
  );
}

"use client";

import { useEffect } from "react";

interface AmbientBackdropProps {
  /** Enable subtle 3D tilt on `[data-tilt]` panels (landing showcase). */
  readonly enableTilt?: boolean;
}

/**
 * Renders the 3 fixed atmospheric monochrome layers (Lightfield, Gridfield, Film Grain)
 * and wires pointer-following `--mx`/`--my` liquid-glass spotlights + optional subtle tilt
 * + IntersectionObserver scroll reveals for `.reveal` elements.
 */
export function AmbientBackdrop({ enableTilt = false }: AmbientBackdropProps) {
  useEffect(() => {
    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;
    const finePointer = window.matchMedia("(pointer: fine)").matches;

    // 1. Scroll reveal observer
    const revealEls = Array.from(document.querySelectorAll<HTMLElement>(".reveal"));
    let observer: IntersectionObserver | null = null;
    if (reducedMotion || typeof IntersectionObserver === "undefined") {
      for (const el of revealEls) el.classList.add("is-visible");
    } else if (revealEls.length > 0) {
      observer = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (entry.isIntersecting) {
              entry.target.classList.add("is-visible");
              observer?.unobserve(entry.target);
            }
          }
        },
        { threshold: 0.12, rootMargin: "0px 0px -40px 0px" }
      );
      for (const el of revealEls) observer.observe(el);
    }

    if (reducedMotion || !finePointer) {
      return () => {
        observer?.disconnect();
      };
    }

    // 2. rAF Pointer Spotlight on all .glass panels
    let rafId: number | null = null;
    let lastX = -9999;
    let lastY = -9999;

    const updateSpotlights = () => {
      rafId = null;
      const panels = document.querySelectorAll<HTMLElement>(".glass");
      for (let i = 0; i < panels.length; i += 1) {
        const el = panels[i]!;
        const rect = el.getBoundingClientRect();
        if (
          rect.bottom < -120 ||
          rect.top > window.innerHeight + 120
        ) {
          continue;
        }
        el.style.setProperty("--mx", `${(lastX - rect.left).toFixed(1)}px`);
        el.style.setProperty("--my", `${(lastY - rect.top).toFixed(1)}px`);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      lastX = e.clientX;
      lastY = e.clientY;
      if (rafId === null) {
        rafId = window.requestAnimationFrame(updateSpotlights);
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });

    // 3. Optional subtle 3D tilt (max +-3.6deg X, +-4.4deg Y) on [data-tilt]
    const cleanups: Array<() => void> = [];
    if (enableTilt) {
      const tiltEls = Array.from(
        document.querySelectorAll<HTMLElement>("[data-tilt]")
      );
      for (const el of tiltEls) {
        const handleMove = (e: PointerEvent) => {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return;
          const nx = (e.clientX - rect.left) / rect.width - 0.5;
          const ny = (e.clientY - rect.top) / rect.height - 0.5;
          const rx = (-ny * 7.2).toFixed(2);
          const ry = (nx * 8.8).toFixed(2);
          el.style.transform = `perspective(1200px) rotateX(${rx}deg) rotateY(${ry}deg)`;
        };
        const handleLeave = () => {
          el.style.transform = "";
        };
        el.addEventListener("pointermove", handleMove, { passive: true });
        el.addEventListener("pointerleave", handleLeave, { passive: true });
        cleanups.push(() => {
          el.removeEventListener("pointermove", handleMove);
          el.removeEventListener("pointerleave", handleLeave);
          el.style.transform = "";
        });
      }
    }

    return () => {
      observer?.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      for (const fn of cleanups) fn();
    };
  }, [enableTilt]);

  return (
    <>
      <div className="lightfield" aria-hidden="true">
        <div className="blob b1" />
        <div className="blob b2" />
        <div className="blob b3" />
        <div className="blob b4" />
      </div>
      <div className="gridfield" aria-hidden="true" />
      <div className="filmgrain" aria-hidden="true" />
    </>
  );
}

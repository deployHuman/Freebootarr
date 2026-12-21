"use client";

import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { formatGenreWeight, GENRE_NEUTRAL_WEIGHT, type GenreWeightBounds } from "../../lib/taste";
import styles from "./taste.module.css";

/**
 * The dial's own gain scale. The server stores genre weights as relative
 * multipliers (its ceiling is 100), but a linear dial over that range would
 * park the defaults — 5 to 6 — at almost zero. The dial covers the useful
 * range; the numeric control beside it takes exact and higher values.
 */
const DIAL_MAX = 10;
const DIAL_STEP = 0.5;
const PAGE_STEP = 2;
/** Pixels of vertical drag for the full dial range, before Shift fine-tuning. */
const DRAG_RANGE_PX = 200;

const VIEWBOX = 120;
const CENTER = VIEWBOX / 2;
const ARC_RADIUS = 46;
const CIRCUMFERENCE = 2 * Math.PI * ARC_RADIUS;
const ARC_SWEEP = 0.75;
const ARC_LENGTH = CIRCUMFERENCE * ARC_SWEEP;
/** The circle starts at 3 o'clock; 135° puts the arc start at 7:30, gap at the bottom. */
const ARC_ROTATION = 135;
const ARC_START_TOP = 225;
const TICK_INTERVALS = 10;

interface DialTick {
  readonly major: boolean;
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

function tickPoint(angleFromTop: number, radius: number): { x: number; y: number } {
  const radians = (angleFromTop * Math.PI) / 180;
  return {
    x: CENTER + Math.sin(radians) * radius,
    y: CENTER - Math.cos(radians) * radius,
  };
}

const DIAL_TICKS: readonly DialTick[] = Array.from({ length: TICK_INTERVALS + 1 }, (_, index) => {
  const angle = ARC_START_TOP + (270 * index) / TICK_INTERVALS;
  const major = index % 5 === 0;
  const inner = tickPoint(angle, major ? 53.5 : 56.5);
  const outer = tickPoint(angle, 60);
  return { major, x1: inner.x, y1: inner.y, x2: outer.x, y2: outer.y };
});

function snapGain(value: number, dialMin: number, dialMax: number): number {
  const clamped = Math.min(dialMax, Math.max(dialMin, value));
  const steps = Math.round((clamped - dialMin) / DIAL_STEP);
  const snapped = dialMin + steps * DIAL_STEP;
  return Math.min(dialMax, Math.max(dialMin, Math.round(snapped * 100) / 100));
}

export function GenreKnob({
  genre,
  weight,
  origin,
  bounds,
  disabled,
  onWeight,
  onRemove,
}: {
  genre: string;
  weight: number;
  origin: "default" | "extra";
  bounds: GenreWeightBounds;
  disabled: boolean;
  onWeight: (genre: string, text: string) => void;
  onRemove: (genre: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const dialRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; startY: number; startValue: number } | null>(null);

  const dialMin = bounds.min;
  const dialMax = bounds.max <= DIAL_MAX ? bounds.max : Math.max(DIAL_MAX, bounds.min + 1);
  const dialSpan = dialMax - dialMin;
  const dialValue = Math.min(dialMax, Math.max(dialMin, Number.isFinite(weight) ? weight : dialMin));
  const fraction = dialSpan <= 0 ? 0 : (dialValue - dialMin) / dialSpan;
  const litLength = ARC_LENGTH * fraction;
  const overRange = Number.isFinite(weight) && weight > dialMax;
  const muted = weight <= 0;
  const numberText = Number.isFinite(weight) ? String(weight) : "0";
  const valueText = overRange ? `${numberText} times, above dial range` : `${numberText} times`;

  function commit(value: number): void {
    if (disabled) return;
    const next = snapGain(value, dialMin, dialMax);
    if (next === dialValue) return;
    onWeight(genre, String(next));
  }

  const stepByRef = useRef<(direction: number) => void>(() => {});
  stepByRef.current = (direction: number) => {
    if (disabled) return;
    commit(dialValue + direction * DIAL_STEP);
  };

  useEffect(() => {
    const node = dialRef.current;
    if (node === null) return;
    const onWheel = (event: WheelEvent): void => {
      if (disabled) return;
      event.preventDefault();
      stepByRef.current(event.deltaY < 0 ? 1 : -1);
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [disabled]);

  function pointerDown(event: PointerEvent<HTMLDivElement>): void {
    if (disabled || event.button !== 0) return;
    const target = event.currentTarget;
    if (typeof target.setPointerCapture === "function") {
      try {
        target.setPointerCapture(event.pointerId);
      } catch {
        // jsdom and some browsers can refuse capture; dragging still works without it.
      }
    }
    drag.current = { pointerId: event.pointerId, startY: event.clientY, startValue: dialValue };
    inputRef.current?.focus({ preventScroll: true });
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>): void {
    const active = drag.current;
    if (active === null || active.pointerId !== event.pointerId || disabled) return;
    const fine = event.shiftKey ? 4 : 1;
    const delta = (active.startY - event.clientY) / (DRAG_RANGE_PX * fine);
    commit(active.startValue + delta * dialSpan);
  }

  function pointerEnd(event: PointerEvent<HTMLDivElement>): void {
    const active = drag.current;
    if (active === null || active.pointerId !== event.pointerId) return;
    drag.current = null;
    if (
      typeof event.currentTarget.hasPointerCapture === "function" &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function keyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key !== "PageUp" && event.key !== "PageDown") return;
    event.preventDefault();
    commit(dialValue + (event.key === "PageUp" ? PAGE_STEP : -PAGE_STEP));
  }

  return (
    <div
      className={styles.knob}
      data-muted={muted ? "true" : undefined}
      data-disabled={disabled ? "true" : undefined}
    >
      <button
        type="button"
        className={styles.knobRemove}
        aria-label={`Remove ${genre}`}
        title={`Remove ${genre}`}
        onClick={() => onRemove(genre)}
        disabled={disabled}
      >
        <span aria-hidden="true">×</span>
      </button>
      <div
        ref={dialRef}
        className={styles.knobDial}
        onPointerDown={pointerDown}
        onPointerMove={pointerMove}
        onPointerUp={pointerEnd}
        onPointerCancel={pointerEnd}
        onDoubleClick={() => commit(GENRE_NEUTRAL_WEIGHT)}
      >
        <svg className={styles.knobSvg} viewBox={`0 0 ${VIEWBOX} ${VIEWBOX}`} aria-hidden="true" focusable="false">
          {DIAL_TICKS.map((tick) => (
            <line
              key={`${tick.x1}-${tick.y1}-${tick.x2}-${tick.y2}`}
              className={tick.major ? `${styles.scaleTick} ${styles.scaleTickMajor}` : styles.scaleTick}
              x1={tick.x1}
              y1={tick.y1}
              x2={tick.x2}
              y2={tick.y2}
            />
          ))}
          <circle
            className={styles.arcTrack}
            cx={CENTER}
            cy={CENTER}
            r={ARC_RADIUS}
            transform={`rotate(${ARC_ROTATION} ${CENTER} ${CENTER})`}
            strokeDasharray={`${ARC_LENGTH} ${CIRCUMFERENCE}`}
          />
          {litLength > 0 && (
            <circle
              className={styles.arcLit}
              cx={CENTER}
              cy={CENTER}
              r={ARC_RADIUS}
              transform={`rotate(${ARC_ROTATION} ${CENTER} ${CENTER})`}
              strokeDasharray={`${litLength} ${CIRCUMFERENCE}`}
            />
          )}
        </svg>
        <div className={styles.knobCap}>
          <span className={genre.length > 13 ? `${styles.knobLabel} ${styles.knobLabelLong}` : styles.knobLabel}>
            {genre}
          </span>
        </div>
        <input
          ref={inputRef}
          type="range"
          className="visually-hidden"
          min={dialMin}
          max={dialMax}
          step={DIAL_STEP}
          value={dialValue}
          disabled={disabled}
          aria-label={`Gain for ${genre}`}
          aria-valuetext={valueText}
          onChange={(event) => commit(Number(event.target.value))}
          onKeyDown={keyDown}
        />
      </div>
      <span
        className={styles.knobReadout}
        title={overRange ? "Above the dial range — use Advanced weights for the exact value." : undefined}
      >
        <strong>{formatGenreWeight(weight)}</strong>
        {origin === "extra" && <span className={styles.knobExtra}>Extra</span>}
      </span>
    </div>
  );
}

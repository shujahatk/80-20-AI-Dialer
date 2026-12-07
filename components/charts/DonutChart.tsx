'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';

export interface DonutDataItem {
  key?: string;
  label: string;
  value: number;
  color: string;
}

export interface DonutChartProps {
  data: DonutDataItem[];
  size?: number;
  thickness?: number;
  centerLabel?: string;
  centerValue?: string | number;
  formatValue?: (val: number) => string;
  onSegmentClick?: (item: DonutDataItem) => void;
  ariaLabel?: string;
  className?: string;
  legend?: boolean;
  emptyMessage?: string;
}

/**
 * Responsive native SVG Donut Chart for RM AI Dialer.
 * Uses ResizeObserver on its parent container to dynamically size the SVG
 * and automatically switch between stacked and side-by-side legend layouts
 * so charts and legends never overlap or overflow their card.
 */
export const DonutChart: React.FC<DonutChartProps> = ({
  data = [],
  size = 160,
  thickness = 16,
  centerLabel = 'Total',
  centerValue,
  formatValue = (v) => v.toLocaleString(),
  onSegmentClick,
  ariaLabel = 'Distribution chart',
  className = '',
  legend = true,
  emptyMessage = 'No data yet',
}) => {
  const [ready, setReady] = useState(false);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(0);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setContainerWidth(w);
    };

    updateWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = entry.contentRect.width;
          if (w > 0) setContainerWidth(w);
        }
      });
      ro.observe(el);
      return () => ro.disconnect();
    }

    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  const items = useMemo(() => data.filter((d) => Number(d.value) > 0), [data]);
  const total = useMemo(() => items.reduce((sum, d) => sum + Number(d.value), 0), [items]);

  // Only render side-by-side when the card container itself has ample width (>= 360px)
  const isSideBySide = legend && containerWidth >= 360;

  const effectiveSize = useMemo(() => {
    if (containerWidth <= 0) return Math.min(size, 148);
    if (isSideBySide) {
      return Math.max(116, Math.min(size, Math.floor(containerWidth * 0.42)));
    }
    return Math.max(116, Math.min(size, Math.floor(containerWidth - 16)));
  }, [containerWidth, isSideBySide, size]);

  const effectiveThickness = Math.max(12, Math.min(thickness, Math.round(effectiveSize * 0.11)));
  const radius = Math.max(10, (effectiveSize - effectiveThickness) / 2);
  const circumference = 2 * Math.PI * radius;
  const gap = items.length > 1 ? 2.5 : 0;

  const segments = useMemo(() => {
    let cumulative = 0;
    return items.map((d) => {
      const fraction = total > 0 ? Number(d.value) / total : 0;
      const length = Math.max(fraction * circumference - gap, 0.5);
      const offset = -cumulative * circumference;
      cumulative += fraction;
      return { ...d, fraction, length, offset };
    });
  }, [items, total, circumference, gap]);

  const interactive = typeof onSegmentClick === 'function';

  return (
    <div
      ref={containerRef}
      className={`flex w-full min-w-0 max-w-full items-center justify-center gap-4 ${
        isSideBySide ? 'flex-row' : 'flex-col'
      } ${className}`}
    >
      <div
        className="relative shrink-0 max-w-full"
        style={{ width: effectiveSize, height: effectiveSize }}
      >
        <svg
          width={effectiveSize}
          height={effectiveSize}
          viewBox={`0 0 ${effectiveSize} ${effectiveSize}`}
          role="img"
          aria-label={`${ariaLabel}: ${items.map((d) => `${d.label} ${formatValue(Number(d.value))}`).join(', ') || emptyMessage}`}
          className="block max-w-full h-auto -rotate-90 transition-transform"
        >
          {/* Background circle track */}
          <circle
            cx={effectiveSize / 2}
            cy={effectiveSize / 2}
            r={radius}
            fill="none"
            stroke="var(--chart-track, #192E25)"
            strokeWidth={effectiveThickness}
          />
          {segments.map((seg, index) => {
            const isActive = hoverIndex === index;
            const dimmed = hoverIndex !== null && !isActive;
            return (
              <circle
                key={seg.key || seg.label || index}
                cx={effectiveSize / 2}
                cy={effectiveSize / 2}
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth={isActive ? effectiveThickness + 2.5 : effectiveThickness}
                strokeDasharray={ready ? `${seg.length} ${circumference - seg.length}` : `0 ${circumference}`}
                strokeDashoffset={seg.offset}
                opacity={dimmed ? 0.35 : 1}
                style={{
                  cursor: interactive ? 'pointer' : 'default',
                  transition: 'stroke-dasharray 0.5s cubic-bezier(0.22, 1, 0.36, 1), stroke-width 0.2s ease, opacity 0.2s ease',
                }}
                onMouseEnter={() => setHoverIndex(index)}
                onMouseLeave={() => setHoverIndex(null)}
                onClick={interactive ? () => onSegmentClick?.(seg) : undefined}
              />
            );
          })}
        </svg>

        {/* Center hole metrics */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-3 text-center">
          {total > 0 ? (
            <>
              <span className="max-w-full truncate text-lg font-bold leading-none tracking-tight text-on-surface tabular-nums">
                {centerValue ?? formatValue(total)}
              </span>
              <span className="mt-1 max-w-full truncate text-[10.5px] font-medium text-on-surface-muted">
                {centerLabel}
              </span>
            </>
          ) : (
            <span className="max-w-full text-[11px] leading-tight text-on-surface-muted">{emptyMessage}</span>
          )}
        </div>
      </div>

      {/* Interactive Legend */}
      {legend && (
        <ul className="w-full min-w-0 flex-1 space-y-1.5 text-xs">
          {items.length === 0 ? (
            <li className="py-1 text-center text-[11.5px] text-on-surface-muted">{emptyMessage}</li>
          ) : (
            items.map((item, index) => {
              const isActive = hoverIndex === index;
              const percentage = total > 0 ? Math.round((Number(item.value) / total) * 100) : 0;
              return (
                <li key={item.key || item.label || index} className="min-w-0">
                  <button
                    type="button"
                    onClick={interactive ? () => onSegmentClick?.(item) : undefined}
                    onMouseEnter={() => setHoverIndex(index)}
                    onMouseLeave={() => setHoverIndex(null)}
                    className={`flex w-full min-w-0 items-start justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors ${
                      isActive ? 'bg-surface-secondary text-on-surface' : 'text-on-surface-variant hover:bg-surface-secondary/50'
                    } ${interactive ? 'cursor-pointer' : 'cursor-default'}`}
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-2">
                      <span
                        className="mt-1 h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: item.color }}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 break-words text-[12px] font-medium leading-snug">
                        {item.label}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap tabular-nums">
                      <span className="font-semibold text-on-surface">{formatValue(Number(item.value))}</span>
                      <span className="text-[11px] text-on-surface-muted">{percentage}%</span>
                    </div>
                  </button>
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
};

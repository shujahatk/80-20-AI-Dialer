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
 * Lightweight native SVG Donut Chart from MineTech design system.
 * Zero chart libraries, zero bundle overhead, pure SVG with interactive hover and center stats.
 */
export const DonutChart: React.FC<DonutChartProps> = ({
  data = [],
  size = 176,
  thickness = 18,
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
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(id);
  }, []);

  const items = useMemo(() => data.filter((d) => Number(d.value) > 0), [data]);
  const total = useMemo(() => items.reduce((sum, d) => sum + Number(d.value), 0), [items]);

  const radius = (size - thickness) / 2;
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
    <div className={`flex flex-col items-center gap-4 sm:flex-row sm:items-center ${className}`}>
      <div ref={wrapRef} className="relative shrink-0" style={{ width: size, height: size }}>
        <svg
          width={size}
          height={size}
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label={`${ariaLabel}: ${items.map((d) => `${d.label} ${formatValue(Number(d.value))}`).join(', ') || emptyMessage}`}
          className="-rotate-90 transition-transform"
        >
          {/* Background circle track */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--chart-track, #192E25)"
            strokeWidth={thickness}
          />
          {segments.map((seg, index) => {
            const isActive = hoverIndex === index;
            const dimmed = hoverIndex !== null && !isActive;
            return (
              <circle
                key={seg.key || seg.label || index}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={seg.color}
                strokeWidth={isActive ? thickness + 3 : thickness}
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
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          {total > 0 ? (
            <>
              <span className="text-xl font-bold leading-none tracking-tight text-on-surface tabular-nums">
                {centerValue ?? formatValue(total)}
              </span>
              <span className="mt-1 max-w-[6.5rem] truncate text-[11px] font-medium text-on-surface-muted">
                {centerLabel}
              </span>
            </>
          ) : (
            <span className="max-w-[6.5rem] text-[11.5px] text-on-surface-muted">{emptyMessage}</span>
          )}
        </div>
      </div>

      {/* Interactive Legend */}
      {legend && (
        <ul className="w-full flex-1 space-y-1.5 text-xs">
          {items.map((item, index) => {
            const isActive = hoverIndex === index;
            const percentage = total > 0 ? Math.round((Number(item.value) / total) * 100) : 0;
            return (
              <li key={item.key || item.label || index}>
                <button
                  type="button"
                  onClick={interactive ? () => onSegmentClick?.(item) : undefined}
                  onMouseEnter={() => setHoverIndex(index)}
                  onMouseLeave={() => setHoverIndex(null)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors ${
                    isActive ? 'bg-surface-secondary text-on-surface' : 'text-on-surface-variant hover:bg-surface-secondary/50'
                  } ${interactive ? 'cursor-pointer' : 'cursor-default'}`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: item.color }}
                      aria-hidden="true"
                    />
                    <span className="truncate font-medium text-[12px]">{item.label}</span>
                  </div>
                  <div className="flex items-center gap-2 tabular-nums">
                    <span className="text-[11px] text-on-surface-muted">{percentage}%</span>
                    <span className="font-semibold text-on-surface text-[12px]">{formatValue(Number(item.value))}</span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};

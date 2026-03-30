import React, { useEffect, useRef, useState } from 'react';

interface ChartSurfaceProps {
  children: (size: { width: number; height: number }) => React.ReactNode;
  className?: string;
  height: number;
  fallback?: React.ReactNode;
}

export const ChartSurface: React.FC<ChartSurfaceProps> = ({
  children,
  className = '',
  height,
  fallback,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let frameId = 0;

    const updateReadyState = () => {
      cancelAnimationFrame(frameId);
      frameId = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        setSize({
          width: Math.max(0, Math.floor(rect.width)),
          height: Math.max(0, Math.floor(rect.height)),
        });
      });
    };

    updateReadyState();

    if (typeof ResizeObserver === 'undefined') {
      return () => cancelAnimationFrame(frameId);
    }

    const observer = new ResizeObserver(() => {
      updateReadyState();
    });

    observer.observe(el);

    return () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
    };
  }, []);

  const placeholder = fallback ?? <div className="h-full w-full" aria-hidden="true" />;
  const content = size.width > 0 && size.height > 0 ? children(size) : null;

  return (
    <div
      ref={containerRef}
      className={`w-full min-w-0 overflow-hidden ${className}`}
      style={{ height }}
    >
      {content ?? placeholder}
    </div>
  );
};

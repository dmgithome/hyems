import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Company } from '../types';

interface CompanyComboSelectProps {
  companies: Company[];
  value: number;
  disabled?: boolean;
  placeholder: string;
  onChange: (id: number) => void;
}

/** 通用合作伙伴（供应商 / 客户）模糊搜索选择框 */
export const CompanyComboSelect: React.FC<CompanyComboSelectProps> = ({
  companies,
  value,
  disabled,
  placeholder,
  onChange,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);

  const selected = useMemo(() => companies.find((c) => c.id === Number(value)) ?? null, [companies, value]);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return companies;
    return companies.filter((c) => c.name.toLowerCase().includes(q));
  }, [companies, query]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [open]);

  if (disabled) {
    return <input type="text" readOnly disabled value={selected?.name ?? ''} className="ew-input ew-input-readonly" />;
  }

  return (
    <div ref={wrapRef} className="relative">
      <input
        type="text"
        className="ew-input"
        value={open ? query : (selected?.name ?? '')}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={() => {
          setOpen(true);
          setQuery('');
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setOpen(false);
            setQuery('');
          } else if (e.key === 'Enter' && open && filtered.length > 0) {
            e.preventDefault();
            onChange(filtered[0].id);
            setOpen(false);
            setQuery('');
          }
        }}
      />
      {open && (
        <div
          className="absolute left-0 right-0 top-[calc(100%+4px)] z-40 max-h-56 overflow-y-auto rounded-lg border p-1 shadow-xl"
          style={{ background: 'var(--ew-surface)', borderColor: 'var(--ew-outline-soft)' }}
        >
          {filtered.length === 0 ? (
            <div className="px-3 py-2 text-xs" style={{ color: 'var(--ew-text-muted)' }}>未找到匹配单位</div>
          ) : (
            filtered.slice(0, 80).map((c) => (
              <button
                key={c.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(c.id);
                  setOpen(false);
                  setQuery('');
                }}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-[var(--ew-surface-low)]"
                style={{ color: 'var(--ew-text-primary)', fontWeight: c.id === Number(value) ? 600 : 400 }}
              >
                <span className="truncate">{c.name}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { ProductModel } from '../types';
import type { ContractLineDraftInput } from '../shared/schemas/contract';

export interface ContractDraftLineItem extends ContractLineDraftInput {
  client_key: string;
  amount: number;
  delivered_quantity?: number;
  shipped_quantity?: number;
}

interface ContractDraftLinesEditorProps {
  type: 'purchase' | 'sales';
  lines: ContractDraftLineItem[];
  products: ProductModel[];
  productsLoading?: boolean;
  /** 新建草稿模式隐藏无意义的“已入库 / 已出库”列 */
  showExecutedColumn?: boolean;
  onChange: (lines: ContractDraftLineItem[]) => void;
  /** 可选：紧贴明细表尾渲染内联金额汇总区 */
  summaryFooter?: React.ReactNode;
}

const createClientKey = () => `draft-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

const getLineExecutedQuantity = (type: 'purchase' | 'sales', line: ContractDraftLineItem) =>
  type === 'purchase' ? Number(line.delivered_quantity || 0) : Number(line.shipped_quantity || 0);

export const createEmptyDraftLine = (type: 'purchase' | 'sales'): ContractDraftLineItem => ({
  client_key: createClientKey(),
  product_model_id: 0,
  product_name: '',
  quantity: 1,
  unit_price: 0,
  amount: 0,
  delivered_quantity: type === 'purchase' ? 0 : undefined,
  shipped_quantity: type === 'sales' ? 0 : undefined,
});

export const applyValidatedLinePatch = (
  line: ContractDraftLineItem,
  patch: Partial<ContractDraftLineItem>
): ContractDraftLineItem => {
  const next = { ...line, ...patch };
  const quantity = Number(next.quantity || 0);
  const unitPrice = Number(next.unit_price || 0);

  if (!Number.isFinite(quantity) || quantity <= 0) {
    return line;
  }

  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    return line;
  }

  next.quantity = quantity;
  next.unit_price = unitPrice;
  next.amount = Number((quantity * unitPrice).toFixed(2));
  return next;
};

export const toDraftContractLine = (
  type: 'purchase' | 'sales',
  line?: Partial<ContractDraftLineItem> & Partial<{ id: number; product_model_id: number; product_name: string; quantity: number; unit_price: number; amount: number; delivered_quantity: number; shipped_quantity: number }>
): ContractDraftLineItem => ({
  client_key: line?.client_key || createClientKey(),
  id: line?.id,
  product_model_id: Number(line?.product_model_id || 0),
  product_name: line?.product_name || '',
  quantity: Number(line?.quantity || 1),
  unit_price: Number(line?.unit_price || 0),
  amount: Number(line?.amount || 0),
  delivered_quantity: type === 'purchase' ? Number(line?.delivered_quantity || 0) : undefined,
  shipped_quantity: type === 'sales' ? Number(line?.shipped_quantity || 0) : undefined,
});

export const calculateDraftLinesAmount = (lines: ContractDraftLineItem[]) =>
  lines.reduce((sum, line) => sum + (line.product_model_id > 0 ? Number(line.amount || 0) : 0), 0);

const fmtYuan = (n: number) => `¥${Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** 行内产品模糊搜索选择框（按名称 / SKU 实时筛选） */
const ProductComboCell: React.FC<{
  products: ProductModel[];
  productsLoading?: boolean;
  valueId: number;
  fallbackName: string;
  disabled: boolean;
  autoFocus?: boolean;
  onSelect: (product: ProductModel) => void;
}> = ({ products, productsLoading, valueId, fallbackName, disabled, autoFocus, onSelect }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [menuPos, setMenuPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = useMemo(() => products.find((p) => p.id === valueId) ?? null, [products, valueId]);
  const displayLabel = selected
    ? `${selected.model_name}${selected.model_code ? `（${selected.model_code}）` : ''}`
    : fallbackName || '';

  const updatePos = () => {
    const rect = inputRef.current?.getBoundingClientRect();
    if (!rect) return;
    setMenuPos({ top: rect.bottom + 4, left: rect.left, width: Math.max(rect.width, 300) });
  };

  useEffect(() => {
    if (autoFocus && !disabled) {
      inputRef.current?.focus();
    }
  }, [autoFocus, disabled]);

  useEffect(() => {
    if (!open) return;
    updatePos();
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery('');
      }
    };
    const onScrollOrResize = () => updatePos();
    document.addEventListener('mousedown', onDocDown);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return products;
    return products.filter(
      (p) => p.model_name.toLowerCase().includes(q) || (p.model_code || '').toLowerCase().includes(q)
    );
  }, [products, query]);

  if (disabled) {
    return (
      <input
        type="text"
        readOnly
        disabled
        value={displayLabel}
        className="ew-input ew-input-readonly"
      />
    );
  }

  return (
    <div ref={wrapRef} className="relative">
      <input
        ref={inputRef}
        type="text"
        className="ew-input"
        value={open ? query : displayLabel}
        placeholder={productsLoading ? '加载产品中…' : '输入产品名称或 SKU 搜索选择…'}
        autoComplete="off"
        onFocus={() => {
          setOpen(true);
          setQuery('');
          updatePos();
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          if (!open) {
            setOpen(true);
            updatePos();
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setOpen(false);
            setQuery('');
          } else if (e.key === 'Enter' && open && filtered.length > 0) {
            e.preventDefault();
            onSelect(filtered[0]);
            setOpen(false);
            setQuery('');
          }
        }}
      />
      {open && menuPos && (
        <div
          className="fixed z-50 max-h-60 overflow-y-auto rounded-lg border p-1 shadow-xl"
          style={{
            top: menuPos.top,
            left: menuPos.left,
            width: menuPos.width,
            background: 'var(--ew-surface)',
            borderColor: 'var(--ew-outline-soft)',
          }}
        >
          {productsLoading ? (
            <div className="px-3 py-2 text-xs" style={{ color: 'var(--ew-text-muted)' }}>加载产品列表…</div>
          ) : filtered.length === 0 ? (
            <div className="px-3 py-2 text-xs" style={{ color: 'var(--ew-text-muted)' }}>未找到匹配产品</div>
          ) : (
            filtered.slice(0, 60).map((product) => (
              <button
                key={product.id}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onSelect(product);
                  setOpen(false);
                  setQuery('');
                }}
                className="flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-sm transition-colors hover:bg-[var(--ew-surface-low)]"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium" style={{ color: 'var(--ew-text-primary)' }}>{product.model_name}</div>
                  <div className="truncate font-mono text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                    {product.model_code || '—'}{product.unit ? ` · ${product.unit}` : ''}
                  </div>
                </div>
                <span className="shrink-0 font-mono text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                  参考 {fmtYuan(product.standard_price ?? 0)}
                </span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
};

export const ContractDraftLinesEditor: React.FC<ContractDraftLinesEditorProps> = ({
  type,
  lines,
  products,
  productsLoading,
  showExecutedColumn = false,
  onChange,
  summaryFooter,
}) => {
  // 允许数量/单价在录入过程中临时清空或输入小数点，失焦后回正，避免数字框删不掉卡手
  const [rawMap, setRawMap] = useState<Record<string, { qty?: string; price?: string }>>({});
  const [focusKey, setFocusKey] = useState<string | null>(null);

  const validLines = useMemo(() => lines.filter((l) => l.product_model_id > 0 && Number(l.quantity) > 0), [lines]);
  const totalQuantity = useMemo(() => validLines.reduce((sum, line) => sum + Number(line.quantity || 0), 0), [validLines]);

  const handleExistingChange = (lineKey: string, patch: Partial<ContractDraftLineItem>) => {
    onChange(lines.map((line) => {
      if (line.client_key !== lineKey) return line;
      return applyValidatedLinePatch(line, patch);
    }));
  };

  const handleProductSelect = (lineKey: string, product: ProductModel) => {
    setRawMap((prev) => {
      const next = { ...prev };
      if (next[lineKey]) next[lineKey] = { ...next[lineKey], price: undefined };
      return next;
    });
    handleExistingChange(lineKey, {
      product_model_id: product.id,
      product_name: product.model_name,
      unit_price: Number(product.standard_price ?? 0),
    });
  };

  const handleNumberInput = (lineKey: string, field: 'qty' | 'price', raw: string) => {
    setRawMap((prev) => ({ ...prev, [lineKey]: { ...prev[lineKey], [field]: raw } }));
    const trimmed = raw.trim();
    if (trimmed === '' || trimmed === '.' || trimmed.endsWith('.')) return;
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return;
    if (field === 'qty' && num > 0) {
      handleExistingChange(lineKey, { quantity: Math.max(1, Math.round(num)) });
    } else if (field === 'price' && num >= 0) {
      handleExistingChange(lineKey, { unit_price: num });
    }
  };

  const clearRawField = (lineKey: string, field: 'qty' | 'price') => {
    setRawMap((prev) => {
      if (!prev[lineKey]) return prev;
      return { ...prev, [lineKey]: { ...prev[lineKey], [field]: undefined } };
    });
  };

  const handleAddRow = () => {
    const fresh = createEmptyDraftLine(type);
    setFocusKey(fresh.client_key);
    onChange([...lines, fresh]);
  };

  const handleDelete = (lineKey: string) => {
    if (lines.length <= 1) {
      const fresh = createEmptyDraftLine(type);
      setRawMap({});
      onChange([fresh]);
      return;
    }
    onChange(lines.filter((line) => line.client_key !== lineKey));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
          直接在表格中选品、填数量与单价，无需二次点击“新增”；在单价框按 <kbd className="rounded border px-1 py-0.5 font-mono text-[11px]" style={{ borderColor: 'var(--ew-outline-soft)' }}>Enter</kbd> 可快速续行。
        </p>
        <button type="button" onClick={handleAddRow} className="ew-btn-outline ew-btn-sm">
          <Plus size={14} />添加一行
        </button>
      </div>

      <div className="ew-inline-table-shell overflow-visible">
        <div className="overflow-x-auto">
          <table className="ew-table w-full text-sm">
            <thead>
              <tr>
                <th className="w-10 text-center">#</th>
                <th className="min-w-[260px]">产品型号 / SKU <span style={{ color: 'var(--ew-error)' }}>*</span></th>
                <th className="w-28 text-right">数量 <span style={{ color: 'var(--ew-error)' }}>*</span></th>
                {showExecutedColumn && (
                  <th className="w-24 text-right">{type === 'purchase' ? '已入库' : '已出库'}</th>
                )}
                <th className="w-36 text-right">含税单价 (元)</th>
                <th className="w-36 text-right">金额小计</th>
                <th className="w-16 text-center">操作</th>
              </tr>
            </thead>
            <tbody>
              {lines.length === 0 ? (
                <tr>
                  <td colSpan={showExecutedColumn ? 7 : 6} className="px-4 py-6 text-center text-sm" style={{ color: 'var(--ew-text-muted)' }}>
                    暂无明细，点击「添加一行」开始录入。
                  </td>
                </tr>
              ) : (
                lines.map((line, index) => {
                  const executed = getLineExecutedQuantity(type, line);
                  const locked = executed > 0;
                  const productLocked = Boolean(line.id);
                  const raw = rawMap[line.client_key];
                  const qtyText = raw?.qty !== undefined ? raw.qty : String(line.quantity);
                  const priceText = raw?.price !== undefined ? raw.price : (line.product_model_id > 0 || line.unit_price > 0 ? String(line.unit_price) : '');
                  const lineSubtotal = line.product_model_id > 0 ? Number(line.amount || 0) : 0;

                  return (
                    <tr key={line.client_key} className={locked ? 'ew-row-accent-warning' : undefined}>
                      <td className="px-3 py-2.5 text-center text-xs" style={{ color: 'var(--ew-text-muted)' }}>
                        {index + 1}
                      </td>
                      <td className="px-3 py-2.5">
                        <ProductComboCell
                          products={products}
                          productsLoading={productsLoading}
                          valueId={line.product_model_id}
                          fallbackName={line.product_name}
                          disabled={locked || productLocked}
                          autoFocus={focusKey === line.client_key}
                          onSelect={(p) => handleProductSelect(line.client_key, p)}
                        />
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <input
                          type="text"
                          inputMode="numeric"
                          value={qtyText}
                          disabled={locked}
                          placeholder="1"
                          onChange={(e) => handleNumberInput(line.client_key, 'qty', e.target.value)}
                          onBlur={() => clearRawField(line.client_key, 'qty')}
                          className="ew-input text-right font-mono"
                        />
                      </td>
                      {showExecutedColumn && (
                        <td className="px-3 py-2.5 text-right font-mono font-medium" style={{ color: 'var(--ew-text-primary)' }}>
                          {executed}
                        </td>
                      )}
                      <td className="px-3 py-2.5 text-right">
                        <input
                          type="text"
                          inputMode="decimal"
                          value={priceText}
                          disabled={locked}
                          placeholder="0.00"
                          onChange={(e) => handleNumberInput(line.client_key, 'price', e.target.value)}
                          onBlur={() => clearRawField(line.client_key, 'price')}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && !locked) {
                              e.preventDefault();
                              handleAddRow();
                            }
                          }}
                          className="ew-input text-right font-mono"
                        />
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold" style={{ color: 'var(--ew-text-primary)' }}>
                        {fmtYuan(lineSubtotal)}
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <button
                          type="button"
                          onClick={() => handleDelete(line.client_key)}
                          disabled={locked}
                          title={locked ? '已有出入库记录，不能删除' : '删除本行'}
                          className={locked ? 'ew-btn-outline ew-btn-icon-sm opacity-40 cursor-not-allowed' : 'ew-btn-outline ew-btn-icon-sm'}
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* 表尾操作 + 可选内联金额汇总 */}
      <div className="flex flex-col gap-4 border-t pt-4 lg:flex-row lg:items-end lg:justify-between" style={{ borderColor: 'var(--ew-outline-soft)' }}>
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={handleAddRow} className="ew-btn-outline ew-btn-sm">
            <Plus size={14} />添加一行
          </button>
          <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
            有效明细 <strong style={{ color: 'var(--ew-text-primary)' }}>{validLines.length}</strong> 项，合计 <strong className="font-mono" style={{ color: 'var(--ew-text-primary)' }}>{totalQuantity}</strong> 件
          </span>
        </div>
        {summaryFooter}
      </div>
    </div>
  );
};

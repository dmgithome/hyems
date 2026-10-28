import React, { useState, useEffect, useMemo } from 'react';
import { PurchaseContractLine, SalesContractLine, ProductModel, calculateProgress, getProgressColor } from '../types';
import { api } from '../services/api';
import { Modal } from './Modal';
import { Plus, Edit, Trash2, Package, Search, ArrowDownToLine, ArrowUpFromLine, Wand2 } from 'lucide-react';
import { toast } from 'sonner';
import { ConfirmDialog } from './ConfirmDialog';
import { openLabelWindow } from './deviceLabels';
import { parseSerials, useProducts } from './warehouse/common';
import { InboundPlaceFields, OutboundDevicePicker, QuantityOutboundFields, useArrivalInspection } from './warehouse/StockExecFields';

interface ContractLinesTableProps {
  contractId: number;
  type: 'purchase' | 'sales';
  lines: PurchaseContractLine[] | SalesContractLine[];
  onRefresh: () => void;
  auditStatus?: 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'VOID';
}

export const ContractLinesTable: React.FC<ContractLinesTableProps> = ({
  contractId,
  type,
  lines,
  onRefresh,
  auditStatus,
}) => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isEditMode, setIsEditMode] = useState(false);
  const [editLineId, setEditLineId] = useState<number | null>(null);
  const [confirmDeleteLineId, setConfirmDeleteLineId] = useState<number | null>(null);
  const [products, setProducts] = useState<ProductModel[]>([]);
  const [isLoadingProducts, setIsLoadingProducts] = useState(false);

  const [formData, setFormData] = useState({
    product_model_id: 0,
    quantity: 1,
    unit_price: 0,
  });

  // 明细查询/筛选（按“正确进销存”口径：计划行 + 执行结果汇总）
  type LineExecutionFilter = 'ALL' | 'NOT_STARTED' | 'PARTIAL' | 'COMPLETED';
  const [lineSearch, setLineSearch] = useState('');
  const [lineExecFilter, setLineExecFilter] = useState<LineExecutionFilter>('ALL');

  // 执行：采购入库（按明细行）；S5：仓库为主数据，数量物料录入数量
  const [inboundModalOpen, setInboundModalOpen] = useState(false);
  const [activeInboundLine, setActiveInboundLine] = useState<PurchaseContractLine | null>(null);
  const [inboundWarehouseId, setInboundWarehouseId] = useState<number | null>(null);
  const [inboundBinId, setInboundBinId] = useState<number | null>(null);
  const [inboundSerialInput, setInboundSerialInput] = useState('');
  const [inboundQuantity, setInboundQuantity] = useState('');
  const inspectionOn = useArrivalInspection();

  // 执行：销售出库（按明细行）
  const [outboundModalOpen, setOutboundModalOpen] = useState(false);
  const [activeOutboundLine, setActiveOutboundLine] = useState<SalesContractLine | null>(null);
  const [selectedSerials, setSelectedSerials] = useState<string[]>([]);
  const [outboundWarehouseId, setOutboundWarehouseId] = useState<number | null>(null);
  const [outboundBinId, setOutboundBinId] = useState<number | null>(null);
  const [outboundQuantity, setOutboundQuantity] = useState('');

  // 物料管理方式（序列号 / 数量）
  const productList = useProducts();
  const productOf = (productId: number) => productList.find((p) => p.id === productId);
  const isQuantityLine = (line: { product_model_id: number }) => productOf(line.product_model_id)?.track_mode === 'QUANTITY';
  const unitOf = (line: { product_model_id: number }) => (isQuantityLine(line) ? productOf(line.product_model_id)?.unit || '' : '台');
  const isSourceEditFrozen = auditStatus === 'APPROVED' || auditStatus === 'VOID';
  const sourceEditHint = auditStatus === 'APPROVED'
    ? '当前合同已审核通过，请先点击“变更”后再维护合同原始明细。'
    : auditStatus === 'VOID'
      ? '当前合同已作废，禁止继续维护合同原始明细。'
      : '';

  // 加载产品列表
  useEffect(() => {
    if (isModalOpen && products.length === 0) {
      setIsLoadingProducts(true);
      api.getProducts()
        .then(setProducts)
        .catch(() => toast.error('加载产品列表失败'))
        .finally(() => setIsLoadingProducts(false));
    }
  }, [isModalOpen]);

  const openCreate = () => {
    setFormData({ product_model_id: 0, quantity: 1, unit_price: 0 });
    setIsEditMode(false);
    setEditLineId(null);
    setIsModalOpen(true);
  };

  const openEdit = (line: PurchaseContractLine | SalesContractLine) => {
    setFormData({
      product_model_id: line.product_model_id,
      quantity: line.quantity,
      unit_price: line.unit_price,
    });
    setIsEditMode(true);
    setEditLineId(line.id);
    setIsModalOpen(true);
  };

  const handleDelete = (lineId: number) => {
    setConfirmDeleteLineId(lineId);
  };

  const confirmDeleteLine = async () => {
    if (confirmDeleteLineId === null) return;
    try {
      if (type === 'purchase') {
        await api.deletePurchaseContractLine(contractId, confirmDeleteLineId);
      } else {
        await api.deleteSalesContractLine(contractId, confirmDeleteLineId);
      }
      toast.success('删除成功');
      onRefresh();
    } catch (err: any) {
      toast.error(err.message || '删除失败');
      throw err;
    }
  };

  const submitLine = async (mode: 'SAVE' | 'SAVE_AND_OUTBOUND') => {
    if (!formData.product_model_id) {
      toast.error('请选择产品');
      return;
    }
    if (formData.quantity <= 0) {
      toast.error('数量必须大于0');
      return;
    }
    if (formData.unit_price < 0) {
      toast.error('单价不能为负数');
      return;
    }

    const selectedProduct = products.find(p => p.id === formData.product_model_id);
    const payload = {
      ...formData,
      product_name: selectedProduct?.model_name || '',
      amount: formData.quantity * formData.unit_price,
    };

    try {
      if (type === 'purchase') {
        if (isEditMode && editLineId) {
          await api.updatePurchaseContractLine(contractId, editLineId, payload);
        } else {
          await api.createPurchaseContractLine(contractId, payload);
        }
      } else {
        if (isEditMode && editLineId) {
          await api.updateSalesContractLine(contractId, editLineId, payload);
        } else {
          const created: any = await api.createSalesContractLine(contractId, payload);
          if (mode === 'SAVE_AND_OUTBOUND') {
            const newLine: SalesContractLine = {
              id: created.id,
              contract_id: contractId,
              product_model_id: payload.product_model_id,
              product_name: payload.product_name,
              quantity: payload.quantity,
              unit_price: payload.unit_price,
              amount: payload.amount,
              shipped_quantity: 0,
            };
            openOutbound(newLine);
          }
        }
      }
      toast.success(isEditMode ? '更新成功' : '添加成功');
      setIsModalOpen(false);
      onRefresh();
    } catch (err: any) {
      toast.error(err.message || '操作失败');
    }
  };

  // 计算执行进度
  const getExecutedQuantity = (line: PurchaseContractLine | SalesContractLine): number => {
    if (type === 'purchase') {
      return (line as PurchaseContractLine).delivered_quantity || 0;
    }
    return (line as SalesContractLine).shipped_quantity || 0;
  };

  const getRemainingQuantity = (line: PurchaseContractLine | SalesContractLine): number => {
    return Math.max(0, line.quantity - getExecutedQuantity(line));
  };

  // 明细行筛选（名称/执行状态）
  const filteredLines = useMemo(() => {
    const q = lineSearch.trim().toLowerCase();
    return lines.filter(line => {
      if (q && !String(line.product_name || '').toLowerCase().includes(q)) return false;
      if (lineExecFilter !== 'ALL') {
        const executed = getExecutedQuantity(line);
        const remaining = Math.max(0, line.quantity - executed);
        const status: LineExecutionFilter =
          executed === 0 ? 'NOT_STARTED' :
          remaining === 0 ? 'COMPLETED' :
          'PARTIAL';
        if (status !== lineExecFilter) return false;
      }
      return true;
    });
  }, [lines, lineSearch, lineExecFilter]);

  // 采购入库：从合同明细行发起，只补 SN/仓位
  const openInbound = (line: PurchaseContractLine) => {
    setActiveInboundLine(line);
    setInboundBinId(null);
    setInboundSerialInput('');
    setInboundQuantity(String(getRemainingQuantity(line)));
    setInboundModalOpen(true);
  };

  const parseSerialInput = (raw: string): string[] => {
    return raw
      .split(/\r?\n/)
      .flatMap(l => l.split(/[,\s]+/))
      .map(sn => sn.trim())
      .filter(Boolean);
  };

  const handleInboundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeInboundLine) return;
    if (!inboundWarehouseId) {
      toast.error('请选择入库仓库');
      return;
    }
    const remaining = getRemainingQuantity(activeInboundLine);
    const byQuantity = isQuantityLine(activeInboundLine);
    const place = { warehouse_id: inboundWarehouseId, ...(inboundBinId ? { bin_id: inboundBinId } : {}) };

    let unique: string[] = [];
    let qty = 0;
    if (byQuantity) {
      qty = Number(inboundQuantity);
      if (!(qty > 0)) {
        toast.error('请填写入库数量');
        return;
      }
      if (qty > remaining) {
        toast.error(`入库数量超过剩余数量（剩余 ${remaining}）`);
        return;
      }
    } else {
      const sns = parseSerialInput(inboundSerialInput);
      if (sns.length === 0) {
        toast.error('请至少输入一个设备 SN');
        return;
      }
      unique = Array.from(new Set(sns));
      if (unique.length !== sns.length) {
        toast.error('SN 列表中存在重复值，请检查');
        return;
      }
      if (unique.length > remaining) {
        toast.error(`入库数量超过剩余数量（剩余 ${remaining} 台）`);
        return;
      }
    }

    try {
      const res = await api.purchaseContractInbound(contractId, {
        contract_line_id: activeInboundLine.id,
        ...place,
        ...(byQuantity ? { quantity: qty } : { serial_numbers: unique }),
      });
      const text = byQuantity ? `入库成功：${qty}${unitOf(activeInboundLine)}` : `入库成功：${unique.length} 台`;
      const description = res?.inspection ? '已进入待检区，验收后才能出库' : undefined;
      if (byQuantity) toast.success(text, { description });
      else {
        toast.success(text, {
          description,
          duration: 10000,
          action: {
            label: '打印本批标签',
            onClick: () => {
              api.printDeviceLabels({ serial_numbers: unique })
                .then((r) => openLabelWindow(r.html))
                .catch((e: any) => toast.error(e?.message || '生成标签失败'));
            },
          },
        });
      }
      setInboundModalOpen(false);
      setActiveInboundLine(null);
      onRefresh();
    } catch (err: any) {
      toast.error(err?.message || '入库失败');
    }
  };

  // 销售出库：从合同明细行发起，只选择 SN（按型号自动过滤）
  const openOutbound = (line: SalesContractLine) => {
    setActiveOutboundLine(line);
    setSelectedSerials([]);
    setOutboundWarehouseId(null);
    setOutboundBinId(null);
    setOutboundQuantity(String(getRemainingQuantity(line)));
    setOutboundModalOpen(true);
  };

  const handleOutboundSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOutboundLine) return;
    const remaining = getRemainingQuantity(activeOutboundLine);

    if (isQuantityLine(activeOutboundLine)) {
      const qty = Number(outboundQuantity);
      if (!outboundWarehouseId) {
        toast.error('请选择出库仓库');
        return;
      }
      if (!(qty > 0)) {
        toast.error('请填写出库数量');
        return;
      }
      if (qty > remaining) {
        toast.error(`出库数量超过剩余数量（剩余 ${remaining}）`);
        return;
      }
      try {
        await api.salesContractOutbound(contractId, {
          contract_line_id: activeOutboundLine.id,
          quantity: qty,
          warehouse_id: outboundWarehouseId,
          ...(outboundBinId ? { bin_id: outboundBinId } : {}),
        });
        toast.success(`出库成功：${qty}${unitOf(activeOutboundLine)}`);
        setOutboundModalOpen(false);
        setActiveOutboundLine(null);
        onRefresh();
      } catch (err: any) {
        toast.error(err?.message || '出库失败');
      }
      return;
    }

    if (selectedSerials.length === 0) {
      toast.error('请至少选择一个要出库的设备');
      return;
    }
    if (selectedSerials.length > remaining) {
      toast.error(`出库数量超过剩余数量（剩余 ${remaining} 台）`);
      return;
    }

    try {
      await api.salesContractOutbound(contractId, {
        contract_line_id: activeOutboundLine.id,
        serial_numbers: selectedSerials,
      });
      toast.success(`出库成功：${selectedSerials.length} 台`);
      setOutboundModalOpen(false);
      setActiveOutboundLine(null);
      onRefresh();
    } catch (err: any) {
      toast.error(err?.message || '出库失败');
    }
  };

  // 计算总计
  const totalPlanned = filteredLines.reduce((sum, line) => sum + line.quantity, 0);
  const totalExecuted = filteredLines.reduce((sum, line) => sum + getExecutedQuantity(line), 0);
  const totalAmount = filteredLines.reduce((sum, line) => sum + line.amount, 0);

  return (
    <div className="space-y-4">
      {/* 操作栏 */}
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-col gap-2 md:flex-row md:items-center">
          <div className="text-sm text-[var(--ew-text-muted)]">
            显示 {filteredLines.length}/{lines.length} 个明细行
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]" />
              <input
                value={lineSearch}
                onChange={(e) => setLineSearch(e.target.value)}
                className="w-56 pl-8 pr-3 py-1.5 bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded-lg text-sm text-[var(--ew-text-primary)]"
                placeholder="搜索产品名称"
              />
            </div>
            <select
              value={lineExecFilter}
              onChange={(e) => setLineExecFilter(e.target.value as any)}
              className="px-3 py-1.5 bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded-lg text-sm text-[var(--ew-text-primary)]"
            >
              <option value="ALL">全部</option>
              <option value="NOT_STARTED">未执行</option>
              <option value="PARTIAL">部分执行</option>
              <option value="COMPLETED">已完成</option>
            </select>
          </div>
        </div>
        <button
          onClick={openCreate}
          disabled={isSourceEditFrozen}
          className="flex items-center gap-2 px-3 py-1.5 text-sm bg-[var(--ew-secondary)] text-[var(--ew-on-primary)] rounded-lg hover:brightness-110 disabled:cursor-not-allowed disabled:bg-[var(--ew-surface-highest)]"
        >
          <Plus size={16} />
          添加明细
        </button>
      </div>

      {isSourceEditFrozen && (
        <div className="rounded-lg border border-[var(--ew-outline-soft)] bg-[var(--ew-tertiary-tint)] px-4 py-3 text-sm text-[var(--ew-tertiary)]">
          {sourceEditHint}
        </div>
      )}

      {/* 明细行表格 */}
      {lines.length === 0 ? (
        <div className="text-center py-12 text-[var(--ew-text-muted)]">
          <Package size={48} className="mx-auto mb-3 opacity-50" />
          <p>暂无合同明细</p>
          <p className="text-xs mt-1">点击"添加明细"按钮添加产品</p>
        </div>
      ) : (
        <div className="border border-[var(--ew-outline-soft)] rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-[var(--ew-surface-low)] text-[var(--ew-text-muted)] font-medium">
              <tr>
                <th className="px-4 py-3 text-left">产品名称</th>
                <th className="px-4 py-3 text-right">计划数量</th>
                <th className="px-4 py-3 text-right">{type === 'purchase' ? '已入库' : '已发货'}</th>
                <th className="px-4 py-3 text-center">执行进度</th>
                <th className="px-4 py-3 text-right">单价</th>
                <th className="px-4 py-3 text-right">金额</th>
                <th className="px-4 py-3 text-center">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[color-mix(in_srgb,var(--ew-surface-highest)_65%,transparent)]">
              {filteredLines.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-8 text-center text-[var(--ew-text-muted)] text-sm">
                    当前筛选条件下无数据
                  </td>
                </tr>
              ) : filteredLines.map((line) => {
                const executed = getExecutedQuantity(line);
                const progress = calculateProgress(executed, line.quantity);
                const color = getProgressColor(progress);
                const remaining = getRemainingQuantity(line);
                
                return (
                  <tr key={line.id} className="hover:bg-[var(--ew-surface-low)]">
                    <td className="px-4 py-3 font-medium">{line.product_name}</td>
                    <td className="px-4 py-3 text-right">{line.quantity}</td>
                    <td className="px-4 py-3 text-right">{executed}</td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <div className="flex-1 h-2 bg-[var(--ew-surface-highest)] rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${progress}%`,
                              background: color === 'green'
                                ? 'var(--ew-primary)'
                                : color === 'yellow'
                                  ? 'var(--ew-tertiary)'
                                  : 'var(--ew-surface-highest)',
                            }}
                          />
                        </div>
                        <span className="text-xs text-[var(--ew-text-muted)] w-10 text-right">{progress}%</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">¥{line.unit_price.toLocaleString()}</td>
                    <td className="px-4 py-3 text-right font-medium">¥{line.amount.toLocaleString()}</td>
                    <td className="px-4 py-3">
                      <div className="flex justify-center gap-2 flex-wrap">
                        {type === 'purchase' ? (
                          <button
                            onClick={() => openInbound(line as PurchaseContractLine)}
                            disabled={remaining <= 0}
                            className="px-2 py-1 text-xs rounded border border-[var(--ew-outline-soft)] bg-[var(--ew-primary-tint)] text-[var(--ew-primary)] hover:bg-[var(--ew-primary-tint)] disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
                          >
                            <ArrowDownToLine size={14} />
                            入库
                          </button>
                        ) : (
                          <button
                            onClick={() => openOutbound(line as SalesContractLine)}
                            disabled={remaining <= 0}
                            className="px-2 py-1 text-xs rounded border border-[var(--ew-outline-soft)] bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)] hover:bg-[var(--ew-secondary-tint)] disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
                          >
                            <ArrowUpFromLine size={14} />
                            出库
                          </button>
                        )}
                        <button
                          onClick={() => openEdit(line)}
                          className="px-2 py-1 text-xs rounded border border-[var(--ew-outline-soft)] bg-[var(--ew-surface)] text-[var(--ew-text-secondary)] hover:bg-[var(--ew-surface-low)] disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
                          disabled={executed > 0 || isSourceEditFrozen}
                        >
                          <Edit size={14} />
                          编辑
                        </button>
                        <button
                          onClick={() => handleDelete(line.id)}
                          className="px-2 py-1 text-xs rounded border border-[var(--ew-outline-soft)] bg-[var(--ew-error-tint)] text-[var(--ew-error)] hover:bg-[var(--ew-error-tint)] disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1"
                          disabled={executed > 0 || isSourceEditFrozen}
                        >
                          <Trash2 size={14} />
                          删除
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot className="bg-[var(--ew-surface-low)] font-medium">
              <tr>
                <td className="px-4 py-3">合计</td>
                <td className="px-4 py-3 text-right">{totalPlanned}</td>
                <td className="px-4 py-3 text-right">{totalExecuted}</td>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <div className="flex-1 h-2 bg-[var(--ew-surface-highest)] rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${calculateProgress(totalExecuted, totalPlanned)}%`,
                          background: getProgressColor(calculateProgress(totalExecuted, totalPlanned)) === 'green'
                            ? 'var(--ew-primary)'
                            : getProgressColor(calculateProgress(totalExecuted, totalPlanned)) === 'yellow'
                              ? 'var(--ew-tertiary)'
                              : 'var(--ew-surface-highest)',
                        }}
                      />
                    </div>
                    <span className="text-xs text-[var(--ew-text-muted)] w-10 text-right">
                      {calculateProgress(totalExecuted, totalPlanned)}%
                    </span>
                  </div>
                </td>
                <td className="px-4 py-3"></td>
                <td className="px-4 py-3 text-right">¥{totalAmount.toLocaleString()}</td>
                <td className="px-4 py-3"></td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {/* 添加/编辑弹窗 */}
      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={isEditMode ? '编辑明细行' : '添加明细行'}
      >
        <form onSubmit={(e) => { e.preventDefault(); submitLine('SAVE'); }} className="space-y-4">
          <div>
            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">产品</label>
            <select
              value={formData.product_model_id}
              onChange={(e) => {
                const productId = Number(e.target.value);
                const product = products.find(p => p.id === productId);
                setFormData({
                  ...formData,
                  product_model_id: productId,
                  unit_price: product?.standard_price || formData.unit_price,
                });
              }}
              disabled={isEditMode}
              className="w-full px-3 py-2 bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded-lg focus:ring-2 focus:ring-[var(--ew-secondary)] outline-none disabled:bg-[var(--ew-surface-container)]"
            >
              <option value={0}>选择产品...</option>
              {isLoadingProducts ? (
                <option disabled>加载中...</option>
              ) : (
                products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.model_name} ({p.model_code})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">数量</label>
              <input
                type="number"
                min="1"
                value={formData.quantity}
                onChange={(e) => setFormData({ ...formData, quantity: Number(e.target.value) })}
                className="w-full px-3 py-2 bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded-lg focus:ring-2 focus:ring-[var(--ew-secondary)] outline-none"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">单价</label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={formData.unit_price}
                onChange={(e) => setFormData({ ...formData, unit_price: Number(e.target.value) })}
                className="w-full px-3 py-2 bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded-lg focus:ring-2 focus:ring-[var(--ew-secondary)] outline-none"
              />
            </div>
          </div>

          <div className="p-3 bg-[var(--ew-surface-low)] rounded-lg">
            <div className="flex justify-between text-sm">
              <span className="text-[var(--ew-text-muted)]">小计金额</span>
              <span className="font-bold text-[var(--ew-text-primary)]">
                ¥{(formData.quantity * formData.unit_price).toLocaleString()}
              </span>
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-4">
            <button
              type="button"
              onClick={() => setIsModalOpen(false)}
              className="px-4 py-2 text-[var(--ew-text-secondary)] bg-[var(--ew-surface-container)] rounded-lg hover:bg-[var(--ew-surface-low)]"
            >
              取消
            </button>
            {type === 'sales' && !isEditMode && (
              <button
                type="button"
                onClick={() => submitLine('SAVE_AND_OUTBOUND')}
                className="px-4 py-2 bg-[var(--ew-primary)] text-[var(--ew-on-primary)] rounded-lg hover:brightness-110 flex items-center gap-2"
              >
                <Wand2 size={14} />
                添加并出库
              </button>
            )}
            <button
              type="submit"
              className="px-4 py-2 bg-[var(--ew-secondary)] text-[var(--ew-on-primary)] rounded-lg hover:brightness-110"
            >
              {isEditMode ? '保存' : '添加'}
            </button>
          </div>
        </form>
      </Modal>

      {/* 采购入库（按明细行） */}
      <Modal
        isOpen={inboundModalOpen && type === 'purchase'}
        onClose={() => { setInboundModalOpen(false); setActiveInboundLine(null); }}
        title="采购入库"
      >
        {activeInboundLine && (
          <>
            <form id="inboundLineForm" onSubmit={handleInboundSubmit} className="space-y-4">
              <div className="p-3 bg-[var(--ew-surface-low)] border border-[var(--ew-outline-soft)] rounded-lg text-sm text-[var(--ew-text-secondary)] space-y-1">
                <div>产品：<span className="font-medium">{activeInboundLine.product_name}</span>{isQuantityLine(activeInboundLine) && <span className="ew-pill ew-pill-neutral ml-2">按数量管理</span>}</div>
                <div>
                  计划 {activeInboundLine.quantity}{unitOf(activeInboundLine)} · 已入库 {(activeInboundLine.delivered_quantity || 0)}{unitOf(activeInboundLine)} · 剩余 {getRemainingQuantity(activeInboundLine)}{unitOf(activeInboundLine)}
                </div>
              </div>

              <InboundPlaceFields
                warehouseId={inboundWarehouseId}
                binId={inboundBinId}
                onWarehouseChange={setInboundWarehouseId}
                onBinChange={setInboundBinId}
                inspectionOn={inspectionOn}
              />

              {isQuantityLine(activeInboundLine) ? (
                <label className="ew-field">
                  <span>入库数量{unitOf(activeInboundLine) ? `（${unitOf(activeInboundLine)}）` : ''} <span className="text-[var(--ew-error)]">*</span></span>
                  <input
                    type="number"
                    min={0}
                    step="any"
                    max={getRemainingQuantity(activeInboundLine)}
                    value={inboundQuantity}
                    onChange={(e) => setInboundQuantity(e.target.value)}
                    className="ew-input"
                  />
                </label>
              ) : (
                <div>
                  <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">设备 SN 列表</label>
                  <textarea
                    rows={6}
                    value={inboundSerialInput}
                    onChange={(e) => setInboundSerialInput(e.target.value)}
                    className="w-full px-3 py-2 bg-[var(--ew-surface)] border border-[var(--ew-outline-soft)] rounded-lg text-sm text-[var(--ew-text-primary)] resize-y"
                    placeholder="一行一个 SN，或用空格/逗号分隔。示例：&#10;SN-001&#10;SN-002&#10;SN-003"
                  />
                  <p className="mt-1 text-xs text-[var(--ew-text-muted)]">
                    本次入库 {parseSerials(inboundSerialInput).length} 台；系统会校验不超过明细剩余数量。
                  </p>
                </div>
              )}
            </form>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => { setInboundModalOpen(false); setActiveInboundLine(null); }}
                className="ew-btn-outline"
              >
                取消
              </button>
              <button
                type="submit"
                form="inboundLineForm"
                className="px-4 py-2 bg-[var(--ew-primary)] text-[var(--ew-on-primary)] rounded-lg text-sm hover:brightness-110"
              >
                确认入库
              </button>
            </div>
          </>
        )}
      </Modal>

      {/* 销售出库（按明细行） */}
      <Modal
        isOpen={outboundModalOpen && type === 'sales'}
        onClose={() => { setOutboundModalOpen(false); setActiveOutboundLine(null); }}
        title="销售出库"
      >
        {activeOutboundLine && (
          <>
            <form id="outboundLineForm" onSubmit={handleOutboundSubmit} className="space-y-4">
              <div className="p-3 bg-[var(--ew-surface-low)] border border-[var(--ew-outline-soft)] rounded-lg text-sm text-[var(--ew-text-secondary)] space-y-1">
                <div>产品：<span className="font-medium">{activeOutboundLine.product_name}</span>{isQuantityLine(activeOutboundLine) && <span className="ew-pill ew-pill-neutral ml-2">按数量管理</span>}</div>
                <div>
                  计划 {activeOutboundLine.quantity}{unitOf(activeOutboundLine)} · 已出库 {(activeOutboundLine.shipped_quantity || 0)}{unitOf(activeOutboundLine)} · 剩余 {getRemainingQuantity(activeOutboundLine)}{unitOf(activeOutboundLine)}
                </div>
              </div>

              {isQuantityLine(activeOutboundLine) ? (
                <QuantityOutboundFields
                  productId={activeOutboundLine.product_model_id}
                  unit={productOf(activeOutboundLine.product_model_id)?.unit}
                  remaining={getRemainingQuantity(activeOutboundLine)}
                  warehouseId={outboundWarehouseId}
                  binId={outboundBinId}
                  quantity={outboundQuantity}
                  onWarehouseChange={setOutboundWarehouseId}
                  onBinChange={setOutboundBinId}
                  onQuantityChange={setOutboundQuantity}
                />
              ) : (
                <OutboundDevicePicker
                  productId={activeOutboundLine.product_model_id}
                  contractId={contractId}
                  remaining={getRemainingQuantity(activeOutboundLine)}
                  selected={selectedSerials}
                  onChange={setSelectedSerials}
                />
              )}
            </form>
            <div className="mt-6 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => { setOutboundModalOpen(false); setActiveOutboundLine(null); }}
                className="ew-btn-outline"
              >
                取消
              </button>
              <button
                type="submit"
                form="outboundLineForm"
                className="px-4 py-2 bg-[var(--ew-secondary)] text-[var(--ew-on-primary)] rounded-lg text-sm hover:brightness-110"
              >
                确认出库
              </button>
            </div>
          </>
        )}
      </Modal>
      <ConfirmDialog
        isOpen={confirmDeleteLineId !== null}
        onClose={() => setConfirmDeleteLineId(null)}
        onConfirm={confirmDeleteLine}
        title="删除合同明细"
        message="删除后该合同明细将不可恢复，确定继续吗？"
        confirmText="确认删除"
        isDestructive
      />
    </div>
  );
};

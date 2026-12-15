import React, { useEffect, useState } from 'react';
import { Can } from './Can';
import { api, generateCode } from '../services/api';
import { OneTimePurchase } from '../types';
import { Plus, Lock } from 'lucide-react';
import { Modal } from './Modal';
import { toast } from 'sonner';
import { localDate } from '../shared/domain/workCalendar';

export const OneTimePurchaseList: React.FC = () => {
  const [purchases, setPurchases] = useState<OneTimePurchase[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isModalOpen, setIsModalOpen] = useState(false);

  const [form, setForm] = useState({
    record_no: '',
    project_name: '',
    item_name: '',
    consignee: '',
    address: '',
    expected_date: localDate(Date.now()),
    quantity: 1,
    unit_price: 0,
    specification: '',
    notes: '',
  });

  const loadData = () => {
    setIsLoading(true);
    api.getOneTimePurchases().then((data) => {
      setPurchases(data);
      setIsLoading(false);
    });
  };

  useEffect(() => {
    loadData();
  }, []);

  const openCreate = () => {
    setForm({
      record_no: generateCode('OTP'),
      project_name: '',
      item_name: '',
      consignee: '',
      address: '',
      expected_date: localDate(Date.now()),
      quantity: 1,
      unit_price: 0,
      specification: '',
      notes: '',
    });
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createOneTimePurchase(form);
      setIsModalOpen(false);
      loadData();
    } catch {
      toast.error('创建采购记录失败');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <div className="ew-kicker">零星采购</div>
          <h1 className="ew-page-title">一次性用品采购</h1>
          <p className="ew-page-subtitle">管理项目耗材、非设备类资产的临时采购记录。</p>
        </div>
        <Can perm="onetime.edit">
          <button onClick={openCreate} className="ew-btn-primary">
            <Plus size={18} /> 新增采购
          </button>
        </Can>
      </div>

      <div className="ew-card p-0 overflow-hidden">
        <table className="ew-table w-full text-sm text-left">
          <thead>
            <tr>
              <th className="px-6 py-4">采购单号</th>
              <th className="px-6 py-4">项目名称</th>
              <th className="px-6 py-4">物品名称/规格</th>
              <th className="px-6 py-4">收货人信息</th>
              <th className="px-6 py-4">期望到货</th>
              <th className="px-6 py-4 text-right">金额</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr><td colSpan={6} className="text-center py-8" style={{ color: 'var(--ew-text-muted)' }}>加载中...</td></tr>
            ) : purchases.length === 0 ? (
              <tr><td colSpan={6} className="text-center py-8" style={{ color: 'var(--ew-text-muted)' }}>暂无记录</td></tr>
            ) : purchases.map((item) => (
              <tr key={item.id}>
                <td className="px-6 py-4 font-mono" style={{ color: 'var(--ew-text-muted)' }}>{item.record_no}</td>
                <td className="px-6 py-4 font-medium" style={{ color: 'var(--ew-text-primary)' }}>{item.project_name}</td>
                <td className="px-6 py-4">
                  <div>{item.item_name}</div>
                  <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>{item.specification}</div>
                </td>
                <td className="px-6 py-4" style={{ color: 'var(--ew-text-secondary)' }}>
                  <div>{item.address}</div>
                  <div className="text-xs">{item.consignee}</div>
                </td>
                <td className="px-6 py-4" style={{ color: 'var(--ew-text-muted)' }}>{item.expected_date}</td>
                <td className="px-6 py-4 text-right font-mono font-bold">¥ {item.amount.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title="新增一次性采购">
        <form id="otpForm" onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1" style={{ color: 'var(--ew-text-secondary)' }}>采购单号</label>
            <div className="relative">
              <input type="text" value={form.record_no} readOnly className="w-full ew-input font-mono bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed" />
              <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--ew-text-muted)' }} />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1" style={{ color: 'var(--ew-text-secondary)' }}>
              项目名称 <span className="text-[var(--ew-error)]">*</span>
            </label>
            <input required type="text" className="ew-input" placeholder="例如：XX医院实施项目" value={form.project_name} onChange={e => setForm({ ...form, project_name: e.target.value })} />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: 'var(--ew-text-secondary)' }}>
                物品名称 <span className="text-[var(--ew-error)]">*</span>
              </label>
              <input required type="text" className="ew-input" placeholder="例如：网线 / 电源适配器" value={form.item_name} onChange={e => setForm({ ...form, item_name: e.target.value })} />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: 'var(--ew-text-secondary)' }}>规格型号</label>
              <input type="text" className="ew-input" placeholder="选填" value={form.specification} onChange={e => setForm({ ...form, specification: e.target.value })} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: 'var(--ew-text-secondary)' }}>
                数量 <span className="text-[var(--ew-error)]">*</span>
              </label>
              <input required type="number" min={1} className="ew-input" value={form.quantity} onChange={e => setForm({ ...form, quantity: Number(e.target.value) })} />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: 'var(--ew-text-secondary)' }}>
                单价 (元) <span className="text-[var(--ew-error)]">*</span>
              </label>
              <input required type="number" min={0} step="0.01" className="ew-input" value={form.unit_price} onChange={e => setForm({ ...form, unit_price: Number(e.target.value) })} />
            </div>
          </div>
          <div
            className="flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-sm"
            style={{ background: 'var(--ew-surface-low)', borderColor: 'var(--ew-outline-soft)' }}
          >
            <span style={{ color: 'var(--ew-text-muted)' }}>金额合计（自动计算）</span>
            <span className="font-mono font-semibold" style={{ color: 'var(--ew-text-primary)' }}>
              ¥ {(Number(form.quantity || 0) * Number(form.unit_price || 0)).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: 'var(--ew-text-secondary)' }}>
                收货人 <span className="text-[var(--ew-error)]">*</span>
              </label>
              <input required type="text" className="ew-input" value={form.consignee} onChange={e => setForm({ ...form, consignee: e.target.value })} />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1" style={{ color: 'var(--ew-text-secondary)' }}>
                期望到货日期 <span className="text-[var(--ew-error)]">*</span>
              </label>
              <input required type="date" className="ew-input" value={form.expected_date} onChange={e => setForm({ ...form, expected_date: e.target.value })} />
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1" style={{ color: 'var(--ew-text-secondary)' }}>
              收货地址 <span className="text-[var(--ew-error)]">*</span>
            </label>
            <input required type="text" className="ew-input" value={form.address} onChange={e => setForm({ ...form, address: e.target.value })} />
          </div>
        </form>
        <div className="mt-6 flex justify-end gap-3">
          <button type="button" onClick={() => setIsModalOpen(false)} className="ew-btn-outline text-sm">取消</button>
          <button type="submit" form="otpForm" className="ew-btn-primary text-sm">提交</button>
        </div>
      </Modal>
    </div>
  );
};

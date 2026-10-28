
import React, { useEffect, useState } from 'react';
import { Can } from './Can';
import { api } from '../services/api';
import { ImprovementSuggestion, ProductModel, Company, EnumItem, TerminalCustomer } from '../types';
import { Lightbulb, Plus, MessageSquare } from 'lucide-react';
import { Modal } from './Modal';
import { getColorMap } from './colorUtils';
import { toast } from 'sonner';

export const ImprovementList: React.FC = () => {
    const [list, setList] = useState<ImprovementSuggestion[]>([]);
    const [products, setProducts] = useState<ProductModel[]>([]);
    const [customers, setCustomers] = useState<Company[]>([]);
    const [terminalCustomers, setTerminalCustomers] = useState<TerminalCustomer[]>([]);
    const [terminalCustomersLoading, setTerminalCustomersLoading] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [isModalOpen, setIsModalOpen] = useState(false);
    
    const [form, setForm] = useState({
        product_model_id: 0,
        customer_id: 0,
        terminal_customer_id: 0,
        reporter: '',
        defect_desc: '',
        suggestion: ''
    });

    // Enum dictionary for improvement status
    const [improvementStatusMap, setImprovementStatusMap] = useState<Record<string, EnumItem>>({});

    const loadData = () => {
        setIsLoading(true);
        Promise.all([api.getImprovements(), api.getProducts(), api.getCompanies()]).then(([l, p, c]) => {
            setList(l);
            setProducts(p);
            setCustomers(c.filter(co => co.type_code === 'CUSTOMER'));
            setIsLoading(false);
        });
    };

    useEffect(() => { loadData(); }, []);

    // Load IMPROVEMENT_STATUS enum dictionary
    useEffect(() => {
        api.getEnums()
          .then(allEnums => {
              const s = allEnums.find(e => e.code === 'IMPROVEMENT_STATUS');
              if (s) {
                  const map: Record<string, EnumItem> = {};
                  s.items.forEach(item => { map[item.id] = item; });
                  setImprovementStatusMap(map);
              }
          })
          .catch(() => {
              // ignore, fall back to static Pending label
          });
    }, []);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            if (!form.customer_id) {
                toast.error('请选择客户');
                return;
            }
            if (!form.terminal_customer_id) {
                toast.error('请选择终端客户');
                return;
            }
            await api.createImprovement(form);
            setIsModalOpen(false);
            setForm({ product_model_id: 0, customer_id: 0, terminal_customer_id: 0, reporter: '', defect_desc: '', suggestion: '' });
            loadData();
        } catch (e) {
            toast.error('提交失败');
        }
    };

    useEffect(() => {
        if (!isModalOpen) return;
        if (!form.customer_id) {
            setTerminalCustomers([]);
            return;
        }
        setTerminalCustomersLoading(true);
        api.getTerminalCustomers(form.customer_id)
          .then(list => setTerminalCustomers(list))
          .catch(() => setTerminalCustomers([]))
          .finally(() => setTerminalCustomersLoading(false));
    }, [isModalOpen, form.customer_id]);

    return (
        <div className="space-y-6">
            <div className="flex justify-between items-center">
                <div>
                    <div className="ew-kicker">improvement suggestions</div>
                    <h1 className="ew-page-title">产品优化建议</h1>
                    <p className="ew-page-subtitle">收集客户对产品型号的缺陷反馈与改进建议。</p>
                </div>
                <Can perm="improvement.edit">
                  <button onClick={() => setIsModalOpen(true)} className="ew-btn-primary">
                      <Plus size={18} /> 新增建议
                  </button>
                </Can>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {list.length === 0 && !isLoading && <div className="col-span-3 text-center text-[var(--ew-text-muted)] py-10">暂无建议记录</div>}
	                {list.map(item => {
	                    const status = improvementStatusMap[item.status_id] || improvementStatusMap['PENDING'];
	                    let statusLabel = 'Pending';
	                    let statusClasses = 'text-xs font-bold text-[var(--ew-secondary)] bg-[var(--ew-secondary-tint)] px-2 py-1 rounded uppercase';
	                    let statusStyle: React.CSSProperties | undefined;
	                    if (status) {
	                        const base = status.color || 'neutral';
	                        statusLabel = status.label;
	                        const c = getColorMap(base);
	                        statusClasses = 'text-xs font-bold border px-2 py-1 rounded';
	                        statusStyle = { backgroundColor: c.bg50, color: c.text700, borderColor: c.border100 };
	                    }
	                    return (
	                    <div key={item.id} className="ew-card hover:-translate-y-[2px] transition-all duration-200">
	                        <div className="flex justify-between items-start mb-3">
	                            <span className={statusClasses} style={statusStyle}>{statusLabel}</span>
	                            <span className="text-xs text-[var(--ew-text-muted)]">{item.created_at}</span>
	                        </div>
                        <h3 className="font-bold text-[var(--ew-text-primary)] mb-1">{item.product_model_name}</h3>
                        <p className="text-sm text-[var(--ew-text-muted)] mb-4">来自: {item.customer_name} ({item.reporter})</p>
                        
                        <div className="space-y-3">
                            <div className="bg-[var(--ew-error-tint)] p-3 rounded-lg border border-[var(--ew-outline-soft)]">
                                <h4 className="text-xs font-bold text-[var(--ew-error)] mb-1">缺陷描述</h4>
                                <p className="text-xs text-[var(--ew-text-secondary)]">{item.defect_desc}</p>
                            </div>
                            <div className="bg-[var(--ew-primary-tint)] p-3 rounded-lg border border-[var(--ew-outline-soft)]">
                                <h4 className="text-xs font-bold text-[var(--ew-primary)] mb-1">改进建议</h4>
                                <p className="text-xs text-[var(--ew-text-secondary)]">{item.suggestion}</p>
                            </div>
                        </div>
                    </div>
                    );
                })}
            </div>

            <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title="登记优化建议">
                <form id="impForm" onSubmit={handleSubmit} className="space-y-4">
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">涉及产品型号</label>
                        <select required className="ew-input" value={form.product_model_id} onChange={e => setForm({...form, product_model_id: Number(e.target.value)})}>
                            <option value={0}>选择产品...</option>
                            {products.map(p => <option key={p.id} value={p.id}>{p.model_name}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">提出客户</label>
                        <select required className="ew-input" value={form.customer_id} onChange={e => setForm({...form, customer_id: Number(e.target.value), terminal_customer_id: 0})}>
                            <option value={0}>选择客户...</option>
                            {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">终端客户</label>
                        <select
                            required
                            className="ew-input"
                            value={form.terminal_customer_id}
                            disabled={!form.customer_id || terminalCustomersLoading}
                            onChange={e => setForm({ ...form, terminal_customer_id: Number(e.target.value) })}
                        >
                            <option value={0} disabled>
                                {terminalCustomersLoading ? '加载中...' : (form.customer_id ? '选择终端客户...' : '请先选择客户')}
                            </option>
                            {terminalCustomers.map(tc => <option key={tc.id} value={tc.id}>{tc.name}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">反馈人</label>
                        <input required type="text" className="ew-input" value={form.reporter} onChange={e => setForm({...form, reporter: e.target.value})} />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">缺陷/问题描述</label>
                        <textarea required rows={3} className="ew-input" value={form.defect_desc} onChange={e => setForm({...form, defect_desc: e.target.value})} />
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-1">改进建议</label>
                        <textarea required rows={3} className="ew-input" value={form.suggestion} onChange={e => setForm({...form, suggestion: e.target.value})} />
                    </div>
                </form>
                <div className="mt-6 flex justify-end gap-3">
                     <button type="button" onClick={() => setIsModalOpen(false)} className="ew-btn-outline text-sm">取消</button>
                     <button type="submit" form="impForm" className="ew-btn-primary text-sm">提交</button>
                </div>
            </Modal>
        </div>
    );
};

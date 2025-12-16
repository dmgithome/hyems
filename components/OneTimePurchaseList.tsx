
import React, { useEffect, useState } from 'react';
import { api, generateCode } from '../services/api';
import { OneTimePurchase } from '../types';
import { ShoppingBag, Plus, Calendar, MapPin, Search, Lock } from 'lucide-react';
import { Modal } from './Modal';

export const OneTimePurchaseList: React.FC = () => {
    const [purchases, setPurchases] = useState<OneTimePurchase[]>([]);
    const [isLoading, setIsLoading] = useState(true);
    const [isModalOpen, setIsModalOpen] = useState(false);
    
    // Form
    const [form, setForm] = useState({
        record_no: '',
        project_name: '',
        item_name: '',
        consignee: '',
        address: '',
        expected_date: new Date().toISOString().split('T')[0],
        quantity: 1,
        unit_price: 0,
        specification: '',
        notes: ''
    });

    const loadData = () => {
        setIsLoading(true);
        api.getOneTimePurchases().then(data => {
            setPurchases(data);
            setIsLoading(false);
        });
    };

    useEffect(() => { loadData(); }, []);

    const openCreate = () => {
        setForm({
            record_no: generateCode('OTP'),
            project_name: '', item_name: '', consignee: '', address: '',
            expected_date: new Date().toISOString().split('T')[0],
            quantity: 1, unit_price: 0, specification: '', notes: ''
        });
        setIsModalOpen(true);
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            await api.createOneTimePurchase(form);
            setIsModalOpen(false);
            loadData();
        } catch (e) { alert("Fail"); }
    };

    return (
        <div className="space-y-6">
            <div className="flex justify-between items-center">
                <div>
                    <h1 className="text-2xl font-bold text-slate-900">一次性用品采购</h1>
                    <p className="text-slate-500">管理项目耗材、非设备类资产的临时采购记录。</p>
                </div>
                <button onClick={openCreate} className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors shadow-sm">
                    <Plus size={18} /> 新增采购
                </button>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
                        <tr>
                            <th className="px-6 py-4">采购单号</th>
                            <th className="px-6 py-4">项目名称</th>
                            <th className="px-6 py-4">物品名称/规格</th>
                            <th className="px-6 py-4">收货人信息</th>
                            <th className="px-6 py-4">期望到货</th>
                            <th className="px-6 py-4 text-right">金额</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                        {isLoading ? (<tr><td colSpan={6} className="text-center py-8 text-slate-400">Loading...</td></tr>) : 
                         purchases.length === 0 ? (<tr><td colSpan={6} className="text-center py-8 text-slate-400">暂无记录</td></tr>) :
                         purchases.map(item => (
                             <tr key={item.id} className="hover:bg-slate-50">
                                 <td className="px-6 py-4 font-mono text-slate-500">{item.record_no}</td>
                                 <td className="px-6 py-4 font-medium text-slate-900">{item.project_name}</td>
                                 <td className="px-6 py-4">
                                     <div>{item.item_name}</div>
                                     <div className="text-xs text-slate-500">{item.specification}</div>
                                 </td>
                                 <td className="px-6 py-4 text-slate-600">
                                     <div className="flex items-center gap-1"><MapPin size={12}/> {item.address}</div>
                                     <div className="text-xs pl-4">{item.consignee}</div>
                                 </td>
                                 <td className="px-6 py-4 text-slate-500">{item.expected_date}</td>
                                 <td className="px-6 py-4 text-right font-mono font-bold">¥ {item.amount.toLocaleString()}</td>
                             </tr>
                         ))
                        }
                    </tbody>
                </table>
            </div>

            <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} title="新增一次性采购">
                <form id="otpForm" onSubmit={handleSubmit} className="space-y-4">
                     <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">采购单号</label>
                        <div className="relative">
                            <input 
                                type="text" 
                                value={form.record_no}
                                readOnly
                                className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none font-mono bg-slate-100 text-slate-500 cursor-not-allowed"
                            />
                            <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"/>
                        </div>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">项目名称</label>
                        <input required type="text" className="w-full px-3 py-2 border rounded-lg bg-white text-slate-900" value={form.project_name} onChange={e => setForm({...form, project_name: e.target.value})} />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                         <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1">物品名称</label>
                            <input required type="text" className="w-full px-3 py-2 border rounded-lg bg-white text-slate-900" value={form.item_name} onChange={e => setForm({...form, item_name: e.target.value})} />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1">规格型号</label>
                            <input type="text" className="w-full px-3 py-2 border rounded-lg bg-white text-slate-900" value={form.specification} onChange={e => setForm({...form, specification: e.target.value})} />
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                         <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1">数量</label>
                            <input required type="number" className="w-full px-3 py-2 border rounded-lg bg-white text-slate-900" value={form.quantity} onChange={e => setForm({...form, quantity: Number(e.target.value)})} />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1">单价</label>
                            <input required type="number" className="w-full px-3 py-2 border rounded-lg bg-white text-slate-900" value={form.unit_price} onChange={e => setForm({...form, unit_price: Number(e.target.value)})} />
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                         <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1">收货人</label>
                            <input required type="text" className="w-full px-3 py-2 border rounded-lg bg-white text-slate-900" value={form.consignee} onChange={e => setForm({...form, consignee: e.target.value})} />
                        </div>
                        <div>
                            <label className="block text-sm font-medium text-slate-700 mb-1">期望到货日期</label>
                            <input required type="date" className="w-full px-3 py-2 border rounded-lg bg-white text-slate-900" value={form.expected_date} onChange={e => setForm({...form, expected_date: e.target.value})} />
                        </div>
                    </div>
                    <div>
                        <label className="block text-sm font-medium text-slate-700 mb-1">收货地址</label>
                        <input required type="text" className="w-full px-3 py-2 border rounded-lg bg-white text-slate-900" value={form.address} onChange={e => setForm({...form, address: e.target.value})} />
                    </div>
                </form>
                <div className="mt-6 flex justify-end gap-3">
                     <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 text-slate-600 bg-slate-100 rounded-lg text-sm">取消</button>
                     <button type="submit" form="otpForm" className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm">提交</button>
                </div>
            </Modal>
        </div>
    );
};

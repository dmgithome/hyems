
import React, { useEffect, useState } from 'react';
import { api, generateCode } from '../services/api';
import { EnumType, EnumItem } from '../types';
import { getColorMap } from './colorUtils';
import { Database, Plus, ChevronRight, Edit2, Trash2, Lock } from 'lucide-react';
import { Modal } from './Modal';

const COLORS = [
    { value: 'slate', label: '灰色' },
    { value: 'red', label: '红色' },
    { value: 'orange', label: '橙色' },
    { value: 'amber', label: '黄色' },
    { value: 'emerald', label: '绿色' },
    { value: 'blue', label: '蓝色' },
    { value: 'indigo', label: '靛青' },
    { value: 'purple', label: '紫色' },
    { value: 'pink', label: '粉色' }
];

export const EnumList: React.FC = () => {
  const [enums, setEnums] = useState<EnumType[]>([]);
  const [selectedEnum, setSelectedEnum] = useState<EnumType | null>(null);
  
  // Type Modal State
  const [isTypeModalOpen, setIsTypeModalOpen] = useState(false);
  const [typeForm, setTypeForm] = useState({ code: '', name: '' });
  const [editingType, setEditingType] = useState<EnumType | null>(null);

  // Item Modal State
  const [isItemModalOpen, setIsItemModalOpen] = useState(false);
  const [itemForm, setItemForm] = useState({ id: '', label: '', color: 'slate' });
  const [editingItem, setEditingItem] = useState<EnumItem | null>(null);

  useEffect(() => {
    loadData();
  }, []);

  const loadData = async () => {
    const data = await api.getEnums();
    setEnums(data);
    if (data.length > 0 && !selectedEnum) {
        setSelectedEnum(data[0]);
    } else if (selectedEnum) {
        // Refresh selected
        const updated = data.find(e => e.code === selectedEnum.code);
        setSelectedEnum(updated || (data.length > 0 ? data[0] : null));
    }
  };

  // --- TYPE Handlers ---
  const openCreateType = () => {
      setEditingType(null);
      setTypeForm({ code: generateCode('DICT'), name: '' });
      setIsTypeModalOpen(true);
  };

  const openEditType = (e: React.MouseEvent, type: EnumType) => {
      e.stopPropagation();
      setEditingType(type);
      setTypeForm({ code: type.code, name: type.name });
      setIsTypeModalOpen(true);
  };

  const handleSaveType = async (e: React.FormEvent) => {
      e.preventDefault();
      try {
          if (editingType) {
              await api.updateEnumType(editingType.code, typeForm);
          } else {
              await api.createEnumType(typeForm);
          }
          setIsTypeModalOpen(false);
          loadData();
      } catch (err) {
          alert("保存失败，可能代码已存在");
      }
  };

  const handleDeleteType = async (e: React.MouseEvent, code: string) => {
      e.stopPropagation();
      if(window.confirm("确定删除该字典类型吗？")) {
          await api.deleteEnumType(code);
          setSelectedEnum(null);
          loadData();
      }
  };

  // --- ITEM Handlers ---
  const openCreateItem = () => {
      setEditingItem(null);
      setItemForm({ id: generateCode('VAL'), label: '', color: 'slate' });
      setIsItemModalOpen(true);
  };

  const openEditItem = (item: EnumItem) => {
      setEditingItem(item);
      setItemForm({ id: item.id, label: item.label, color: item.color || 'slate' });
      setIsItemModalOpen(true);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!selectedEnum) return;
      
      try {
          if (editingItem) {
              await api.updateEnumItem(selectedEnum.code, editingItem.id, {
                  id: itemForm.id.toUpperCase(),
                  label: itemForm.label,
                  color: itemForm.color
              });
          } else {
              await api.addEnumItem(selectedEnum.code, {
                  id: itemForm.id.toUpperCase(),
                  label: itemForm.label,
                  color: itemForm.color
              });
          }
          setIsItemModalOpen(false);
          loadData();
      } catch (err) {
          alert("保存选项失败");
      }
  };

  const handleDeleteItem = async (itemId: string) => {
      if(!selectedEnum) return;
      if(window.confirm("确定删除该选项吗？")) {
          await api.deleteEnumItem(selectedEnum.code, itemId);
          loadData();
      }
  };

  return (
    <div className="flex h-[calc(100vh-8rem)] gap-6">
       {/* Left Sidebar: Enum Types */}
       <div className="w-72 bg-white rounded-xl border border-slate-200 shadow-sm flex flex-col overflow-hidden">
            <div className="p-4 bg-slate-50 border-b border-slate-200 flex justify-between items-center">
                <div className="font-semibold text-slate-700 flex items-center gap-2">
                    <Database size={16} />
                    数据字典
                </div>
                <button 
                    onClick={openCreateType}
                    className="p-1 hover:bg-white rounded text-blue-600 hover:shadow-sm transition-all"
                    title="新建字典类型"
                >
                    <Plus size={18} />
                </button>
            </div>
            <div className="flex-1 overflow-y-auto custom-scrollbar">
                {enums.map(e => (
                    <div 
                        key={e.code}
                        onClick={() => setSelectedEnum(e)}
                        className={`group w-full text-left px-4 py-3 text-sm flex justify-between items-center cursor-pointer transition-colors border-b border-slate-50
                            ${selectedEnum?.code === e.code ? 'bg-blue-50 text-blue-700 font-medium' : 'text-slate-600 hover:bg-slate-50'}
                        `}
                    >
                        <div className="truncate pr-2">
                            <div>{e.name}</div>
                            <div className={`text-xs font-mono mt-0.5 ${selectedEnum?.code === e.code ? 'text-blue-400' : 'text-slate-400'}`}>{e.code}</div>
                        </div>
                        
                        {selectedEnum?.code === e.code ? (
                            <ChevronRight size={14} />
                        ) : (
                            <div className="hidden group-hover:flex gap-1">
                                <button onClick={(ev) => openEditType(ev, e)} className="p-1 hover:text-blue-600"><Edit2 size={12} /></button>
                                <button onClick={(ev) => handleDeleteType(ev, e.code)} className="p-1 hover:text-red-600"><Trash2 size={12} /></button>
                            </div>
                        )}
                    </div>
                ))}
            </div>
       </div>

       {/* Right Content: Enum Items */}
       <div className="flex-1 bg-white rounded-xl border border-slate-200 shadow-sm flex flex-col">
            <div className="p-6 border-b border-slate-200 flex justify-between items-center bg-slate-50 rounded-t-xl">
                <div>
                    <h2 className="text-xl font-bold text-slate-900">{selectedEnum?.name || '请选择字典'}</h2>
                    <p className="text-sm text-slate-500 font-mono mt-1">{selectedEnum?.code}</p>
                </div>
                <div className="flex gap-3">
                     {selectedEnum && (
                         <>
                            <button 
                                onClick={(ev) => openEditType(ev, selectedEnum)}
                                className="px-3 py-2 bg-white border border-slate-300 text-slate-600 rounded-lg text-sm hover:bg-slate-50 font-medium shadow-sm"
                            >
                                编辑字典信息
                            </button>
                            <button 
                                onClick={openCreateItem}
                                className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg text-sm hover:bg-blue-700 shadow-sm font-medium"
                            >
                                <Plus size={16} />
                                添加枚举值
                            </button>
                         </>
                     )}
                </div>
            </div>
            
            <div className="p-0 overflow-x-auto">
                <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-slate-500 font-medium border-b border-slate-200">
                        <tr>
                            <th className="px-6 py-4 w-1/4">枚举代码 (Code)</th>
                            <th className="px-6 py-4 w-1/3">显示名称 (Label)</th>
                            <th className="px-6 py-4">颜色标识</th>
                            <th className="px-6 py-4 text-right">操作</th>
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                        {selectedEnum?.items.length === 0 && (
                            <tr><td colSpan={4} className="text-center py-10 text-slate-400">暂无枚举值，请点击右上角添加。</td></tr>
                        )}
	                        {selectedEnum?.items.map((item, idx) => {
	                          const c = getColorMap(item.color || 'slate');
	                          return (
	                            <tr key={idx} className="hover:bg-slate-50 transition-colors">
	                                <td className="px-6 py-4 font-mono text-slate-600 font-medium">{item.id}</td>
	                                <td className="px-6 py-4 font-medium text-slate-900">{item.label}</td>
	                                <td className="px-6 py-4">
	                                    <div
	                                      className="inline-flex items-center gap-2 px-2 py-1 rounded border text-xs"
	                                      style={{ backgroundColor: c.bg100, borderColor: c.border200, color: c.text700 }}
	                                    >
	                                        <div className="w-2 h-2 rounded-full" style={{ backgroundColor: c.text700 }}></div>
	                                        {COLORS.find(cc => cc.value === item.color)?.label || item.color}
	                                    </div>
	                                </td>
	                                <td className="px-6 py-4 text-right">
	                                    <div className="flex justify-end gap-2">
	                                        <button 
	                                            onClick={() => openEditItem(item)}
                                            className="p-1.5 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded"
                                        >
                                            <Edit2 size={16} />
                                        </button>
                                        <button 
                                            onClick={() => handleDeleteItem(item.id)}
                                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded"
                                        >
                                            <Trash2 size={16} />
                                        </button>
                                    </div>
	                                </td>
	                            </tr>
	                          );
	                        })}
                    </tbody>
                </table>
            </div>
       </div>

       {/* TYPE MODAL */}
       <Modal isOpen={isTypeModalOpen} onClose={() => setIsTypeModalOpen(false)} title={editingType ? "编辑字典类型" : "新建字典类型"}>
            <form id="typeForm" onSubmit={handleSaveType} className="space-y-4">
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">字典代码 (Code)</label>
                    <div className="relative">
                        <input 
                            required
                            type="text" 
                            value={typeForm.code}
                            readOnly
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none font-mono bg-slate-100 text-slate-500 cursor-not-allowed"
                        />
                        <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"/>
                    </div>
                    <p className="text-xs text-slate-400 mt-1">系统自动生成唯一标识。</p>
                </div>
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">字典名称 (Name)</label>
                    <input 
                        required
                        type="text" 
                        value={typeForm.name}
                        onChange={e => setTypeForm({...typeForm, name: e.target.value})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900 focus:ring-2 focus:ring-blue-500"
                        placeholder="例如：运输方式"
                    />
                </div>
            </form>
            <div className="mt-6 flex justify-end gap-3">
                 <button type="button" onClick={() => setIsTypeModalOpen(false)} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg text-sm font-medium">取消</button>
                 <button type="submit" form="typeForm" className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700">保存</button>
            </div>
       </Modal>

       {/* ITEM MODAL */}
       <Modal isOpen={isItemModalOpen} onClose={() => setIsItemModalOpen(false)} title={editingItem ? "编辑枚举值" : "添加枚举值"}>
            <form id="itemForm" onSubmit={handleSaveItem} className="space-y-4">
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">枚举代码 (Value)</label>
                    <div className="relative">
                        <input 
                            required
                            type="text" 
                            value={itemForm.id}
                            readOnly
                            className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none font-mono bg-slate-100 text-slate-500 cursor-not-allowed"
                        />
                        <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400"/>
                    </div>
                </div>
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-1">显示名称 (Label)</label>
                    <input 
                        required
                        type="text" 
                        value={itemForm.label}
                        onChange={e => setItemForm({...itemForm, label: e.target.value})}
                        className="w-full px-3 py-2 border border-slate-300 rounded-lg outline-none bg-white text-slate-900 focus:ring-2 focus:ring-blue-500"
                        placeholder="例如：空运"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-slate-700 mb-2">颜色标识</label>
                    <div className="grid grid-cols-3 gap-2">
                        {COLORS.map(c => (
                            <label 
                                key={c.value}
                                className={`flex items-center gap-2 p-2 border rounded-lg cursor-pointer hover:bg-slate-50 transition-colors
                                    ${itemForm.color === c.value ? 'ring-2 ring-blue-500 border-blue-500 bg-blue-50' : 'border-slate-200'}
                                `}
                            >
                                <input 
                                    type="radio" 
                                    name="color" 
                                    value={c.value}
                                    checked={itemForm.color === c.value}
                                    onChange={() => setItemForm({...itemForm, color: c.value})}
                                    className="hidden"
                                />
	                                <div
	                                  className="w-4 h-4 rounded-full"
	                                  style={{ backgroundColor: getColorMap(c.value).text700 }}
	                                ></div>
                                <span className="text-xs text-slate-700">{c.label}</span>
                            </label>
                        ))}
                    </div>
                </div>
            </form>
            <div className="mt-6 flex justify-end gap-3">
                 <button type="button" onClick={() => setIsItemModalOpen(false)} className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg text-sm font-medium">取消</button>
                 <button type="submit" form="itemForm" className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700">保存</button>
            </div>
       </Modal>
    </div>
  );
};

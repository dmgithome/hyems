
import React, { useEffect, useState } from 'react';
import { api, generateCode } from '../services/api';
import { EnumType, EnumItem } from '../types';
import { getColorMap } from './colorUtils';
import { Database, Plus, ChevronRight, Edit2, Trash2, Lock } from 'lucide-react';
import { Modal } from './Modal';
import { AUTO_CODE_PLACEHOLDER } from '../shared/domain/codeRules';
import { ConfirmDialog } from './ConfirmDialog';
import { toast } from 'sonner';

const COLORS = [
    { value: 'neutral', label: '中性' },
    { value: 'danger', label: '警示红' },
    { value: 'warning', label: '琥珀' },
    { value: 'success', label: '翡翠绿' },
    { value: 'info', label: '紫色' }
];

export const EnumList: React.FC = () => {
  const [enums, setEnums] = useState<EnumType[]>([]);
  const [selectedEnum, setSelectedEnum] = useState<EnumType | null>(null);
  
  // Type Modal State
  const [isTypeModalOpen, setIsTypeModalOpen] = useState(false);
  const [typeForm, setTypeForm] = useState({ code: '', name: '' });
  const [editingType, setEditingType] = useState<EnumType | null>(null);
  const [confirmTypeCode, setConfirmTypeCode] = useState<string | null>(null);

  // Item Modal State
  const [isItemModalOpen, setIsItemModalOpen] = useState(false);
  const [itemForm, setItemForm] = useState({ id: '', label: '', color: 'neutral' });
  const [editingItem, setEditingItem] = useState<EnumItem | null>(null);
  const [confirmItemId, setConfirmItemId] = useState<string | null>(null);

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
      setTypeForm({ code: '', name: '' });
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
              await api.createEnumType({ name: typeForm.name });
          }
          setIsTypeModalOpen(false);
          loadData();
      } catch (err) {
          toast.error('保存失败，可能代码已存在');
      }
  };

  const handleDeleteType = async (e: React.MouseEvent, code: string) => {
      e.stopPropagation();
      setConfirmTypeCode(code);
  };

  const confirmDeleteType = async () => {
      if (!confirmTypeCode) return;
      await api.deleteEnumType(confirmTypeCode);
      setSelectedEnum(null);
      loadData();
  };

  const openCreateItem = () => {
      setEditingItem(null);
      setItemForm({ id: '', label: '', color: 'neutral' });
      setIsItemModalOpen(true);
  };

  const openEditItem = (item: EnumItem) => {
      setEditingItem(item);
      setItemForm({ id: item.id, label: item.label, color: item.color || 'neutral' });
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
                  label: itemForm.label,
                  color: itemForm.color
              });
          }
          setIsItemModalOpen(false);
          loadData();
      } catch (err) {
          toast.error('保存选项失败');
      }
  };

  const handleDeleteItem = async (itemId: string) => {
      if(!selectedEnum) return;
      setConfirmItemId(itemId);
  };

  const confirmDeleteItem = async () => {
      if (!selectedEnum || !confirmItemId) return;
      await api.deleteEnumItem(selectedEnum.code, confirmItemId);
      loadData();
  };

  return (
    <div className="flex h-[calc(100vh-8rem)] gap-6">
       {/* Left Sidebar: Enum Types */}
       <div className="w-72 ew-card flex flex-col overflow-hidden">
            <div className="p-4 border-b flex justify-between items-center" style={{ background: 'var(--ew-surface-low)', borderColor: 'var(--ew-outline-soft)' }}>
                <div className="font-semibold flex items-center gap-2" style={{ color: 'var(--ew-text-secondary)' }}>
                    <Database size={16} />
                    数据字典
                </div>
                <button
                    onClick={openCreateType}
                    className="ew-btn-primary ew-btn-icon"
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
                        className={`group w-full text-left px-4 py-3 text-sm flex justify-between items-center cursor-pointer transition-colors border-b border-[var(--ew-outline-soft)]
                            ${selectedEnum?.code === e.code ? 'bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)] font-medium' : 'text-[var(--ew-text-secondary)] hover:bg-[var(--ew-surface-low)]'}
                        `}
                    >
                        <div className="truncate pr-2">
                            <div>{e.name}</div>
                            <div className={`text-xs font-mono mt-0.5 ${selectedEnum?.code === e.code ? 'text-[var(--ew-secondary)]' : 'text-[var(--ew-text-muted)]'}`}>{e.code}</div>
                        </div>
                        
                        {selectedEnum?.code === e.code ? (
                            <ChevronRight size={14} />
                        ) : (
                            <div className="hidden group-hover:flex gap-1">
                                <button onClick={(ev) => openEditType(ev, e)} className="p-1 hover:text-[var(--ew-secondary)]"><Edit2 size={12} /></button>
                                <button onClick={(ev) => handleDeleteType(ev, e.code)} className="p-1 hover:text-[var(--ew-error)]"><Trash2 size={12} /></button>
                            </div>
                        )}
                    </div>
                ))}
            </div>
       </div>

       {/* Right Content: Enum Items */}
       <div className="flex-1 ew-card flex flex-col">
            <div className="p-6 border-b flex justify-between items-center rounded-t-[1.5rem]" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
                <div>
                    <h2 className="text-xl font-bold text-[var(--ew-text-primary)]">{selectedEnum?.name || '请选择字典'}</h2>
                    <p className="text-sm text-[var(--ew-text-muted)] font-mono mt-1">{selectedEnum?.code}</p>
                </div>
                <div className="ew-table-toolbar">
                     {selectedEnum && (
                         <>
                        <button
                            onClick={(ev) => openEditType(ev, selectedEnum)}
                            className="ew-btn-outline text-sm"
                        >
                                编辑字典信息
                            </button>
                            <button
                                onClick={openCreateItem}
                                className="ew-btn-primary text-sm"
                            >
                                <Plus size={16} />
                                添加枚举值
                            </button>
                         </>
                     )}
                </div>
            </div>
            
            <div className="p-0 overflow-x-auto">
                <table className="ew-table w-full text-sm text-left">
                    <thead>
                        <tr>
                            <th className="px-6 py-4 w-1/4">枚举代码 (Code)</th>
                            <th className="px-6 py-4 w-1/3">显示名称 (Label)</th>
                            <th className="px-6 py-4">颜色标识</th>
                            <th className="px-6 py-4 text-right">操作</th>
                        </tr>
                    </thead>
                    <tbody>
                        {selectedEnum?.items.length === 0 && (
                            <tr><td colSpan={4} className="text-center py-10 text-[var(--ew-text-muted)]">暂无枚举值，请点击右上角添加。</td></tr>
                        )}
	                        {selectedEnum?.items.map((item, idx) => {
	                          const c = getColorMap(item.color || 'neutral');
	                          return (
	                            <tr key={idx}>
	                                <td className="px-6 py-4 font-mono text-[var(--ew-text-secondary)] font-medium">{item.id}</td>
	                                <td className="px-6 py-4 font-medium text-[var(--ew-text-primary)]">{item.label}</td>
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
                                            className="p-1.5 text-[var(--ew-text-muted)] hover:text-[var(--ew-secondary)] hover:bg-[var(--ew-secondary-tint)] rounded"
                                        >
                                            <Edit2 size={16} />
                                        </button>
                                        <button 
                                            onClick={() => handleDeleteItem(item.id)}
                                            className="p-1.5 text-[var(--ew-text-muted)] hover:text-[var(--ew-error)] hover:bg-[var(--ew-error-tint)] rounded"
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
                    <label className="ew-label">字典代码 (Code)</label>
                    <div className="relative">
                        <input
                            type="text"
                            value={editingType ? typeForm.code : ''}
                            readOnly
                            disabled
                            placeholder={`${AUTO_CODE_PLACEHOLDER}（如 DICT_0001）`}
                            className="w-full ew-input font-mono bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed"
                        />
                        <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]"/>
                    </div>
                    <p className="text-xs text-[var(--ew-text-muted)] mt-1">系统自动生成唯一标识。</p>
                </div>
                <div>
                    <label className="ew-label">字典名称 (Name)</label>
                    <input 
                        required
                        type="text" 
                        value={typeForm.name}
                        onChange={e => setTypeForm({...typeForm, name: e.target.value})}
                        className="ew-input"
                        placeholder="例如：运输方式"
                    />
                </div>
            </form>
            <div className="mt-6 flex justify-end gap-3">
                 <button type="button" onClick={() => setIsTypeModalOpen(false)} className="ew-btn-outline text-sm">取消</button>
                 <button type="submit" form="typeForm" className="ew-btn-primary text-sm">保存</button>
            </div>
       </Modal>

       {/* ITEM MODAL */}
       <Modal isOpen={isItemModalOpen} onClose={() => setIsItemModalOpen(false)} title={editingItem ? "编辑枚举值" : "添加枚举值"}>
            <form id="itemForm" onSubmit={handleSaveItem} className="space-y-4">
                <div>
                    <label className="ew-label">枚举代码 (Value)</label>
                    <div className="relative">
                        <input 
                            type="text" 
                            value={editingItem ? itemForm.id : ''}
                            readOnly
                            disabled
                            placeholder={`${AUTO_CODE_PLACEHOLDER}（如 ENUM_0001）`}
                            className="w-full ew-input font-mono bg-[var(--ew-surface-container)] text-[var(--ew-text-muted)] cursor-not-allowed"
                        />
                        <Lock size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--ew-text-muted)]"/>
                    </div>
                </div>
                <div>
                    <label className="ew-label">显示名称 (Label)</label>
                    <input 
                        required
                        type="text" 
                        value={itemForm.label}
                        onChange={e => setItemForm({...itemForm, label: e.target.value})}
                        className="ew-input"
                        placeholder="例如：空运"
                    />
                </div>
                <div>
                    <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-2">颜色标识</label>
                    <div className="grid grid-cols-3 gap-2">
                        {COLORS.map(c => (
                            <label 
                                key={c.value}
                                className={`flex items-center gap-2 p-2 border rounded-lg cursor-pointer hover:bg-[var(--ew-surface-low)] transition-colors
                                    ${itemForm.color === c.value ? 'ring-2 ring-[var(--ew-secondary)] border-[var(--ew-outline-soft)] bg-[var(--ew-secondary-tint)]' : 'border-[var(--ew-outline-soft)]'}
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
                                <span className="text-xs text-[var(--ew-text-secondary)]">{c.label}</span>
                            </label>
                        ))}
                    </div>
                </div>
            </form>
            <div className="mt-6 flex justify-end gap-3">
                 <button type="button" onClick={() => setIsItemModalOpen(false)} className="ew-btn-outline">取消</button>
                 <button type="submit" form="itemForm" className="ew-btn-primary">保存</button>
            </div>
       </Modal>
       <ConfirmDialog
            isOpen={confirmTypeCode !== null}
            onClose={() => setConfirmTypeCode(null)}
            onConfirm={confirmDeleteType}
            title="删除字典类型"
            message="删除后该字典及其枚举项将不可恢复，确定继续吗？"
            confirmText="确认删除"
            isDestructive
       />
       <ConfirmDialog
            isOpen={confirmItemId !== null}
            onClose={() => setConfirmItemId(null)}
            onConfirm={confirmDeleteItem}
            title="删除枚举值"
            message="删除后该枚举值将不可恢复，确定继续吗？"
            confirmText="确认删除"
            isDestructive
       />
    </div>
  );
};

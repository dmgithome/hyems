import React, { useState, useEffect, useRef } from 'react';
import { Modal } from './Modal';
import { RepairTicket, RepairCategory, EntityType } from '../types';
import { api } from '../services/api';
import { Wrench, FileCheck, HardDrive, Code, UserX, HelpCircle, DollarSign, Package, FileText, Save } from 'lucide-react';
import { DetailCustomFields } from './DetailCustomFields';

// 问题分类选项
const PROBLEM_CATEGORIES: { value: RepairCategory; label: string; icon: React.ElementType }[] = [
  { value: 'HARDWARE', label: '硬件故障', icon: HardDrive },
  { value: 'SOFTWARE', label: '软件问题', icon: Code },
  { value: 'HUMAN_DAMAGE', label: '人为损坏', icon: UserX },
  { value: 'OTHER', label: '其他', icon: HelpCircle },
];

// 扩展信息区块组件 - Requirements: 6.7, 6.8
interface ExtendedInfoSectionProps {
  entityType: EntityType;
  record: Record<string, any>;
}

const ExtendedInfoSection: React.FC<ExtendedInfoSectionProps> = ({ entityType, record }) => {
  // 使用 ref 来检测 DetailCustomFields 是否渲染了内容
  const [hasContent, setHasContent] = useState<boolean | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  
  // 检测子组件是否有内容
  useEffect(() => {
    // 延迟检测，等待子组件渲染完成
    const timer = setTimeout(() => {
      if (containerRef.current) {
        const content = containerRef.current.querySelector('.grid');
        setHasContent(content !== null && content.children.length > 0);
      }
    }, 100);
    
    return () => clearTimeout(timer);
  }, [entityType, record]);
  
  // 如果确定没有内容，不渲染整个区块
  if (hasContent === false) {
    return null;
  }
  
  return (
    <div 
      ref={containerRef}
      className={`p-4 bg-slate-50 rounded-lg border border-slate-200 ${hasContent === null ? 'opacity-0' : ''}`}
    >
      <h4 className="text-sm font-bold text-slate-800 mb-3">扩展信息</h4>
      <DetailCustomFields
        entityType={entityType}
        record={record}
        location="DETAIL_EXTENDED"
      />
    </div>
  );
};

interface RepairDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  ticket: RepairTicket | null;
  onUpdate: () => void;
}

interface RepairFormData {
  problem_category: RepairCategory | '';
  fault_reason: string;
  solution: string;
  parts_replaced: string;
  repair_cost: number | '';
  result_notes: string;
}

export const RepairDetailModal: React.FC<RepairDetailModalProps> = ({
  isOpen,
  onClose,
  ticket,
  onUpdate,
}) => {
  const [formData, setFormData] = useState<RepairFormData>({
    problem_category: '',
    fault_reason: '',
    solution: '',
    parts_replaced: '',
    repair_cost: '',
    result_notes: '',
  });
  const [isSaving, setIsSaving] = useState(false);

  // 当 ticket 变化时，初始化表单数据
  useEffect(() => {
    if (ticket) {
      const extTicket = ticket as any;
      setFormData({
        problem_category: extTicket.problem_category || '',
        fault_reason: extTicket.fault_reason || '',
        solution: extTicket.solution || '',
        parts_replaced: extTicket.parts_replaced || '',
        repair_cost: extTicket.repair_cost ?? '',
        result_notes: extTicket.result_notes || '',
      });
    }
  }, [ticket]);


  const handleSave = async () => {
    if (!ticket) return;
    
    setIsSaving(true);
    try {
      await api.updateRepair(ticket.id, {
        problem_category: formData.problem_category || undefined,
        fault_reason: formData.fault_reason || undefined,
        solution: formData.solution || undefined,
        parts_replaced: formData.parts_replaced || undefined,
        repair_cost: formData.repair_cost !== '' ? Number(formData.repair_cost) : undefined,
        result_notes: formData.result_notes || undefined,
      });
      onUpdate();
      onClose();
    } catch (e) {
      alert('保存失败，请重试');
    } finally {
      setIsSaving(false);
    }
  };

  const handleStatusUpdate = async (status: string) => {
    if (!ticket) return;
    try {
      await api.updateRepairStatus(ticket.id, status, status === '维修中' ? 'CurrentUser' : undefined);
      onUpdate();
    } catch (e) {
      alert('状态更新失败');
    }
  };

  if (!ticket) return null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="维修工单详情">
      <div className="space-y-6">
        {/* 基本信息 - Requirements: 6.3, 6.6 */}
        <div className="bg-slate-50 p-4 rounded-lg space-y-2 text-sm border border-slate-200">
          <div className="flex justify-between">
            <span className="text-slate-500">工单号:</span>
            <span className="font-mono font-medium">{ticket.ticket_no}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">设备:</span>
            <span>{ticket.product_name} ({ticket.device_sn})</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">客户:</span>
            <span>{ticket.customer_name || 'N/A'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">故障描述:</span>
            <span className="max-w-xs text-right">{ticket.issue_description}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">当前状态:</span>
            <span className="font-medium">{ticket.status_name}</span>
          </div>
          {/* 基本信息区块自定义字段 - Requirements: 6.3, 6.6 */}
          <DetailCustomFields 
            entityType="REPAIR"
            record={ticket}
            location="DETAIL_BASIC"
            className="mt-4 pt-4 border-t border-slate-200"
          />
        </div>

        {/* 扩展信息区块 - Requirements: 6.7, 6.8 */}
        <ExtendedInfoSection
          entityType="REPAIR"
          record={ticket}
        />

        {/* 维修详情表单 */}
        <div className="space-y-4">
          {/* 问题分类 */}
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-2">
              <span className="text-red-500">*</span> 问题分类
            </label>
            <div className="grid grid-cols-2 gap-2">
              {PROBLEM_CATEGORIES.map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setFormData({ ...formData, problem_category: value })}
                  className={`flex items-center gap-2 p-3 border-2 rounded-lg transition-all text-sm
                    ${formData.problem_category === value
                      ? 'border-indigo-500 bg-indigo-50 text-indigo-700'
                      : 'border-slate-200 hover:border-slate-300 text-slate-600'
                    }`}
                >
                  <Icon size={18} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          </div>


          {/* 故障原因 */}
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              <FileText size={14} className="inline mr-1" />
              故障原因
            </label>
            <textarea
              value={formData.fault_reason}
              onChange={e => setFormData({ ...formData, fault_reason: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none h-20 bg-white text-slate-900"
              placeholder="请描述故障原因..."
            />
          </div>

          {/* 处理方案 */}
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              <Wrench size={14} className="inline mr-1" />
              处理方案
            </label>
            <textarea
              value={formData.solution}
              onChange={e => setFormData({ ...formData, solution: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none h-20 bg-white text-slate-900"
              placeholder="请描述处理方案..."
            />
          </div>

          {/* 更换配件 */}
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              <Package size={14} className="inline mr-1" />
              更换配件
            </label>
            <input
              type="text"
              value={formData.parts_replaced}
              onChange={e => setFormData({ ...formData, parts_replaced: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
              placeholder="如有更换配件，请填写配件名称..."
            />
          </div>

          {/* 维修费用 */}
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              <DollarSign size={14} className="inline mr-1" />
              维修费用 (元)
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={formData.repair_cost}
              onChange={e => setFormData({ ...formData, repair_cost: e.target.value === '' ? '' : Number(e.target.value) })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none bg-white text-slate-900"
              placeholder="0.00"
            />
          </div>

          {/* 维修结果说明 */}
          <div>
            <label className="block text-sm font-medium text-slate-700 mb-1">
              <FileCheck size={14} className="inline mr-1" />
              维修结果说明
            </label>
            <textarea
              value={formData.result_notes}
              onChange={e => setFormData({ ...formData, result_notes: e.target.value })}
              className="w-full px-3 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-blue-500 outline-none h-20 bg-white text-slate-900"
              placeholder="请填写维修结果说明..."
            />
          </div>
        </div>

        {/* 状态操作按钮 */}
        <div className="grid grid-cols-2 gap-4 pt-4 border-t border-slate-100">
          <button
            onClick={() => handleStatusUpdate('维修中')}
            disabled={ticket.status_name === '维修中'}
            className={`flex flex-col items-center justify-center p-4 border-2 rounded-xl transition-all
              ${ticket.status_name === '维修中'
                ? 'border-amber-500 bg-amber-50 text-amber-700 cursor-default ring-2 ring-amber-200'
                : 'border-slate-200 hover:border-amber-400 hover:bg-amber-50 text-slate-600 hover:text-amber-700'
              }`}
          >
            <Wrench size={24} className="mb-1" />
            <span className="font-bold text-sm">开始维修</span>
          </button>

          <button
            onClick={() => handleStatusUpdate('已完成')}
            disabled={ticket.status_name === '已完成'}
            className="flex flex-col items-center justify-center p-4 border-2 border-slate-200 rounded-xl hover:border-emerald-400 hover:bg-emerald-50 text-slate-600 hover:text-emerald-700 transition-all"
          >
            <FileCheck size={24} className="mb-1" />
            <span className="font-bold text-sm">维修完成</span>
          </button>
        </div>

        {/* 保存按钮 */}
        <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-slate-600 hover:bg-slate-100 rounded-lg font-medium text-sm transition-colors"
          >
            取消
          </button>
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg font-medium text-sm hover:bg-indigo-700 transition-colors shadow-sm disabled:opacity-50"
          >
            <Save size={16} />
            {isSaving ? '保存中...' : '保存详情'}
          </button>
        </div>
      </div>
    </Modal>
  );
};

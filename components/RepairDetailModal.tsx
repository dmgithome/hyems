import React, { useState, useEffect, useRef } from 'react';
import { Modal } from './Modal';
import { RepairTicketExtended, RepairCategory, EntityType } from '../types';
import { api } from '../services/api';
import { Wrench, FileCheck, HardDrive, Code, UserX, HelpCircle, DollarSign, Package, FileText, Save } from 'lucide-react';
import { DetailCustomFields } from './DetailCustomFields';
import { AttachmentPanel } from './AttachmentPanel';
import { toast } from 'sonner';
import { OLD_PART_DISPOSAL_LABELS, ISSUE_STATUS_LABELS } from '../shared/domain/inventory';
import type { MaterialIssue } from '../types';
import { RepairSiteSection } from './site/RepairSiteSection';
import { UserPicker } from './UserPicker';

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
      className={`ew-card ${hasContent === null ? 'opacity-0' : ''}`}
      style={{ background: 'var(--ew-surface-low)' }}
    >
      <h4 className="text-sm font-bold mb-3" style={{ color: 'var(--ew-text-primary)' }}>扩展信息</h4>
      <DetailCustomFields
        entityType={entityType}
        record={record}
        location="DETAIL_EXTENDED"
      />
    </div>
  );
};

// 领用配件（S5 需求 7）：本工单的维修领用与旧件交回情况；领用在「领用」页面或手机端维修工单内操作
const IssuedPartsSection: React.FC<{ ticketId: number }> = ({ ticketId }) => {
  const [issues, setIssues] = useState<MaterialIssue[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    api.getMaterialIssues({ repair_ticket_id: ticketId })
      .then((list) => { if (!cancelled) setIssues(list); })
      .catch(() => { if (!cancelled) setIssues(null); }); // 无领用查看权限时不显示
    return () => { cancelled = true; };
  }, [ticketId]);

  if (issues === null) return null;
  const lines = issues.flatMap((i) => i.lines.map((l) => ({ ...l, issue_no: i.issue_no, issue_status: i.status })));

  return (
    <div className="ew-card space-y-2" style={{ background: 'var(--ew-surface-low)' }}>
      <div className="flex items-center justify-between">
        <h4 className="text-sm font-bold" style={{ color: 'var(--ew-text-primary)' }}><Package size={14} className="inline mr-1" />领用配件</h4>
        <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>在「领用」页面或手机端维修领用</span>
      </div>
      {lines.length === 0 ? (
        <div className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>本工单还没有领用记录</div>
      ) : (
        <table className="ew-table w-full text-xs">
          <thead>
            <tr>
              <th className="text-left">领用单</th>
              <th className="text-left">物料</th>
              <th className="text-left">序列号 / 数量</th>
              <th className="text-right">已退</th>
              <th className="text-left">旧件</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td className="font-mono">{l.issue_no}{l.issue_status === 'REVERSED' ? `（${ISSUE_STATUS_LABELS.REVERSED}）` : ''}</td>
                <td>{l.model_name}</td>
                <td className="font-mono">{l.serial_number || `× ${l.quantity}`}</td>
                <td className="text-right">{l.returned_quantity || 0}</td>
                <td>
                  {l.old_part_disposal === 'NONE'
                    ? '无旧件'
                    : `${l.old_part_sn ? `${l.old_part_sn} · ` : ''}${OLD_PART_DISPOSAL_LABELS[l.old_part_disposal]} · ${l.old_part_received_at ? '已交回' : '待交回'}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
};

interface RepairDetailModalProps {
  isOpen: boolean;
  onClose: () => void;
  ticket: RepairTicketExtended | null;
  onUpdate: () => void;
}

interface RepairFormData {
  technician_id: number | null;
  issue_description: string;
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
  const [currentTicket, setCurrentTicket] = useState<RepairTicketExtended | null>(null);
  const [formData, setFormData] = useState<RepairFormData>({
    technician_id: null,
    issue_description: '',
    problem_category: '',
    fault_reason: '',
    solution: '',
    parts_replaced: '',
    repair_cost: '',
    result_notes: '',
  });
  const [isSaving, setIsSaving] = useState(false);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  // 重新打开：原因；返厂工单还要选设备是否再次返厂（null = 未选）
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reopenReason, setReopenReason] = useState('');
  const [reopenAgain, setReopenAgain] = useState<boolean | null>(null);

  // Keep a local ticket snapshot so status updates reflect immediately
  useEffect(() => {
    setCurrentTicket(ticket);
  }, [ticket]);

  const activeTicket = currentTicket;


  // 当 ticket 变化时，初始化表单数据
  useEffect(() => {
    if (activeTicket) {
      setFormData({
        technician_id: activeTicket.technician_id ?? null,
        issue_description: activeTicket.issue_description || '',
        problem_category: activeTicket.problem_category || '',
        fault_reason: activeTicket.fault_reason || '',
        solution: activeTicket.solution || '',
        parts_replaced: activeTicket.parts_replaced || '',
        repair_cost: activeTicket.repair_cost ?? '',
        result_notes: activeTicket.result_notes || '',
      });
    }
  }, [activeTicket]);


  const handleSave = async () => {
    if (!activeTicket) return;

    const issueDescription = formData.issue_description.trim();
    if (!issueDescription) {
      toast.error('请填写故障描述');
      return;
    }
    if (!formData.problem_category) {
      toast.error('请选择问题分类');
      return;
    }
    
    setIsSaving(true);
    try {
      const updated = await api.updateRepair(activeTicket.id, {
        issue_description: issueDescription,
        ...(formData.technician_id !== (activeTicket.technician_id ?? null) ? { technician_id: formData.technician_id } : {}),
        problem_category: formData.problem_category,
        fault_reason: formData.fault_reason || undefined,
        solution: formData.solution || undefined,
        parts_replaced: formData.parts_replaced || undefined,
        repair_cost: formData.repair_cost !== '' ? Number(formData.repair_cost) : undefined,
        result_notes: formData.result_notes || undefined,
      } as any);
      setCurrentTicket(updated);
      onUpdate();
      toast.success('保存成功');
      onClose();
    } catch (e: any) {
      toast.error(e?.message || '保存失败，请重试');
    } finally {
      setIsSaving(false);
    }
  };

  const handleStartRepair = async () => {
    if (!activeTicket) return;
    const issueDescription = formData.issue_description.trim();
    if (!issueDescription) {
      toast.error('请填写故障描述');
      return;
    }

    setIsUpdatingStatus(true);
    try {
      const updated = await api.updateRepair(activeTicket.id, {
        status_name: '维修中',
        ...(formData.technician_id ? { technician_id: formData.technician_id } : {}),
        issue_description: issueDescription,
      } as any);
      setCurrentTicket(updated);
      onUpdate();
      toast.success('已标记为维修中');
    } catch (e: any) {
      toast.error(e?.message || '状态更新失败');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  if (!activeTicket) return null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="维修工单详情" wide>
      <div className="space-y-6">
        {/* 基本信息 - Requirements: 6.3, 6.6 */}
        <div className="ew-card space-y-2" style={{ background: 'var(--ew-surface-low)' }}>
          <div className="flex justify-between">
            <span className="text-[var(--ew-text-muted)]">工单号:</span>
            <span className="font-mono font-medium">{activeTicket.ticket_no}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--ew-text-muted)]">设备:</span>
            <span>{activeTicket.product_name} ({activeTicket.device_sn})</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--ew-text-muted)]">客户:</span>
            <span>{activeTicket.customer_name || 'N/A'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--ew-text-muted)]">创建日期:</span>
            <span>{activeTicket.created_at || 'N/A'}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[var(--ew-text-muted)]">当前状态:</span>
            <span className="font-medium">{activeTicket.status_name}</span>
          </div>
          {/* 基本信息区块自定义字段 - Requirements: 6.3, 6.6 */}
          <DetailCustomFields 
            entityType="REPAIR"
            record={activeTicket}
            location="DETAIL_BASIC"
            className="mt-4 pt-4 border-t border-[var(--ew-outline-soft)]"
          />
        </div>

        {/* 现场运维（S6）：分级、现场 / 返厂、响应与到场时限、挂起、已恢复与院方确认、返厂去向、送修单 */}
        <RepairSiteSection
          ticketId={activeTicket.id}
          onChanged={(site) => {
            setCurrentTicket((prev) => (prev ? { ...prev, status_id: site.status_id, status_name: site.status_name ?? prev.status_name, technician: site.technician ?? prev.technician, technician_id: site.technician_id ?? prev.technician_id, repair_mode: site.repair_mode ?? prev.repair_mode } : prev));
            onUpdate();
          }}
        />

        {/* 扩展信息区块 - Requirements: 6.7, 6.8 */}
        <ExtendedInfoSection
          entityType="REPAIR"
          record={activeTicket}
        />

        <AttachmentPanel entityType="REPAIR" entityId={activeTicket.id} title="维修照片与单据" kinds={['SITE_PHOTO', 'SITE_SIGNATURE', 'OTHER']} defaultKind="SITE_PHOTO" />

        <IssuedPartsSection ticketId={activeTicket.id} />

        {/* 维修详情表单 */}
        <div className="space-y-4">
          {/* 技术员 */}
          <div>
            <label className="ew-label">技术员</label>
            <UserPicker
              value={formData.technician_id}
              onChange={(id) => setFormData({ ...formData, technician_id: id })}
              placeholder={activeTicket.technician && !activeTicket.technician_id ? `历史登记：${activeTicket.technician}（选择在职人员改绑）` : '未指派（接单默认本人）'}
            />
          </div>

          {/* 故障描述 */}
          <div>
            <label className="ew-label">
              <span className="text-[var(--ew-error)]">*</span> 故障描述
            </label>
            <textarea
              value={formData.issue_description}
              onChange={e => setFormData({ ...formData, issue_description: e.target.value })}
              className="w-full ew-input h-20"
              placeholder="请详细描述故障现象..."
            />
          </div>

          {/* 问题分类 */}
          <div>
            <label className="block text-sm font-medium text-[var(--ew-text-secondary)] mb-2">
              <span className="text-[var(--ew-error)]">*</span> 问题分类
            </label>
            <div className="grid grid-cols-2 gap-2">
              {PROBLEM_CATEGORIES.map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setFormData({ ...formData, problem_category: value })}
                  className={`flex items-center gap-2 p-3 border-2 rounded-lg transition-all text-sm ${
                    formData.problem_category === value
                      ? 'border-[var(--ew-secondary)] bg-[var(--ew-secondary-tint)] text-[var(--ew-secondary)]'
                      : 'border-[var(--ew-outline-soft)] text-[var(--ew-text-secondary)]'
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
            <label className="ew-label">
              <FileText size={14} className="inline mr-1" />
              故障原因
            </label>
            <textarea
              value={formData.fault_reason}
              onChange={e => setFormData({ ...formData, fault_reason: e.target.value })}
              className="w-full ew-input h-20"
              placeholder="请描述故障原因..."
            />
          </div>

          {/* 处理方案 */}
          <div>
            <label className="ew-label">
              <Wrench size={14} className="inline mr-1" />
              处理方案
            </label>
            <textarea
              value={formData.solution}
              onChange={e => setFormData({ ...formData, solution: e.target.value })}
              className="w-full ew-input h-20"
              placeholder="请描述处理方案..."
            />
          </div>

          {/* 更换配件 */}
          <div>
            <label className="ew-label">
              <Package size={14} className="inline mr-1" />
              更换配件
            </label>
            <input
              type="text"
              value={formData.parts_replaced}
              onChange={e => setFormData({ ...formData, parts_replaced: e.target.value })}
              className="ew-input"
              placeholder="如有更换配件，请填写配件名称..."
            />
          </div>

          {/* 维修费用 */}
          <div>
            <label className="ew-label">
              <DollarSign size={14} className="inline mr-1" />
              维修费用 (元)
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={formData.repair_cost}
              onChange={e => setFormData({ ...formData, repair_cost: e.target.value === '' ? '' : Number(e.target.value) })}
              className="ew-input"
              placeholder="0.00"
            />
          </div>

          {/* 维修结果说明 */}
          <div>
            <label className="ew-label">
              <FileCheck size={14} className="inline mr-1" />
              维修结果说明
            </label>
            <textarea
              value={formData.result_notes}
              onChange={e => setFormData({ ...formData, result_notes: e.target.value })}
              className="w-full ew-input h-20"
              placeholder="请填写维修结果说明..."
            />
          </div>
        </div>

        {/* 状态操作：接单在这里；关闭只走上方“现场运维”——现场维修“已恢复”后院方确认关闭，返厂维修“返厂完成”登记去向（WP5，一种关闭方式） */}
        {activeTicket.status_id !== 'COMPLETED' && activeTicket.status_id !== 'CANCELLED' && (
          <div className="flex flex-wrap items-center gap-3 pt-4 border-t" style={{ borderColor: 'var(--ew-outline-soft)' }}>
            {activeTicket.status_id === 'PENDING' && (
              <button type="button" onClick={handleStartRepair} disabled={isUpdatingStatus} className="ew-btn-outline ew-btn-sm">
                <Wrench size={14} />
                开始维修
              </button>
            )}
            <span className="text-xs" style={{ color: 'var(--ew-text-muted)' }}>
              {activeTicket.repair_mode === 'ONSITE'
                ? '关闭工单：在上方“现场运维”登记“已恢复”后请院方确认，确认后自动关闭。'
                : '关闭工单：修好后在上方“现场运维”点“返厂完成”，选择去向（送回原医院 / 入库 / 报废）。'}
            </span>
          </div>
        )}

        {activeTicket.status_name === '已完成' && (
          <div className="rounded-lg p-3 space-y-3" style={{ background: 'var(--ew-surface-low)' }}>
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm" style={{ color: 'var(--ew-text-secondary)' }}>
                问题复现时可重新打开，回到维修中{(activeTicket as any).reopen_count ? `（已重新打开 ${(activeTicket as any).reopen_count} 次）` : ''}
              </span>
              {!reopenOpen && (
                <button type="button" className="ew-btn-outline ew-btn-sm" onClick={() => { setReopenOpen(true); setReopenReason(''); setReopenAgain(null); }}>
                  重新打开
                </button>
              )}
            </div>
            {reopenOpen && (
              <div className="space-y-2">
                <textarea className="ew-input w-full" rows={2} placeholder="重新打开的原因（必填）" value={reopenReason} onChange={(e) => setReopenReason(e.target.value)} />
                {activeTicket.repair_mode !== 'ONSITE' && (
                  <div className="flex flex-wrap items-center gap-4 text-sm">
                    <span style={{ color: 'var(--ew-text-secondary)' }}>设备是否再次返厂？</span>
                    <label className="flex items-center gap-1"><input type="radio" checked={reopenAgain === true} onChange={() => setReopenAgain(true)} />是，再次返厂（期间巡查免检）</label>
                    <label className="flex items-center gap-1"><input type="radio" checked={reopenAgain === false} onChange={() => setReopenAgain(false)} />否，改为现场维修</label>
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <button type="button" className="ew-btn-outline ew-btn-sm" disabled={isUpdatingStatus} onClick={() => setReopenOpen(false)}>取消</button>
                  <button
                    type="button"
                    className="ew-btn-primary ew-btn-sm"
                    disabled={isUpdatingStatus || !reopenReason.trim() || (activeTicket.repair_mode !== 'ONSITE' && reopenAgain === null)}
                    onClick={async () => {
                      setIsUpdatingStatus(true);
                      try {
                        setCurrentTicket(await api.reopenRepair(activeTicket.id, reopenReason.trim(), activeTicket.repair_mode !== 'ONSITE' ? Boolean(reopenAgain) : undefined));
                        setReopenOpen(false);
                        onUpdate();
                        toast.success('已重新打开');
                      } catch (e: any) {
                        toast.error(e?.message || '重新打开失败');
                      } finally {
                        setIsUpdatingStatus(false);
                      }
                    }}
                  >
                    确认重新打开
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 保存按钮 */}
        <div className="flex justify-end gap-3 pt-4 border-t" style={{ borderColor: 'var(--ew-outline-soft)' }}>
          <button
            type="button"
            onClick={onClose}
            className="ew-btn-outline"
          >
            取消
          </button>
          <button
            onClick={handleSave}
            disabled={isSaving}
            className="ew-btn-primary disabled:opacity-50"
          >
            <Save size={16} />
            {isSaving ? '保存中...' : '保存详情'}
          </button>
        </div>
      </div>
    </Modal>
  );
};

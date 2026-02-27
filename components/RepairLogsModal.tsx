import React, { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { api } from '../services/api';
import { OperationLog, RepairTicketExtended } from '../types';
import { OperationLogsPanel } from './OperationLogsPanel';
import { toast } from 'sonner';
import { History, RefreshCw } from 'lucide-react';

interface RepairLogsModalProps {
  isOpen: boolean;
  onClose: () => void;
  ticket: RepairTicketExtended | null;
}

export const RepairLogsModal: React.FC<RepairLogsModalProps> = ({ isOpen, onClose, ticket }) => {
  const [logs, setLogs] = useState<OperationLog[]>([]);
  const [loading, setLoading] = useState(false);

  const loadLogs = async () => {
    if (!ticket) return;
    setLoading(true);
    try {
      const data = await api.getOperationLogs({ entityType: 'REPAIR_TICKET', entityId: ticket.id });
      setLogs(data);
    } catch (e: any) {
      setLogs([]);
      toast.error(e?.message || '加载操作记录失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen || !ticket) return;
    setLogs([]);
    loadLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, ticket?.id]);

  if (!ticket) return null;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="维修工单操作记录">
      <div className="space-y-4">
        <div className="bg-slate-50 p-4 rounded-lg border border-slate-200 text-sm">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-slate-700">
              <History size={16} />
              <span className="font-medium">{ticket.ticket_no}</span>
              <span className="text-slate-400">·</span>
              <span className="font-mono text-xs text-slate-500">SN: {ticket.device_sn || '-'}</span>
            </div>
            <button
              type="button"
              onClick={loadLogs}
              disabled={loading}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-slate-300 text-slate-600 bg-white hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw size={14} />
              {loading ? '加载中...' : '刷新'}
            </button>
          </div>
        </div>

        <OperationLogsPanel logs={logs} />
      </div>
    </Modal>
  );
};

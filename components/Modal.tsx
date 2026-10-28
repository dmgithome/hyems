import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  /** 宽版（流程面板等内容较多时） */
  wide?: boolean;
}

export const Modal: React.FC<ModalProps> = ({ isOpen, onClose, title, children, footer, wide }) => {
  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (isOpen) window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 transition-opacity"
      style={{
        background: 'rgba(0, 0, 0, 0.38)',
        backdropFilter: 'blur(10px)',
      }}
    >
      <div
        className={`flex max-h-[90vh] w-full ${wide ? 'max-w-5xl' : 'max-w-2xl'} flex-col overflow-hidden rounded-[1.5rem] border`}
        style={{
          background: 'color-mix(in srgb, var(--ew-surface) 90%, transparent)',
          borderColor: 'var(--ew-outline-soft)',
          boxShadow: 'var(--ew-shadow-lg)',
          backdropFilter: 'blur(20px)',
        }}
      >
        <div className="flex items-center justify-between border-b px-6 py-5" style={{ borderColor: 'var(--ew-outline-soft)' }}>
          <div>
            <div className="ew-kicker">dialog</div>
            <h3 className="mt-1 text-lg font-bold" style={{ color: 'var(--ew-text-primary)' }}>{title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex rounded-full p-2 transition-transform duration-200 hover:-translate-y-[1px]"
            style={{ color: 'var(--ew-text-secondary)' }}
            aria-label="关闭弹窗"
          >
            <X size={18} />
          </button>
        </div>

        <div className="overflow-y-auto p-6 custom-scrollbar">
          {children}
        </div>

        {footer && (
          <div className="flex justify-end gap-3 border-t px-6 py-5" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface-low)' }}>
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

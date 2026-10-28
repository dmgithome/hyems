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

/** 弹窗：外观同 shadcn Dialog（遮罩、圆角卡片、右上角关闭），行为保持原样（Esc 关闭、不锁焦点，便于内嵌下拉与子弹窗） */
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
    <div className="animate-in fade-in-0 fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 duration-150">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`animate-in fade-in-0 zoom-in-95 relative flex max-h-[90vh] w-full ${wide ? 'max-w-5xl' : 'max-w-2xl'} flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-lg duration-150`}
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-6 pb-4">
          <h3 className="text-lg leading-none font-semibold">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="-mt-1 -mr-2 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-70 transition-opacity hover:bg-accent hover:opacity-100"
            aria-label="关闭弹窗"
          >
            <X className="size-4" />
          </button>
        </div>

        <div className="overflow-y-auto px-6 pb-6">
          {children}
        </div>

        {footer && (
          <div className="flex justify-end gap-2 border-t border-border bg-[var(--ew-surface-low)] px-6 py-4">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
};

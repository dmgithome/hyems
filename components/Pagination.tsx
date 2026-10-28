import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

interface PaginationProps {
    currentPage: number;
    totalCount: number;
    pageSize: number;
    onPageChange: (page: number) => void;
}

export const Pagination: React.FC<PaginationProps> = ({ currentPage, totalCount, pageSize, onPageChange }) => {
    const totalPages = Math.ceil(totalCount / pageSize);

    if (totalPages <= 1) return null;

    const renderPageNumbers = () => {
        const pages = [];
        const maxVisible = 5;
        let start = Math.max(1, currentPage - 2);
        let end = Math.min(totalPages, start + maxVisible - 1);

        if (end - start < maxVisible - 1) {
            start = Math.max(1, end - maxVisible + 1);
        }

        for (let i = start; i <= end; i++) {
            pages.push(
                <button
                    key={i}
                    type="button"
                    onClick={() => onPageChange(i)}
                    className={currentPage === i ? 'ew-btn-primary h-9 min-w-9 px-0' : 'ew-btn-outline h-9 min-w-9 px-0'}
                >
                    {i}
                </button>
            );
        }
        return pages;
    };

    const edgeButtonClass = 'inline-flex h-9 w-9 items-center justify-center rounded-full border transition-transform duration-200 hover:-translate-y-[1px] disabled:cursor-not-allowed disabled:opacity-40';

    return (
        <div className="flex flex-col gap-3 border-t px-4 py-4 sm:flex-row sm:items-center sm:justify-between" style={{ borderColor: 'var(--ew-outline-soft)', background: 'var(--ew-surface)' }}>
            <div className="text-sm" style={{ color: 'var(--ew-text-muted)' }}>
                显示 {Math.min((currentPage - 1) * pageSize + 1, totalCount)} - {Math.min(currentPage * pageSize, totalCount)} 条，共 {totalCount} 条
            </div>
            <div className="flex items-center gap-2">
                <button
                    type="button"
                    onClick={() => onPageChange(currentPage - 1)}
                    disabled={currentPage === 1}
                    className={edgeButtonClass}
                    style={{ borderColor: 'var(--ew-outline-soft)', color: 'var(--ew-text-secondary)', background: 'color-mix(in srgb, var(--ew-surface) 88%, transparent)' }}
                >
                    <ChevronLeft size={18} />
                </button>
                <div className="flex gap-2">
                    {renderPageNumbers()}
                </div>
                <button
                    type="button"
                    onClick={() => onPageChange(currentPage + 1)}
                    disabled={currentPage === totalPages}
                    className={edgeButtonClass}
                    style={{ borderColor: 'var(--ew-outline-soft)', color: 'var(--ew-text-secondary)', background: 'color-mix(in srgb, var(--ew-surface) 88%, transparent)' }}
                >
                    <ChevronRight size={18} />
                </button>
            </div>
        </div>
    );
};

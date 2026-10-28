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
                    className={currentPage === i ? 'ew-btn-outline ew-btn-sm min-w-8 font-semibold' : 'ew-btn-subtle ew-btn-sm min-w-8'}
                >
                    {i}
                </button>
            );
        }
        return pages;
    };

    const edgeButtonClass = 'ew-btn-subtle ew-btn-sm gap-1 px-2.5 disabled:cursor-not-allowed disabled:opacity-40';

    return (
        <div className="flex flex-col gap-3 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="text-sm text-muted-foreground">
                显示 {Math.min((currentPage - 1) * pageSize + 1, totalCount)} - {Math.min(currentPage * pageSize, totalCount)} 条，共 {totalCount} 条
            </div>
            <div className="flex items-center gap-1">
                <button
                    type="button"
                    onClick={() => onPageChange(currentPage - 1)}
                    disabled={currentPage === 1}
                    className={edgeButtonClass}
                >
                    <ChevronLeft size={16} /> 上一页
                </button>
                <div className="flex gap-1">
                    {renderPageNumbers()}
                </div>
                <button
                    type="button"
                    onClick={() => onPageChange(currentPage + 1)}
                    disabled={currentPage === totalPages}
                    className={edgeButtonClass}
                >
                    下一页 <ChevronRight size={16} />
                </button>
            </div>
        </div>
    );
};

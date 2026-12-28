import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export const DEFAULT_LIST_PAGE_SIZE = 25;

export function paginateItems<T>(items: T[], page: number, pageSize: number = DEFAULT_LIST_PAGE_SIZE): T[] {
  const safeSize = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize));
  const safePage = Math.min(Math.max(1, Math.floor(page)), totalPages);
  const start = (safePage - 1) * safeSize;
  return items.slice(start, start + safeSize);
}

interface ListPaginationProps {
  page: number;
  pageSize?: number;
  totalItems: number;
  onPageChange: (nextPage: number) => void;
}

/**
 * Conventional pagination control shown only when a list exceeds one page.
 * Avoids infinite/lazy scroll so record totals and navigation remain predictable offline.
 */
export const ListPagination: React.FC<ListPaginationProps> = ({
  page,
  pageSize = DEFAULT_LIST_PAGE_SIZE,
  totalItems,
  onPageChange,
}) => {
  if (totalItems <= pageSize) return null;

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const start = (safePage - 1) * pageSize + 1;
  const end = Math.min(totalItems, safePage * pageSize);

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 px-1 pt-1 text-xs text-slate-600 dark:text-slate-300"
      role="navigation"
      aria-label="List pagination"
    >
      <span className="tabular-nums">
        Showing <strong className="text-[#0A1C3F] dark:text-slate-100">{start}–{end}</strong> of{' '}
        <strong className="text-[#0A1C3F] dark:text-slate-100">{totalItems}</strong>
      </span>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          aria-label="Previous page"
          className="inline-flex items-center gap-1 min-h-[34px] px-3 rounded-full dp-glass-control font-semibold text-[#0A1C3F] dark:text-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
          Prev
        </button>
        <span className="px-2 tabular-nums font-medium">
          {safePage} / {totalPages}
        </span>
        <button
          type="button"
          disabled={safePage >= totalPages}
          onClick={() => onPageChange(safePage + 1)}
          aria-label="Next page"
          className="inline-flex items-center gap-1 min-h-[34px] px-3 rounded-full dp-glass-control font-semibold text-[#0A1C3F] dark:text-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Next
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};

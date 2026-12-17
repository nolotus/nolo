// render/web/ui/Pagination.tsx
import React from "react";
import * as stylex from "@stylexjs/stylex";
import Button from "render/web/ui/Button";
import { paginationStyles } from "./pagination.styles";

export interface PaginationProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  className?: string;
}

export interface PaginationState {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  totalPages: number;
  startItem: number;
  endItem: number;
  pages: (number | "...")[];
}

export function computePaginationState({
  currentPage,
  totalItems,
  pageSize,
}: Pick<PaginationProps, "currentPage" | "totalItems" | "pageSize">): PaginationState | null {
  if (
    !Number.isFinite(totalItems) ||
    !Number.isFinite(pageSize)
  ) {
    return null;
  }
  const safeTotalItems = Math.floor(totalItems);
  const safePageSize = Math.floor(pageSize);
  if (safeTotalItems <= 0 || safePageSize <= 0) {
    return null;
  }

  const totalPages = Math.ceil(safeTotalItems / safePageSize);
  const safeCurrentPage = Number.isFinite(currentPage)
    ? Math.min(totalPages, Math.max(1, Math.floor(currentPage)))
    : 1;
  const startItem = (safeCurrentPage - 1) * safePageSize + 1;
  const endItem = Math.min(safeCurrentPage * safePageSize, safeTotalItems);

  const maxVisiblePages = 5;
  const pages: (number | "...")[] = [];

  if (totalPages <= maxVisiblePages) {
    for (let i = 1; i <= totalPages; i++) {
      pages.push(i);
    }
  } else {
    let start = Math.max(1, safeCurrentPage - 2);
    let end = Math.min(totalPages, start + maxVisiblePages - 1);

    if (end - start + 1 < maxVisiblePages) {
      start = Math.max(1, end - maxVisiblePages + 1);
    }

    if (start > 1) {
      pages.push(1);
      if (start > 2) pages.push("...");
    }

    for (let i = start; i <= end; i++) {
      pages.push(i);
    }

    if (end < totalPages) {
      if (end < totalPages - 1) pages.push("...");
      pages.push(totalPages);
    }
  }

  return {
    currentPage: safeCurrentPage,
    totalItems: safeTotalItems,
    pageSize: safePageSize,
    totalPages,
    startItem,
    endItem,
    pages,
  };
}

export default function Pagination({
  currentPage,
  totalItems,
  pageSize,
  onPageChange,
  className = "",
}: PaginationProps) {
  const state = computePaginationState({ currentPage, totalItems, pageSize });
  if (!state) return null;

  const {
    currentPage: safeCurrentPage,
    totalItems: safeTotalItems,
    totalPages,
    startItem,
    endItem,
    pages,
  } = state;

  const handlePageChange = (page: number) => {
    if (!Number.isFinite(page)) return;
    const targetPage = Math.floor(page);
    if (targetPage < 1 || targetPage > totalPages || targetPage === safeCurrentPage) {
      return;
    }
    onPageChange(targetPage);
  };

  const pageButtonClass = stylex.props(paginationStyles.pageButton).className;

  return (
    <div
      className={[stylex.props(paginationStyles.root).className, className]
        .filter(Boolean)
        .join(" ")}
    >
      <div {...stylex.props(paginationStyles.info)}>
        显示 {startItem}-{endItem} 条，共 {safeTotalItems} 条
      </div>

      <div {...stylex.props(paginationStyles.buttons)}>
        <Button
          variant="secondary"
          size="small"
          disabled={safeCurrentPage <= 1}
          onClick={() => handlePageChange(1)}
          className={pageButtonClass}
        >
          首页
        </Button>

        <Button
          variant="secondary"
          size="small"
          disabled={safeCurrentPage <= 1}
          onClick={() => handlePageChange(safeCurrentPage - 1)}
          className={pageButtonClass}
        >
          上一页
        </Button>

        {pages.map((pageNum, index) =>
          pageNum === "..." ? (
            <span
              key={`ellipsis-${index}`}
              {...stylex.props(paginationStyles.ellipsis)}
            >
              ...
            </span>
          ) : (
            <Button
              key={pageNum}
              variant={pageNum === safeCurrentPage ? "primary" : "secondary"}
              size="small"
              className={pageButtonClass}
              onClick={() => handlePageChange(pageNum)}
              disabled={pageNum === safeCurrentPage}
            >
              {pageNum}
            </Button>
          ),
        )}

        <Button
          variant="secondary"
          size="small"
          disabled={safeCurrentPage >= totalPages}
          onClick={() => handlePageChange(safeCurrentPage + 1)}
          className={pageButtonClass}
        >
          下一页
        </Button>

        <Button
          variant="secondary"
          size="small"
          disabled={safeCurrentPage >= totalPages}
          onClick={() => handlePageChange(totalPages)}
          className={pageButtonClass}
        >
          末页
        </Button>
      </div>
    </div>
  );
}

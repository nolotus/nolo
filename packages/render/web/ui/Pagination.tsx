// render/web/ui/Pagination.tsx
import React from "react";
import * as stylex from "@stylexjs/stylex";
import Button from "render/web/ui/Button";
import pino from "pino";
import { paginationStyles } from "./pagination.styles";

const logger = pino({ name: "Pagination" });

interface PaginationProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  className?: string;
}

export default function Pagination({
  currentPage,
  totalItems,
  pageSize,
  onPageChange,
  className = "",
}: PaginationProps) {
  const totalPages = Math.ceil(totalItems / pageSize);
  const startItem = (currentPage - 1) * pageSize + 1;
  const endItem = Math.min(currentPage * pageSize, totalItems);

  const getPageNumbers = () => {
    const maxVisiblePages = 5;
    const pages: (number | string)[] = [];

    if (totalPages <= maxVisiblePages) {
      for (let i = 1; i <= totalPages; i++) {
        pages.push(i);
      }
    } else {
      let start = Math.max(1, currentPage - 2);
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

    return pages;
  };

  const handlePageChange = (page: number) => {
    if (page === currentPage) return;

    logger.debug({ from: currentPage, to: page }, "Page change requested");
    onPageChange(page);
  };

  if (totalItems === 0) return null;

  const pageButtonClass = stylex.props(paginationStyles.pageButton).className;

  return (
    <div
      className={[stylex.props(paginationStyles.root).className, className]
        .filter(Boolean)
        .join(" ")}
    >
      <div {...stylex.props(paginationStyles.info)}>
        显示 {startItem}-{endItem} 条，共 {totalItems} 条
      </div>

      <div {...stylex.props(paginationStyles.buttons)}>
        <Button
          variant="secondary"
          size="small"
          disabled={currentPage === 1}
          onClick={() => handlePageChange(1)}
          className={pageButtonClass}
        >
          首页
        </Button>

        <Button
          variant="secondary"
          size="small"
          disabled={currentPage === 1}
          onClick={() => handlePageChange(currentPage - 1)}
          className={pageButtonClass}
        >
          上一页
        </Button>

        {getPageNumbers().map((pageNum, index) =>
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
              variant={pageNum === currentPage ? "primary" : "secondary"}
              size="small"
              className={pageButtonClass}
              onClick={() => handlePageChange(pageNum as number)}
              disabled={pageNum === currentPage}
            >
              {pageNum}
            </Button>
          ),
        )}

        <Button
          variant="secondary"
          size="small"
          disabled={currentPage === totalPages}
          onClick={() => handlePageChange(currentPage + 1)}
          className={pageButtonClass}
        >
          下一页
        </Button>

        <Button
          variant="secondary"
          size="small"
          disabled={currentPage === totalPages}
          onClick={() => handlePageChange(totalPages)}
          className={pageButtonClass}
        >
          末页
        </Button>
      </div>
    </div>
  );
}

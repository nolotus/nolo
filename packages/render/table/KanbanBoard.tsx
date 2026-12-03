// packages/render/table/KanbanBoard.tsx
// 看板视图渲染组件：支持水平泳道布局、卡片内联编辑、select 弹层选择、泳道内快速新建卡片与删卡二次确认。

import React, { useState } from "react";
import Button from "render/web/ui/Button";
import ReadOnlyMarkdownContent from "render/web/ui/ReadOnlyMarkdownContent";
import { Check as LuCheck, GripVertical as LuGripVertical, Plus as LuPlus, Trash2 as LuTrash2, X as LuX } from "lucide-react";
import {
    formatKanbanRelativeAge,
    getKanbanFieldIcon,
    getKanbanStatusHeaderInfo,
} from "./kanbanHelpers";
import { isImeComposingKeyEvent } from "./keyboardUtils";
import { selectBadgeColorIndex } from "./selectCellUtils";
import type { SelectCellEditorAnchor } from "./SelectCellEditor";
import { shouldRenderKanbanMarkdownTable } from "./tableView";
import type { KanbanLane } from "./useKanbanBoard";
import type { LongTextCellInfo } from "./LongTextDialog";

const LONG_TEXT_THRESHOLD = 100;

export interface KanbanBoardProps {
    tableId?: string;
    kanbanGroups: KanbanLane[];
    kanbanDetailColumns: any[];
    kanbanDropTargetGroup: string | null;
    draggingRowKey: string | null;
    dropTarget: { rowDbKey: string; position: "before" | "after" } | null;
    editingCell?: { dbKey: string; columnName: string } | null;
    editingValue?: string;
    handleEditingValueChange?: (val: string) => void;
    finishEdit?: (save: boolean) => void;
    handleKeyDown?: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
    handleOpenSelectEditor?: (dbKey: string, columnName: string, anchor: SelectCellEditorAnchor) => void;
    onAddCard?: (laneValue: unknown, title: string) => Promise<void> | void;
    handleKanbanColumnDragOver: (groupValue: string, e: React.DragEvent<HTMLElement>) => void;
    handleKanbanColumnDragLeave: (groupValue: string, e: React.DragEvent<HTMLElement>) => void;
    handleKanbanColumnDrop: (groupValue: string, e: React.DragEvent<HTMLElement>) => void;
    handleKanbanCardDragStart: (dbKey: string, e: React.DragEvent<HTMLElement>) => void;
    handleKanbanCardDragEnd: () => void;
    handleKanbanCardDragOver: (dbKey: string, e: React.DragEvent<HTMLElement>) => void;
    handleKanbanCardDragLeave: (dbKey: string, e: React.DragEvent<HTMLElement>) => void;
    handleKanbanCardDrop: (dbKey: string, groupValue: string, e: React.DragEvent<HTMLElement>) => void;
    handleDeleteRow: (dbKey: string) => void;
    handleStartEdit: (dbKey: string, columnName: string, value: string) => void;
    handleOpenLongText: (payload: LongTextCellInfo) => void;
    currentSpaceId: string | null;
    TableActivityBadge: React.ComponentType<{ row: any; spaceId?: string | null }>;
    primaryColumn: any;
}

export const KanbanBoard: React.FC<KanbanBoardProps> = ({
    tableId,
    kanbanGroups,
    kanbanDetailColumns,
    kanbanDropTargetGroup,
    draggingRowKey,
    dropTarget,
    editingCell = null,
    editingValue = "",
    handleEditingValueChange,
    finishEdit,
    handleKeyDown,
    handleOpenSelectEditor,
    onAddCard,
    handleKanbanColumnDragOver,
    handleKanbanColumnDragLeave,
    handleKanbanColumnDrop,
    handleKanbanCardDragStart,
    handleKanbanCardDragEnd,
    handleKanbanCardDragOver,
    handleKanbanCardDragLeave,
    handleKanbanCardDrop,
    handleDeleteRow,
    handleStartEdit,
    handleOpenLongText,
    currentSpaceId,
    TableActivityBadge,
    primaryColumn,
}) => {
    const [confirmingDeleteKey, setConfirmingDeleteKey] = useState<string | null>(null);
    const [addingLaneKey, setAddingLaneKey] = useState<string | null>(null);
    const [draftCardTitle, setDraftCardTitle] = useState("");
    const [isSubmittingCard, setIsSubmittingCard] = useState(false);

    const cancelQuickAdd = () => {
        setAddingLaneKey(null);
        setDraftCardTitle("");
    };

    const submitQuickAdd = async (laneValue: unknown) => {
        const trimmed = draftCardTitle.trim();
        if (!trimmed || !onAddCard || isSubmittingCard) return;
        setIsSubmittingCard(true);
        try {
            await onAddCard(laneValue, trimmed);
            setDraftCardTitle("");
            setAddingLaneKey(null);
        } finally {
            setIsSubmittingCard(false);
        }
    };

    return (
        <div className="table-page__kanban" data-testid="table-kanban-board">
            {kanbanGroups.map((group) => {
                const isGroupDropTarget = kanbanDropTargetGroup === group.groupValue;
                const headerInfo = getKanbanStatusHeaderInfo(group.groupLabel ?? group.groupValue);
                const isAddingInLane = addingLaneKey === group.groupValue;

                return (
                    <div
                        className={
                            "table-page__kanban-column" +
                            (isGroupDropTarget ? " table-page__kanban-column--drop-target" : "")
                        }
                        key={group.groupValue}
                        data-testid={`kanban-lane-${group.groupLabel ?? group.groupValue}`}
                        onDragOver={(e) => handleKanbanColumnDragOver(group.groupValue, e)}
                        onDragLeave={(e) => handleKanbanColumnDragLeave(group.groupValue, e)}
                        onDrop={(e) => handleKanbanColumnDrop(group.groupValue, e)}
                    >
                        <div className="table-page__kanban-column-header">
                            <div className="table-page__kanban-column-title">
                                <span
                                    className="table-page__kanban-status-badge"
                                    style={{ color: headerInfo.color }}
                                >
                                    {headerInfo.icon}
                                    <span>{group.groupLabel ?? group.groupValue}</span>
                                </span>
                                <span className="table-page__kanban-count-pill">{group.rows.length}</span>
                            </div>
                        </div>

                        <div className="table-page__kanban-cards">
                            {group.rows.length === 0 ? (
                                <div className="table-page__kanban-empty-lane">
                                    暂无卡片
                                </div>
                            ) : (
                                group.rows.map((row: any) => {
                                    const isCardDragging = draggingRowKey === row.dbKey;
                                    const isDropTarget = dropTarget && dropTarget.rowDbKey === row.dbKey;
                                    const dropPos = isDropTarget ? dropTarget.position : null;
                                    const isEditingRow = editingCell?.dbKey === row.dbKey;
                                    const isEditingTitle =
                                        isEditingRow && primaryColumn && editingCell?.columnName === primaryColumn.name;
                                    const isConfirmingDelete = confirmingDeleteKey === row.dbKey;
                                    const titleVal = String(
                                        primaryColumn ? row[primaryColumn.name] ?? "" : row.dbKey
                                    );
                                    const relativeAge = formatKanbanRelativeAge(row);

                                    return (
                                        <div
                                            className={
                                                "table-page__kanban-card" +
                                                (isCardDragging ? " table-page__kanban-card--dragging" : "") +
                                                (dropPos === "before" ? " table-page__kanban-card--drop-before" : "") +
                                                (dropPos === "after" ? " table-page__kanban-card--drop-after" : "")
                                            }
                                            key={row.dbKey}
                                            data-testid={`kanban-card-${row.dbKey}`}
                                            draggable={!isEditingRow}
                                            onDragStart={(e) => {
                                                if (isEditingRow) {
                                                    e.preventDefault();
                                                    return;
                                                }
                                                handleKanbanCardDragStart(row.dbKey, e);
                                            }}
                                            onDragEnd={handleKanbanCardDragEnd}
                                            onDragOver={(e) => handleKanbanCardDragOver(row.dbKey, e)}
                                            onDragLeave={(e) => handleKanbanCardDragLeave(row.dbKey, e)}
                                            onDrop={(e) => handleKanbanCardDrop(row.dbKey, group.groupValue, e)}
                                        >
                                            <div className="table-page__kanban-card-title-row">
                                                <span
                                                    className="table-page__kanban-drag-handle"
                                                    aria-hidden="true"
                                                    title="拖拽移动卡片"
                                                >
                                                    <LuGripVertical size={13} />
                                                </span>

                                                {isEditingTitle ? (
                                                    <input
                                                        type="text"
                                                        autoFocus
                                                        className="table-page__kanban-inline-input table-page__kanban-inline-input--title"
                                                        data-testid="kanban-inline-editor"
                                                        value={editingValue}
                                                        onChange={(e) => handleEditingValueChange?.(e.target.value)}
                                                        onBlur={() => finishEdit?.(true)}
                                                        onKeyDown={(e) => {
                                                            if (isImeComposingKeyEvent(e)) return;
                                                            if (handleKeyDown) {
                                                                handleKeyDown(e);
                                                            } else if (e.key === "Enter") {
                                                                finishEdit?.(true);
                                                            } else if (e.key === "Escape") {
                                                                finishEdit?.(false);
                                                            }
                                                        }}
                                                        onClick={(e) => e.stopPropagation()}
                                                    />
                                                ) : (
                                                    <button
                                                        type="button"
                                                        className="table-page__kanban-card-title-btn"
                                                        onClick={() => {
                                                            setConfirmingDeleteKey(null);
                                                            if (primaryColumn) {
                                                                handleStartEdit(row.dbKey, primaryColumn.name, titleVal);
                                                            }
                                                        }}
                                                        title="点击编辑标题"
                                                    >
                                                        {titleVal.trim() || "未命名记录"}
                                                    </button>
                                                )}

                                                {isConfirmingDelete ? (
                                                    <div className="table-page__kanban-delete-confirm">
                                                        <Button
                                                            variant="danger"
                                                            size="small"
                                                            data-testid={`kanban-confirm-delete-${row.dbKey}`}
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setConfirmingDeleteKey(null);
                                                                handleDeleteRow(row.dbKey);
                                                            }}
                                                            title="确认删除"
                                                            aria-label="确认删除卡片"
                                                        >
                                                            <LuCheck size={12} aria-hidden="true" />
                                                        </Button>
                                                        <Button
                                                            variant="ghost"
                                                            size="small"
                                                            onClick={(e) => {
                                                                e.stopPropagation();
                                                                setConfirmingDeleteKey(null);
                                                            }}
                                                            title="取消删除"
                                                            aria-label="取消删除卡片"
                                                        >
                                                            <LuX size={12} aria-hidden="true" />
                                                        </Button>
                                                    </div>
                                                ) : (
                                                    <Button
                                                        variant="ghost"
                                                        size="small"
                                                        className="table-page__kanban-delete-btn"
                                                        data-testid={`kanban-delete-${row.dbKey}`}
                                                        onClick={(e) => {
                                                            e.stopPropagation();
                                                            setConfirmingDeleteKey(row.dbKey);
                                                        }}
                                                        title="删除卡片"
                                                        aria-label="删除卡片"
                                                    >
                                                        <LuTrash2 size={13} aria-hidden="true" />
                                                    </Button>
                                                )}
                                            </div>

                                            {kanbanDetailColumns.length > 0 && (
                                                <div className="table-page__kanban-card-fields">
                                                    {kanbanDetailColumns.map((column: any) => {
                                                        const rawVal = row[column.name];
                                                        const valStr =
                                                            rawVal === null || rawVal === undefined
                                                                ? ""
                                                                : Array.isArray(rawVal)
                                                                    ? rawVal.join("、")
                                                                    : String(rawVal);
                                                        const isEditingField =
                                                            isEditingRow && editingCell?.columnName === column.name;
                                                        if (!valStr.trim() && !isEditingField) return null;

                                                        const fieldIcon = getKanbanFieldIcon(column.name || column.label);
                                                        const canRenderMarkdownTable = shouldRenderKanbanMarkdownTable(
                                                            tableId,
                                                            valStr
                                                        );
                                                        const isLongText =
                                                            valStr.length > LONG_TEXT_THRESHOLD || valStr.includes("\n");

                                                        return (
                                                            <div
                                                                className="table-page__kanban-field-item"
                                                                key={column.id ?? column.name}
                                                            >
                                                                <span
                                                                    className="table-page__kanban-field-icon"
                                                                    title={column.label || column.name}
                                                                >
                                                                    {fieldIcon}
                                                                </span>
                                                                <div className="table-page__kanban-field-content">
                                                                    {isEditingField ? (
                                                                        <input
                                                                            type="text"
                                                                            autoFocus
                                                                            className="table-page__kanban-inline-input"
                                                                            data-testid="kanban-inline-editor"
                                                                            value={editingValue}
                                                                            onChange={(e) =>
                                                                                handleEditingValueChange?.(e.target.value)
                                                                            }
                                                                            onBlur={() => finishEdit?.(true)}
                                                                            onKeyDown={(e) => {
                                                                                if (isImeComposingKeyEvent(e)) return;
                                                                                if (handleKeyDown) {
                                                                                    handleKeyDown(e);
                                                                                } else if (e.key === "Enter") {
                                                                                    finishEdit?.(true);
                                                                                } else if (e.key === "Escape") {
                                                                                    finishEdit?.(false);
                                                                                }
                                                                            }}
                                                                            onClick={(e) => e.stopPropagation()}
                                                                        />
                                                                    ) : column.type === "select" ? (
                                                                        <button
                                                                            type="button"
                                                                            className={`table-page__select-badge table-page__select-badge--${selectBadgeColorIndex(valStr)} table-page__kanban-select-btn`}
                                                                            onClick={(e) => {
                                                                                e.stopPropagation();
                                                                                if (!handleOpenSelectEditor) return;
                                                                                const rect = e.currentTarget.getBoundingClientRect();
                                                                                handleOpenSelectEditor(row.dbKey, column.name, {
                                                                                    top: rect.top,
                                                                                    left: rect.left,
                                                                                    width: rect.width,
                                                                                    height: rect.height,
                                                                                });
                                                                            }}
                                                                            title={`点击修改 ${column.label || column.name}`}
                                                                        >
                                                                            {valStr}
                                                                        </button>
                                                                    ) : canRenderMarkdownTable ? (
                                                                        <div
                                                                            className="table-page__kanban-markdown"
                                                                            onClick={() =>
                                                                                handleOpenLongText({
                                                                                    dbKey: row.dbKey,
                                                                                    columnName: column.name,
                                                                                    columnLabel: column.label || column.name,
                                                                                    value: valStr,
                                                                                })
                                                                            }
                                                                        >
                                                                            <ReadOnlyMarkdownContent markdown={valStr} />
                                                                        </div>
                                                                    ) : (
                                                                        <span
                                                                            className="table-page__kanban-field-value"
                                                                            onClick={() => {
                                                                                if (isLongText) {
                                                                                    handleOpenLongText({
                                                                                        dbKey: row.dbKey,
                                                                                        columnName: column.name,
                                                                                        columnLabel: column.label || column.name,
                                                                                        value: valStr,
                                                                                    });
                                                                                } else {
                                                                                    handleStartEdit(row.dbKey, column.name, valStr);
                                                                                }
                                                                            }}
                                                                            title={`点击编辑 ${column.label || column.name}`}
                                                                        >
                                                                            {valStr}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}

                                            {(relativeAge || currentSpaceId) && (
                                                <div className="table-page__kanban-card-footer">
                                                    {relativeAge && (
                                                        <span className="table-page__kanban-age">{relativeAge}</span>
                                                    )}
                                                    <TableActivityBadge row={row} spaceId={currentSpaceId} />
                                                </div>
                                            )}
                                        </div>
                                    );
                                })
                            )}
                        </div>

                        {onAddCard && (
                            <div className="table-page__kanban-lane-footer">
                                {isAddingInLane ? (
                                    <div className="table-page__kanban-quick-add-form">
                                        <input
                                            type="text"
                                            autoFocus
                                            className="table-page__kanban-inline-input"
                                            data-testid="kanban-quick-add-input"
                                            placeholder="输入卡片标题，回车创建..."
                                            value={draftCardTitle}
                                            disabled={isSubmittingCard}
                                            onChange={(e) => setDraftCardTitle(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (isImeComposingKeyEvent(e)) return;
                                                if (e.key === "Enter") {
                                                    e.preventDefault();
                                                    void submitQuickAdd(group.value);
                                                } else if (e.key === "Escape") {
                                                    cancelQuickAdd();
                                                }
                                            }}
                                            onBlur={() => {
                                                if (!draftCardTitle.trim()) {
                                                    cancelQuickAdd();
                                                }
                                            }}
                                        />
                                        <div className="table-page__kanban-quick-add-actions">
                                            <Button
                                                variant="primary"
                                                size="small"
                                                data-testid="kanban-quick-add-submit"
                                                disabled={!draftCardTitle.trim() || isSubmittingCard}
                                                onClick={() => void submitQuickAdd(group.value)}
                                            >
                                                添加
                                            </Button>
                                            <Button
                                                variant="ghost"
                                                size="small"
                                                onClick={cancelQuickAdd}
                                            >
                                                取消
                                            </Button>
                                        </div>
                                    </div>
                                ) : (
                                    <Button
                                        variant="ghost"
                                        size="small"
                                        className="table-page__kanban-quick-add-btn"
                                        data-testid={`kanban-quick-add-${group.groupLabel ?? group.groupValue}`}
                                        onClick={() => {
                                            setAddingLaneKey(group.groupValue);
                                            setDraftCardTitle("");
                                        }}
                                    >
                                        <LuPlus size={14} aria-hidden="true" />
                                        <span>新建卡片</span>
                                    </Button>
                                )}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
};

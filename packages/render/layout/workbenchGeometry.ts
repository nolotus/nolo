// render/layout/workbenchGeometry.ts — Workbench responsive 几何纯计算。
export const WORKBENCH_DEFAULT_MIN_SIZE = 320;
export const WORKBENCH_DEFAULT_SEPARATOR_SIZE = 8;

export interface CanWorkbenchSplitInput {
  containerWidth: number;
  primaryMinSize?: number;
  secondaryMinSize?: number;
  separatorSize?: number;
}

const sanitizeMinSize = (value: number, fallback: number): number =>
  Number.isFinite(value) ? Math.max(0, value) : fallback;

/**
 * 纯函数：根据容器宽度与两边最小尺寸约束，判定当前是否具备双栏水平分栏条件。
 * 核心原则：
 * 1. 只有 containerWidth 为有限正数且 >= primaryMin + secondaryMin + separator 时才允许 split。
 * 2. 空间不足或遇到 NaN/Infinity 时自动返回 false，退化为 narrow 单 surface 模式。
 */
export const canWorkbenchSplit = ({
  containerWidth,
  primaryMinSize = WORKBENCH_DEFAULT_MIN_SIZE,
  secondaryMinSize = WORKBENCH_DEFAULT_MIN_SIZE,
  separatorSize = WORKBENCH_DEFAULT_SEPARATOR_SIZE,
}: CanWorkbenchSplitInput): boolean => {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return false;
  }
  const minRequired =
    sanitizeMinSize(primaryMinSize, WORKBENCH_DEFAULT_MIN_SIZE) +
    sanitizeMinSize(secondaryMinSize, WORKBENCH_DEFAULT_MIN_SIZE) +
    sanitizeMinSize(separatorSize, WORKBENCH_DEFAULT_SEPARATOR_SIZE);
  return containerWidth >= minRequired;
};

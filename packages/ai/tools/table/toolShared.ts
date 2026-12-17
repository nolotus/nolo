import { readAndWait, patch, unwrapDbResult, write } from "database/dbSlice";
import { metaKey, rowKey } from "database/keys";
import { DataType } from "create/types";
import { loadTableRows } from "render/table/tableStore";
import type { TableMeta } from "render/table/types";

export const toPreviewJson = (value: unknown, maxLength = 400): string => {
  const limit = Number.isFinite(maxLength) && maxLength > 0 ? Math.floor(maxLength) : 400;
  try {
    const json = JSON.stringify(value, null, 2);
    if (json === undefined) return "undefined";
    return json.length <= limit ? json : `${json.slice(0, limit)}\n…(已截断)…`;
  } catch {
    return "[无法序列化为 JSON]";
  }
};

export const resolveTableIdentity = (
  args: { tenantId?: string; tableId?: string },
  _state?: any
): { tenantId?: string; tableId?: string } => {
  return { tenantId: args?.tenantId, tableId: args?.tableId };
};

export async function loadTableMetaOrThrow(
  thunkApi: any,
  tenantId: string,
  tableId: string
): Promise<TableMeta> {
  const key = metaKey(tenantId, tableId);
  const result = await thunkApi.dispatch(readAndWait(key));
  try {
    const meta = unwrapDbResult(result);
    if (meta) return meta as TableMeta;
  } catch {
    // Format the rejection below, keeping payload.message ahead of error.message.
  }
  throw new Error(result?.payload?.message || result?.error?.message || `找不到表 ${tableId} 的定义。`);
}

export async function ensureRowsLoaded(
  thunkApi: any,
  tenantId: string,
  tableId: string
): Promise<any[]> {
  const result = await thunkApi.dispatch(loadTableRows({ tenantId, tableId }));
  if (!loadTableRows.fulfilled.match(result)) {
    const message =
      (result.payload as any) ||
      result.error?.message ||
      "加载表行失败";
    throw new Error(message);
  }

  const loadedRows = Array.isArray(result?.payload) ? result.payload : [];
  return loadedRows.filter(
    (row: any) => row?.tenantId === tenantId && row?.tableId === tableId && !row?.deletedAt
  );
}

export async function resolveRowOrThrow(
  thunkApi: any,
  args: { tenantId: string; tableId: string; rowId?: string; dbKey?: string }
) {
  const { tenantId, tableId, rowId, dbKey } = args;

  if (!rowId && !dbKey) {
    throw new Error("需要提供 rowId 或 dbKey 才能定位表行。");
  }

  const finalDbKey = dbKey || rowKey.single(tenantId, tableId, String(rowId));
  const readResult = await thunkApi.dispatch(readAndWait(finalDbKey));
  try {
    const row = unwrapDbResult(readResult);
    if (row && !row.deletedAt) return row;
  } catch {
    // Keep the existing fallback lookup on a rejected direct read.
  }

  const rows = await ensureRowsLoaded(thunkApi, tenantId, tableId);
  const found = rows.find((row) => row?.dbKey === finalDbKey || row?.rowId === rowId);
  if (!found) {
    throw new Error(`找不到要操作的行：${rowId || finalDbKey}`);
  }
  return found;
}

export async function writeRow(thunkApi: any, row: any) {
  const result = await thunkApi.dispatch(
    write({
      data: row,
      customKey: row.dbKey,
    })
  );
  try {
    return unwrapDbResult(result);
  } catch {
    throw new Error(result.payload?.message || result.error?.message || "写入表行失败");
  }
}

export async function patchRecord(thunkApi: any, dbKey: string, changes: Record<string, any>) {
  const result = await thunkApi.dispatch(
    patch({
      dbKey,
      changes,
    })
  );
  try {
    return unwrapDbResult(result);
  } catch {
    throw new Error(result.payload?.message || result.error?.message || `更新记录失败：${dbKey}`);
  }
}

export function buildNewRow(
  tenantId: string,
  tableId: string,
  values: Record<string, any>
) {
  const { dbKey, rowId } = rowKey.create(tenantId, tableId);
  const now = new Date().toISOString();
  return {
    dbKey,
    tenantId,
    tableId,
    rowId,
    createdAt: now,
    updatedAt: now,
    type: DataType.TABLE_ROW as const,
    ...values,
  };
}

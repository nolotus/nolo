import { createTokenStatsKey } from "database/keys";
import { readIteratorWindow, type NextvCapableIterator } from "database-engine/batchedIterator";





export interface QueryParams {
  userId: string;
  startTime?: number; // UTC timestamp
  endTime?: number; // UTC timestamp
  model?: string;
  limit?: number;
  offset?: number;
}

export interface TokenStats {
  total: number;
  date: string; // UTC YYYY-MM-DD
  inputTokens: number;
  outputTokens: number;
  cost: number;
}

export interface StatsParams {
  userId: string;
  period: "day";
  startDate: string; // UTC YYYY-MM-DD
  endDate: string; // UTC YYYY-MM-DD
}

// 通用数据库迭代器
const iterateDb = async <T>(
  db: any,
  options: any,
  filter: (v: T) => boolean
): Promise<T[]> => {
  const records: T[] = [];
  const { offset = 0, limit } = options;
  let count = 0;

  if (limit !== undefined && limit <= 0) return records;

  await readIteratorWindow(
    db.iterator({ fillCache: false, ...options }) as NextvCapableIterator,
    {
      batchSize: limit ? Math.min(256, Math.max(1, offset + limit)) : 256,
      onBatch: (chunk) => {
        for (let i = 0; i < chunk.length; i++) {
          const value = chunk[i][1] as T;
          if (filter(value)) {
            if (count >= offset) {
              records.push(value);
              if (limit && records.length >= limit) {
                return false;
              }
            }
            count++;
          }
        }
      },
    },
  );
  return records;
};

/**
 * 获取Token统计数据
 * @param db - 数据库实例
 * @param params.userId - 用户ID
 * @param params.startDate - 开始日期 YYYY-MM-DD (UTC)
 * @param params.endDate - 结束日期 YYYY-MM-DD (UTC)
 * @param params.period - 统计周期,目前支持 "day"
 */
export const getTokenStats = async (
  db: any,
  params: StatsParams
): Promise<TokenStats[]> => {
  const { userId, startDate, endDate } = params;

  // 统计数据按UTC日期(00:00:00)存储
  const startKey = createTokenStatsKey(userId, startDate);
  const endKey = createTokenStatsKey(userId, endDate);

  const records = await iterateDb<TokenStats>(
    db,
    {
      gte: startKey,
      lte: endKey,
    },
    (record) => Boolean(record?.total)
  );

  return records;
};


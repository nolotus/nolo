export interface BatchOp {
    type: "put" | "del";
    key: string;
    value?: any;
}

export class MemoryDB {
    private data = new Map<string, any>();

    async get(key: string): Promise<any> {
        if (this.data.has(key)) {
            return this.data.get(key);
        }
        throw new Error("NotFound");
    }

    async put(key: string, value: any): Promise<void> {
        this.data.set(key, value);
    }

    async del(key: string): Promise<void> {
        this.data.delete(key);
    }

    private async applyBatch(ops: BatchOp[]): Promise<void> {
        for (const op of ops) {
            if (op.type === "put") {
                this.data.set(op.key, op.value);
            } else {
                this.data.delete(op.key);
            }
        }
    }

    batch(ops?: BatchOp[]) {
        if (Array.isArray(ops)) {
            return this.applyBatch(ops);
        }

        const bufferedOps: BatchOp[] = [];
        return {
            put: (key: string, value: any) => {
                bufferedOps.push({ type: "put", key, value });
            },
            del: (key: string) => {
                bufferedOps.push({ type: "del", key });
            },
            write: async () => {
                await this.applyBatch(bufferedOps);
            },
        };
    }

    async *iterator(options: { gt?: string; gte?: string; lte?: string; lt?: string; reverse?: boolean; keys?: boolean; values?: boolean; limit?: number } = {}): AsyncIterableIterator<[string, any]> {
        const { gt, gte, lte, lt, reverse, values, limit } = options;
        let remaining = Infinity;
        if (typeof limit === "number") {
            if (!Number.isFinite(limit)) {
                remaining = limit === Number.POSITIVE_INFINITY ? Infinity : 0;
            } else if (limit >= 0) {
                remaining = Math.floor(limit);
            } else {
                remaining = limit === -1 ? Infinity : 0;
            }
        }
        if (remaining === 0) return;

        const keys: string[] = [];
        for (const key of this.data.keys()) {
            if (gt !== undefined && key <= gt) continue;
            if (gte !== undefined && key < gte) continue;
            if (lte !== undefined && key > lte) continue;
            if (lt !== undefined && key >= lt) continue;
            keys.push(key);
        }
        keys.sort();
        if (reverse) {
            keys.reverse();
        }

        let yielded = 0;
        for (const key of keys) {
            if (yielded >= remaining) break;
            yielded += 1;
            const value = values === false ? undefined : this.data.get(key);
            yield [key, value] as [string, any];
        }
    }

    // Helper for tests
    dump() {
        return Object.fromEntries(this.data);
    }

    clear() {
        this.data.clear();
    }
}

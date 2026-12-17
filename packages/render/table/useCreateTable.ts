import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "app-contracts/routing";
import { useTranslation } from "app-contracts/i18n/react";
import { toast } from "app-contracts/toast"
import { useAppDispatch } from "app/store";
import { useUserId } from "identity";
import { createTable, addRow } from "./tableStore";
import { buildRoutableContentPath } from "create/space/contentKeyUtils";

interface UseCreateTableOptions {
    onSuccess?: (dbKey?: string) => void;
}

interface CreateNewTableParams {
    spaceId?: string;
    categoryId?: string;
    onCreated?: (dbKey: string) => void | Promise<void>;
}

export const useCreateTable = (options?: UseCreateTableOptions) => {
    const { onSuccess } = options || {};
    const dispatch = useAppDispatch();
    const navigate = useNavigate();
    const { t } = useTranslation();
    const userId = useUserId();
    const [isCreating, setIsCreating] = useState(false);
    const creatingRef = useRef(false);
    const mountedRef = useRef(true);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const createNewTable = useCallback(async ({ spaceId, categoryId, onCreated }: CreateNewTableParams = {}) => {
        if (creatingRef.current) return;
        if (!userId) {
            toast.error(t("space:userNotFound", "未找到用户信息，无法创建表格"));
            return;
        }

        creatingRef.current = true;
        setIsCreating(true);
        try {
            // 1. 创建表格 Meta
            const dbKey = await dispatch(
                createTable({
                    spaceId,
                    categoryId,
                    title: t("space:newTable", "新建表格"),
                    withDefaultRows: false,
                })
            ).unwrap();

            // 从 dbKey (meta-tenantId-tableId) 中提取 tableId
            const parts = dbKey.split("-");
            const tableId = parts.slice(2).join("-");

            // 2. 添加初始行
            await dispatch(
                addRow({
                    tenantId: userId,
                    tableId,
                    values: { title: "示例数据", note: "这是自动生成的记录" },
                })
            ).unwrap();

            // 3. 成功与创建回调（关闭菜单、关联项目等）
            if (onCreated) {
                await onCreated(dbKey);
            }
            onSuccess?.(dbKey);

            // 4. 导航到内容的规范路径；所属空间保留在表格记录中
            const tablePath = `${buildRoutableContentPath({ contentKey: dbKey, spaceId })}?edit=true`;
            navigate(tablePath);
        } catch (error) {
            console.error("Failed to create table:", error);
            toast.error(t("space:createFailed", "创建表格失败"));
        } finally {
            creatingRef.current = false;
            if (mountedRef.current) {
                setIsCreating(false);
            }
        }
    }, [dispatch, navigate, userId, t, onSuccess]);

    return {
        createNewTable,
        isCreating,
    };
};

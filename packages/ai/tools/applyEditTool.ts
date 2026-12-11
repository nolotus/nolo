import { toErrorMessage } from "core/errorMessage";
import { buildToolRequestHeaders, getToolBaseUrl } from "./toolApiClient";

type EditMatchOptions = {
    occurrence?: number;
    expectedMatches?: number;
    replaceAll?: boolean;
};

export type ApplyEdit =
    | (EditMatchOptions & {
        type: "replace";
        oldText: string;
        newText: string;
    })
    | (EditMatchOptions & {
        type: "insertBefore";
        anchor: string;
        content: string;
    })
    | (EditMatchOptions & {
        type: "insertAfter";
        anchor: string;
        content: string;
    })
    | (EditMatchOptions & {
        type: "delete";
        oldText: string;
    });

export type ApplyEditArgs = {
    filePath: string;
    edits: ApplyEdit[];
};

export const applyEditFunctionSchema = {
    name: "applyEdit",
    description:
        "Preferred partial file edit by exact text match (readFile first). Fails on multiple matches unless occurrence (1-based) or replaceAll=true; expectedMatches asserts count.",
    parameters: {
        type: "object",
        properties: {
            filePath: { type: "string", description: "Relative file path inside workspace root." },
            edits: {
                type: "array",
                description: "Sequential exact-text edits.",
                items: {
                    type: "object",
                    oneOf: [
                        {
                            properties: {
                                type: { const: "replace" },
                                oldText: { type: "string" },
                                newText: { type: "string" },
                                occurrence: { type: "number" },
                                expectedMatches: { type: "number" },
                                replaceAll: { type: "boolean" },
                            },
                            required: ["type", "oldText", "newText"],
                        },
                        {
                            properties: {
                                type: { const: "insertBefore" },
                                anchor: { type: "string" },
                                content: { type: "string" },
                                occurrence: { type: "number" },
                                expectedMatches: { type: "number" },
                                replaceAll: { type: "boolean" },
                            },
                            required: ["type", "anchor", "content"],
                        },
                        {
                            properties: {
                                type: { const: "insertAfter" },
                                anchor: { type: "string" },
                                content: { type: "string" },
                                occurrence: { type: "number" },
                                expectedMatches: { type: "number" },
                                replaceAll: { type: "boolean" },
                            },
                            required: ["type", "anchor", "content"],
                        },
                        {
                            properties: {
                                type: { const: "delete" },
                                oldText: { type: "string" },
                                occurrence: { type: "number" },
                                expectedMatches: { type: "number" },
                                replaceAll: { type: "boolean" },
                            },
                            required: ["type", "oldText"],
                        },
                    ],
                },
            },
        },
        required: ["filePath", "edits"],
    },
};

function assertValidArgs(args: ApplyEditArgs): void {
    if (!args.filePath || typeof args.filePath !== "string") {
        throw new Error("应用代码编辑失败：必须提供有效的 filePath 字符串。");
    }
    if (!Array.isArray(args.edits) || args.edits.length === 0) {
        throw new Error("应用代码编辑失败：edits 必须是非空数组。");
    }
}

export async function applyEditFunc(
    args: ApplyEditArgs,
    thunkApi: any,
    context?: { parentMessageId?: string; signal?: AbortSignal; toolRunId?: string; agentKey?: string; userInput?: string }
): Promise<{ rawData: any; displayData?: string }> {
    assertValidArgs(args);

    const { filePath, edits } = args;
    

    try {
        const baseUrl = getToolBaseUrl(thunkApi);

        if (!baseUrl) {
            throw new Error("应用代码编辑失败：无法获取 applyEdit 服务器地址。");
        }

        const apiUrl = `${baseUrl.replace(/\/+$/, "")}/api/apply-edit`;
        const response = await fetch(apiUrl, {
            method: "POST",
            headers: buildToolRequestHeaders(thunkApi, {
                withAuth: true,
                agentKey: context?.agentKey,
            }),
            signal: context?.signal,
            body: JSON.stringify({ filePath, edits }),
        });

        const textBody = await response.text();
        let data: any = {};
        try {
            data = textBody ? JSON.parse(textBody) : {};
        } catch {
            // ignore JSON parse error
        }

        if (!response.ok || data?.error) {
            const errMsg =
                data?.error ||
                `applyEdit API 请求失败，状态码: ${response.status}. 响应: ${textBody}`;
            console.error("applyEdit API Error:", errMsg);
            throw new Error(errMsg);
        }

        return {
            rawData: {
                applied: true,
                filePath,
                editCount: edits.length,
                response: data,
            },
            displayData: `✅ 已成功对文件应用 ${edits.length} 个精确片段编辑: ${filePath}`,
        };
    } catch (error: any) {
        console.error("执行 applyEdit 时发生错误:", error);
        throw new Error(
            `应用代码编辑到文件 (${filePath}) 失败：${toErrorMessage(error)}`
        );
    }
}

// 文件路径: ai/chat/sseClient.native.ts
// React Native 版 SSE 客户端实现 - 使用 react-native-sse

import EventSource from 'react-native-sse';

export interface SSEClientOptions {
    url: string;
    method: 'POST';
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
    onMessage: (data: string) => void;
    onError: (error: Error) => void;
    onComplete: () => void;
    EventSourceImpl?: typeof EventSource;
}

/**
 * React Native 版 SSE 客户端
 * 使用 react-native-sse 库实现
 */
export async function createSSEClient(options: SSEClientOptions): Promise<void> {
    const {
        url,
        method,
        headers,
        body,
        signal,
        onMessage,
        onError,
        onComplete,
        EventSourceImpl = EventSource,
    } = options;

    if (signal?.aborted) {
        onComplete();
        return;
    }

    return new Promise<void>((resolve) => {
        const es = new EventSourceImpl(url, {
            method,
            headers: {
                ...headers,
                'Accept': 'text/event-stream',
            },
            body,
            pollingInterval: 0, // 禁用轮询，使用真正的 SSE
        });

        let isCompleted = false;
        let receivedDone = false;

        const onAbort = () => {
            console.log('[SSE Native] Aborted by signal');
            if (!isCompleted) {
                cleanup();
                onComplete();
            }
        };

        const cleanup = () => {
            signal?.removeEventListener('abort', onAbort);
            if (!isCompleted) {
                isCompleted = true;
                es.close();
                resolve();
            }
        };

        // 处理原始消息事件
        es.addEventListener('message', (event: any) => {
            if (event.data) {
                if (String(event.data).trim() === '[DONE]') {
                    receivedDone = true;
                }
                // react-native-sse 返回的是已解析的单行数据
                // 需要包装成 SSE 格式以便 parseMultilineSSE 处理
                onMessage(`data: ${event.data}\n\n`);
            }
        });

        // 处理打开事件
        es.addEventListener('open', () => {
            console.log('[SSE Native] Connection opened');
        });

        // 处理错误
        es.addEventListener('error', (event: any) => {
            console.error('[SSE Native] Error:', event);
            if (isCompleted) return;

            // 仅当已收到 [DONE]（或事件消息含 [DONE]）时视为正常结束；
            // xhrStatus === 0 且未收到 [DONE] 必须上报网络中断错误而非静默成功。
            if (receivedDone || event?.message?.includes('[DONE]')) {
                cleanup();
                onComplete();
                return;
            }

            const message =
                event?.message ||
                (event?.xhrStatus === 0
                    ? 'SSE connection dropped unexpectedly'
                    : 'SSE connection error');
            cleanup();
            onError(new Error(message));
        });

        // 处理关闭事件
        es.addEventListener('close', () => {
            console.log('[SSE Native] Connection closed');
            if (!isCompleted) {
                cleanup();
                onComplete();
            }
        });

        // 处理 abort signal
        if (signal) {
            signal.addEventListener('abort', onAbort);
        }
    });
}

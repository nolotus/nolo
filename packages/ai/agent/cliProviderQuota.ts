// packages/ai/agent/cliProviderQuota.ts
//
// CLI provider 配额/限额文本识别 —— 浏览器安全模块（单一真源）。
//
// 为什么单列一个文件：`detectCliProviderQuotaLimit` 是纯字符串匹配，但它原本住在
// `cliExecutor.ts` 里；后者静态 import `child_process` / `node:fs` / `node:path`
// 等 Node 内置模块。Web 侧的消息构建（`streamTurnMessageBuild.ts:22`）只需要这个
// 纯函数，值导入整条边会把 `cliExecutor.ts` + `connector/cliProcessEnv.ts` 拖进
// 浏览器 bundle，Bun 打包直接 fail：
//   error: Browser build cannot import Node.js module: "child_process"
//
// 因此：纯逻辑放这里（只依赖浏览器安全的 `./cliProviders` 类型），Node 侧由
// `cliExecutor.ts` 重新导出，导出面与行为保持不变。
import type { CliProvider } from "./cliProviders";

/**
 * 快速检测给定 CLI provider 的输出是否表明配额/限额（rate limit / quota exceeded）。
 * 这是“快速发现是限额的”核心，用于实现 PM 选 opencode → 限额 → 立刻换另一个派发。
 *
 * 改进：优先检查 stderr，模式更具体以避免误判正常讨论 "quota" 的情况。
 */
export function detectCliProviderQuotaLimit(
  provider: CliProvider,
  stdout: string,
  stderr: string,
  exitCode: number | null,
): { limited: boolean; message?: string } {
  const stderrText = String(stderr || "");
  const stdoutText = String(stdout || "");
  const combined = stderrText + "\n" + stdoutText;

  const isQuotaText = (text: string) => {
    const t = text.toLowerCase();
    // 严格模式：只认明确的错误/额度耗尽信号，避免业务代码中提到 quota 被误判
    const strongPatterns = [
      /quota (exceeded|reached|limit|used up|insufficient|hit)/i,
      /usage limit (reached|exceeded|hit)/i,
      /weekly usage limit/i,
      /rate.?limit (exceeded|reached|hit)/i,
      /\b429\b.*(limit|quota|rate)/i,
      /too many request/i,
      /no (more|remaining) (credit|quota|usage)/i,
      /plan limit|membership limit/i,
      /daily limit|hourly limit reached/i,
      /limit reached.*reset/i,
      /resets in .* days/i,  // from real opencode error
    ];
    for (const re of strongPatterns) {
      if (re.test(t)) return true;
    }
    return false;
  };

  // Prefer stderr for error signals
  if (isQuotaText(stderrText)) {
    return { limited: true, message: `quota/rate limit signal from ${provider} (stderr)` };
  }
  if (isQuotaText(combined)) {
    return { limited: true, message: `quota/rate limit signal from ${provider}` };
  }
  return { limited: false };
}

/**
 * Host-neutral 工具使用纪律指引 —— 单一真值。
 *
 * 提炼自 2026-09-15 的系统操作类会话复盘（失败模式与具体领域无关）：
 * - 凭记忆直接调用外部接口/键名/路径（应“先验证存在性再调用”）；
 * - 输出卫生不足：2>&1 混流、复合命令退出码掩蔽、exit 0 也可能带错；
 * - 一次性探针/监控脚本对热插拔不做容错，未捕获异常直接崩溃；
 * - 调用失败原因不明时直觉性重试（应先检查副作用与状态变化）。
 *
 * 由工具驱动指令表（ai/agent/toolGuidedSections，triggerTools: execShell）
 * 注入；web/server 的 buildSystemPrompt 与 desktop/CLI 的 localLoop 共用同一
 * 份 —— 两条装配线各自手写会静默漂移（与 memoryUseGuidance 同款理由）。
 */
export const TOOL_USE_GUIDANCE = `--- 工具使用纪律 ---
- 调用外部接口/关键路径前先验证存在性（\`--help\` / 列目录）；避免 \`2>&1\` 混流，逐关键步核退出码与输出错误（exit 0 也可能有错）。
- 探针循环加异常兜底；失败原因不明先查副作用与状态再重试；外部等待用真探针（满足/失败/超时退出唤醒），禁只查一次等追问。
- 包安装/升级/卸载类命令（winget/apt/brew/msiexec/installer 等）耗时长且可能仍在后台跑完：用 \`execShell(background:true)\` 或 tracked task 运行，不前台同步等；完成后用版本/列表命令（如 \`winget list\`）核对——同步等待超时可能返回 exit 124 但安装实际已成功。`;

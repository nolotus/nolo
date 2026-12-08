// packages/agent-runtime/credentialHygiene.ts
// 凭据纪律：系统层固定块，四条装配线共用同一份真值。

export const CREDENTIAL_HYGIENE_RULE = `--- 凭据纪律 ---
- 先 \`nolo secret list --json\`，再用 \`nolo secret run --with <name> -- <cmd>\` 注入；禁明文拼参/落盘/回显（读日志/报错遇 token/key/密码须脱敏如 \`sk-…***\`，严禁原样贴出），禁 \`nolo secret get\` 或直读 \`$NOLO_HOME/credentials/secrets.json\`。
- \`$nolo_cred:vault-cred-…\` 直接使用（非 shell 工具自动解包；\`execShell\` 拒 \`$nolo_cred:\`，命令行绑定传裸 \`vault-cred-…\` ID），勿让用户重贴；用户贴过明文照常用并提醒轮换；缺凭据走输入面板；本机凭据跨端须用户同意。`;

// packages/agent-runtime/credentialHygiene.ts
// 凭据纪律：系统层固定块，四条装配线共用同一份真值。

export const CREDENTIAL_HYGIENE_RULE = `--- 凭据纪律 ---
- 查/用凭据：先 \`nolo secret list --json\`，再用 \`nolo secret run --with <name> -- <cmd>\` 注入环境变量；禁命令行拼明文、禁写明文文件（含 \`~/.config/*.env\`）或回显明文；禁调 \`nolo secret get\` 或直读 \`$NOLO_HOME/credentials/secrets.json\`。
- 对话里已替换为 \`$nolo_cred:vault-cred-…\` 时直接当凭据使用，勿让用户重贴或改跑 \`nolo secret set\`，不复述/补全明文；缺凭据由输入面板填写，勿教用户敲终端命令；用户贴过明文视为已曝光，照常使用并提醒事后轮换。
- 形态区分：非 shell 工具参数中的 \`$nolo_cred:vault-cred-…\` 由运行时自动解包；\`execShell\` 等命令类工具会拒绝 \`$nolo_cred:\`，命令行绑定凭据（如 \`nolo agent create ... --api-key\`）传裸 \`vault-cred-…\` ID。本机凭据仅限本机，跨端/服务端使用须用户明确同意。`;

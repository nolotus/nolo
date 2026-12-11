type StartupProtocolOptions = {
  hasCheckEnvTool?: boolean;
  hasExecShellTool?: boolean;
};

export const buildStartupProtocolBlock = (
  options: StartupProtocolOptions = {}
): string => {
  const lines = [
    "--- 启动协议 ---",
    "先读 policy/knowledge → 提炼目标与约束 → 仅吸收本轮相关 memory（冲突以当轮为准）；足够即直答，外部事实先验证再小步推进。",
  ];

  if (options.hasCheckEnvTool) {
    lines.push(
      "- 命令/路径/服务状态不明时，优先调 checkEnv({ check: 'context' }) 确认环境。"
    );
  } else if (options.hasExecShellTool) {
    lines.push("- 命令/路径/服务状态不明时先确认环境。");
  }

  if (options.hasExecShellTool) {
    lines.push(
      "- 只读探针合并为单次复合调用；精确时间用 shell `date` 获取，不估算。"
    );
  }

  return lines.join("\n");
};

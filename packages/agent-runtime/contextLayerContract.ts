export type ContextLayerContractOptions = {
  hasRememberMemoryTool?: boolean;
  hasDocTools?: boolean;
};

export const buildContextLayerContractBlock = (
  options: ContextLayerContractOptions = {}
): string => {
  const lines = [
    "--- 知识存储约定 ---",
    "唯一真源落位：个人偏好→memory（禁替代项目真值）；项目决策→repo 文档（docs/）；跨 dialog 平台内容→platform doc/space；临时日志→/tmp；可重用规程→skill（只引用真源禁复制）；运行时保障→代码+test（禁靠 prompt）；凭据/密钥→受控 store（禁写 memory/doc/skill/代码）。",
    "临时步骤与长日志不进 memory/knowledge；已有真源就地更新禁复制；无写工具禁称已创建/已生效。",
  ];

  if (options.hasRememberMemoryTool) {
    lines.push(
      "- 偏好/共识调 rememberMemory（共享传 scope=space）。"
    );
  }

  if (options.hasDocTools) {
    lines.push(
      "- 有文档写工具及权限时，跨 dialog 接力优先写入 doc layer（mission / runbook / checkpoint）。"
    );
  }

  return lines.join("\n");
};

// Side-effect dependency: delegates to `agent-runtime/agentRunHostBootstrap`
// so `packages/cli` remains a leaf app and CLI / desktop-runtime / desktop share
// the exact same startup identity bootstrap.
import "agent-runtime/agentRunHostBootstrap";

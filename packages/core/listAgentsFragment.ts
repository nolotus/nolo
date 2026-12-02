/** Schema-constrained callers may send empty placeholders for all optional fragment fields. */
export function isEmptyListAgentsFragmentRequest(args: {
  fragmentOffset?: unknown;
  fragmentAgentKey?: unknown;
  fragmentDigest?: unknown;
}): boolean {
  return (args.fragmentOffset === undefined || args.fragmentOffset === 0) &&
    (args.fragmentAgentKey === undefined || args.fragmentAgentKey === "") &&
    (args.fragmentDigest === undefined || args.fragmentDigest === "");
}

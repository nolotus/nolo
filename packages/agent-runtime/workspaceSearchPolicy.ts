// Shared infrastructure/build exclusions for workspace text search, including Docker.
//
// NOTE: root-anchored patterns (".git/**", "node_modules/**") only match at
// the search root under glob semantics. Nested dependency trees
// (packages/*/node_modules/**) are therefore ALSO covered by the unanchored
// variants below ("**/node_modules/**" etc.), so a source search inside a
// package does not spend its result budget on vendored docs. rg exclusion
// globs ("--glob !pattern") understand the "**/name/**" form and exclude
// every file under the directory from results (whether rg prunes the
// traversal itself is not relied upon here). The JS fallback's globMatch excludes matching
// files, but its directory walk only prunes a directory when the pattern
// matches the directory path itself ("**/node_modules/**" does not match the
// bare "packages/x/node_modules" rel path), so on the JS path nested trees
// are still walked and filtered per-file rather than pruned.
export const ALWAYS_EXCLUDED_GLOBS: readonly string[] = [
  ".git/**",
  "**/.git/**",
  ".nolo/**",
  "**/.nolo/**",
  "node_modules/**",
  "**/node_modules/**",
  "*.tsbuildinfo",
  "dist/**",
  "build/**",
  "out/**",
  "coverage/**",
  ".next/**",
  ".turbo/**",
  "public/assets/**",
  "*.min.js",
  "*.min.css",
  "*.map",
  "*.lock",
  "bun.lockb",
  "*.ldb",
];

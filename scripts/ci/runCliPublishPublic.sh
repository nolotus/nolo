#!/usr/bin/env bash
# scripts/ci/runCliPublishPublic.sh
#
# 公开仓（nolotus/nolo）CLI npm publish 流水线，由 .github/workflows/cli-publish.yml 调用。
# 与 bun-nolo 的 runCliPublishCi.sh 保持同一套发布语义（validate → prepare → pack →
# smoke install → publish/ promote → dist-tag verify），但**不含 private test 阶段**：
# 公开投影不携带 test suite（Public Projection Phase 1 边界），bun test 回归由
# bun-nolo private CI 在源仓完成后再投影发布。
set -Eeuo pipefail

BUN_BIN="${NOLO_BUN_BIN:-bun}"
NPM_BIN="${NOLO_NPM_BIN:-npm}"
DIST_TAG="${NOLO_CLI_PUBLISH_DIST_TAG:-alpha}"
OUT_DIR="${NOLO_CLI_PUBLISH_OUT_DIR:-.tmp/nolo-cli-publish}"
NPM_PREFIX="${NOLO_CLI_PUBLISH_NPM_PREFIX:-${RUNNER_TEMP:-/tmp}/nolo-cli-prefix}"

log() {
  printf '[nolo-cli-publish-ci] %s\n' "$*" >&2
}

timed_phase() {
  local phase="$1"
  shift
  local started_ms finished_ms status
  started_ms="$("$BUN_BIN" -e 'process.stdout.write(String(Date.now()))')"
  log "phase=${phase} start"
  set +e
  "$@"
  status=$?
  set -e
  finished_ms="$("$BUN_BIN" -e 'process.stdout.write(String(Date.now()))')"
  printf '[nolo-ci-phase] phase=%s status=%s durationMs=%s startedMs=%s finishedMs=%s\n' \
    "$phase" "$status" "$((finished_ms - started_ms))" "$started_ms" "$finished_ms" >&2
  return "$status"
}

require_dist_tag() {
  case "$DIST_TAG" in
    alpha|latest) ;;
    *)
      printf 'Unsupported NOLO_CLI_PUBLISH_DIST_TAG: %s\n' "$DIST_TAG" >&2
      return 1
      ;;
  esac
}

install_dependencies() {
  "$BUN_BIN" install --frozen-lockfile
}

resolve_cli_version() {
  # 注入优先（与 runCliPublishCi.sh 同语义）：否则 package.json 的旧版本会让
  # publish 判定「无新版本」而静默跳过，dist-tag 验证也会比对错误对象。
  if [[ -n "${NOLO_CLI_PUBLISH_VERSION:-}" ]]; then
    printf '%s\n' "$NOLO_CLI_PUBLISH_VERSION"
    return
  fi
  "$BUN_BIN" -p "require('./packages/cli/package.json').version"
}

prepare_staged_package() {
  rm -rf "$OUT_DIR"
  # 版本注入：优先用调用方给的 NOLO_CLI_PUBLISH_VERSION（公开仓 cli-publish.yml 传
  # inputs.version / metadata 声明的版本），未给时退回 packages/cli/package.json。
  #
  # 为什么需要它：main 停止为版本号产生提交之后，projection 里的 package.json
  # 不再是本次发布的版本（它停在 alpha 的版本线上），真正的发布版本只存在于 tag /
  # projection-release-metadata.json 里。没有这条注入，npm 会发出旧版本，而
  # cli-publish.yml 的健康检查（读 package.json）也会跟着失准。
  local version_args=()
  if [[ -n "${NOLO_CLI_PUBLISH_VERSION:-}" ]]; then
    log "injecting CLI publish version: ${NOLO_CLI_PUBLISH_VERSION} (from NOLO_CLI_PUBLISH_VERSION)"
    version_args=(--version "$NOLO_CLI_PUBLISH_VERSION")
  fi
  "$BUN_BIN" ./scripts/release/prepareCliPublishPackage.ts --out-dir "$OUT_DIR" ${version_args[@]+"${version_args[@]}"}
}

assert_no_builtin_dynamic_require() {
  # Bun.build (target=node, format=esm) 使用真实的 createRequire(import.meta.url) 支撑
  # CJS 依赖的 __require(...)，不会触发 esbuild 抛错的 `Dynamic require of "..." is not supported`。
  # 这里做三道产物级硬断言：
  #   1) 绝不含 `Dynamic require of` 抛错 shim；
  #   2) 绝不含 `__require("node:os")`（确保 pino 保持 external）；
  #   3) 只要产物调用了 `__require(`，就必须存在 `createRequire(import.meta.url)` 定义。
  local js_count hits grep_status helper_uses helper_defs
  js_count="$(find "$OUT_DIR" -maxdepth 1 -type f -name '*.js' | wc -l)"
  if [[ "$js_count" -eq 0 ]]; then
    echo "No bundled .js artifacts found in $OUT_DIR; refusing to publish an unverified package." >&2
    return 1
  fi

  # 扫描失败 ≠ 零命中：grep 只接受 0(有命中) / 1(无命中)，其余退出码一律阻断。
  hits="$(
    grep -roE --include='*.js' \
      'Dynamic require of\b|__require[0-9]*\(\s*["'"'"']node:os["'"'"']\s*\)' \
      "$OUT_DIR"
  )" && grep_status=0 || grep_status=$?
  case "$grep_status" in
    0) ;;
    1) hits="" ;;
    *)
      printf 'Dynamic-require gate could not scan %s (grep exit %s); refusing to publish an unverified package.\n' \
        "$OUT_DIR" "$grep_status" >&2
      return 1
      ;;
  esac
  if [[ -n "$hits" ]]; then
    printf 'Dynamic-require gate failed: bundled artifact contains forbidden throwing shim or bundled node:os require:\n' >&2
    printf '%s\n' "$hits" >&2
    printf 'Fix: add that package to PUBLISH_EXTERNAL in packages/cli/buildPublish.ts, then give it a version in the publish manifest (keptDeps + CLI_PUBLISH_DEPENDENCY_ALLOWLIST).\n' >&2
    return 1
  fi

  helper_uses="$(grep -rlE --include='*.js' '\b__require[0-9]*\(' "$OUT_DIR")" && grep_status=0 || grep_status=$?
  if [[ "$grep_status" -gt 1 ]]; then
    printf 'Dynamic-require gate could not scan __require uses in %s (grep exit %s).\n' "$OUT_DIR" "$grep_status" >&2
    return 1
  fi
  if [[ -n "$helper_uses" ]]; then
    helper_defs="$(grep -rlE --include='*.js' 'var __require\s*=\s*(/\*[^*]*\*/\s*)?createRequire\(import\.meta\.url\)' "$OUT_DIR")" && grep_status=0 || grep_status=$?
    if [[ "$grep_status" -gt 1 ]]; then
      printf 'Dynamic-require gate could not verify createRequire backing in %s (grep exit %s).\n' "$OUT_DIR" "$grep_status" >&2
      return 1
    fi
    if [[ -z "$helper_defs" ]]; then
      printf 'Dynamic-require gate failed: __require(...) used without createRequire(import.meta.url) backing in %s.\n' "$OUT_DIR" >&2
      return 1
    fi
  fi
  log "builtin dynamic-require gate: passed across ${js_count} artifact file(s) in $OUT_DIR"
}

pack_staged_package() {
  (
    cd "$OUT_DIR"
    rm -f ./*.tgz
    "$NPM_BIN" pack
  )
}

smoke_install_staged_package() {
  local tarball
  tarball="$(find "$OUT_DIR" -maxdepth 1 -type f -name '*.tgz' | sort | tail -n 1)"
  if [[ -z "$tarball" ]]; then
    echo "No staged CLI tarball found after npm pack." >&2
    return 1
  fi

  rm -rf "$NPM_PREFIX"
  NPM_CONFIG_PREFIX="$NPM_PREFIX" "$NPM_BIN" install -g "$tarball"
  "$NPM_PREFIX/bin/nolo" --version

  # 只有 --version 不够：packages/cli/index.ts 对 -v/--version 提前 process.exit，
  # 永远不加载应用图，上面那行对 __require("<内建>") 这类崩溃完全看不见
  # （0.153.1 就是这么带 3 处 shim 发出去的）。这里无参数 + 非 TTY 跑一次：
  # 该路径先加载应用图、再打印帮助并 exit 0（index.ts 的 args.length === 0 分支），
  # 所以任何非零退出、被信号终止或超时都是真实缺陷，一律阻断（不吞环境噪声：
  # 真出问题会以 exit 70 / Dynamic require 的形式现形）。
  local load_out load_status reason
  load_out="$(timeout 60 "$NPM_PREFIX/bin/nolo" </dev/null 2>&1)" && load_status=0 || load_status=$?
  if printf '%s\n' "$load_out" | grep -q 'Dynamic require of'; then
    echo "staged CLI hit an esbuild builtin shim while loading its app graph:" >&2
    printf '%s\n' "$load_out" >&2
    return 1
  fi
  if [[ "$load_status" -ne 0 ]]; then
    case "$load_status" in
      124) reason="timed out after 60s (app graph load hung)" ;;
      70) reason="unhandled error in CLI main (exit 70)" ;;
      *) if [[ "$load_status" -gt 128 ]]; then
           reason="terminated by signal $((load_status - 128))"
         else
           reason="exit $load_status"
         fi ;;
    esac
    echo "staged CLI failed to load its app graph: ${reason}" >&2
    printf '%s\n' "$load_out" | tail -n 30 >&2
    return 1
  fi
  log "staged CLI loads its app graph (no-arg, non-TTY) and prints help"

  # 0.157.0 事故：crypto-js 的裸子路径只在 TUI 命令图里加载，而上面那条
  # `nolo </dev/null` 是非 TTY → 走帮助分支，永远碰不到它（发布 run 全绿，
  # 用户在真实终端里跑 `nolo` 才崩）。这里额外让 Node 直接加载 TUI 根 chunk，
  # 把 TUI 链也纳入冒烟。判定靶向：只对「模块解析失败/挂起」阻断，避免把
  # TUI 顶层初始化在 CI 环境里的噪声当成发布缺陷。
  # 注意：timed_phase 用 `set +e` 包裹，函数退出状态 = 最后一条语句。
  # 两条门必须显式聚合，否则 TUI 门失败会被命令门的 0 掩盖（等于重开 0.157.0 的洞）。
  local tui_load_status=0 command_load_status=0
  assert_tui_graph_loads_under_node || tui_load_status=$?

  # `nolo --help` 是假门（提前退出、不加载应用图）。agent 命令是 TUI 之外的
  # 第二个懒加载簇，用真实命令覆盖它。
  assert_command_loads_under_node "agent list --help" agent list --help || command_load_status=$?

  [[ "$tui_load_status" -eq 0 && "$command_load_status" -eq 0 ]]
}

assert_tui_graph_loads_under_node() {
  local node_bin cli_dir tui_chunk load_log load_status dynamic_target
  node_bin="${NOLO_NODE_BIN:-node}"

  if ! command -v "$node_bin" >/dev/null 2>&1; then
    log "node not found on PATH; skipping TUI graph load smoke (bun cannot reproduce Node resolver semantics)"
    return 0
  fi
  if ! command -v timeout >/dev/null 2>&1; then
    log "warning: timeout not found; TUI load smoke NOT executed (counted as uncovered, not as passed)"
    return 0
  fi

  cli_dir="$(find "$NPM_PREFIX" -path "*/node_modules/nolo-cli" -type d -print -quit 2>/dev/null || true)"
  if [[ -z "$cli_dir" ]]; then
    echo "TUI graph smoke: cannot find the installed nolo-cli package under $NPM_PREFIX." >&2
    return 1
  fi

  tui_chunk="$(find "$cli_dir" -maxdepth 1 -name 'readlineWorkspace-*.js' -print -quit 2>/dev/null || true)"
  if [[ -z "$tui_chunk" ]]; then
    # 文件改名也不误阻断：从 index.js 里挑一个 TUI 相关的懒加载 chunk。
    # 注意字符类不能收窄成 [A-Za-z0-9_]：真实 chunk 名都带连字符（esbuild hash）。
    dynamic_target="$(grep -oE 'import\("\./[^"]+\.js"\)' "$cli_dir/index.js" 2>/dev/null \
      | grep -iE 'readlineWorkspace' | head -n 1 | sed -E 's/^import\("\.\/([^"]+)"\)$/\1/' || true)"
    if [[ -z "$dynamic_target" ]]; then
      dynamic_target="$(grep -oE 'import\("\./[^"]+\.js"\)' "$cli_dir/index.js" 2>/dev/null \
      | grep -iE 'tui|workspace' | head -n 1 | sed -E 's/^import\("\.\/([^"]+)"\)$/\1/' || true)"
    fi
    if [[ -n "$dynamic_target" ]]; then tui_chunk="$cli_dir/$dynamic_target"; fi
  fi
  if [[ -z "$tui_chunk" || ! -f "$tui_chunk" ]]; then
    log "warning: cannot locate a TUI entry chunk under $cli_dir (renamed?); skipping TUI load smoke"
    return 0
  fi

  load_log="$(mktemp)"
  load_status=0
  timeout 60 "$node_bin" -e '
    const { pathToFileURL } = require("node:url");
    import(pathToFileURL(process.argv[1]).href).then(
      () => process.exit(0),
      (error) => {
        console.error(error && error.stack ? error.stack : String(error));
        process.exit(1);
      }
    );
  ' "$tui_chunk" >"$load_log" 2>&1 || load_status=$?

  if [[ "$load_status" -eq 0 ]]; then
    log "TUI graph root chunk loads under Node: $(basename "$tui_chunk")"
  fi

  if assert_no_node_resolution_failure "$load_log" "$load_status" "TUI graph root chunk"; then
    rm -f "$load_log"
    return 0
  fi
  rm -f "$load_log"
  return 1
}

# 判定口径统一在这里：
# - 模块解析类失败（Cannot find module / Dynamic require / ERR_*MODULE|EXPORT|SPECIFIER|PACKAGE）
#   或 60s 超时 → 阻断发布；
# - 其它非零退出（CLI 在 CI 环境里的初始化噪声）→ 告警不阻断。
# 2026-10-26 教训：`nolo --help` 会提前退出、不加载应用图，拿它当门等于没测。
assert_no_node_resolution_failure() {
  local log_file="$1" status="$2" label="$3"

  if grep -qE 'Cannot find module|Dynamic require of|ERR_[A-Z_]*(MODULE|EXPORT|SPECIFIER|PACKAGE)|ERR_UNSUPPORTED_DIR_IMPORT|ERR_UNKNOWN_FILE_EXTENSION' "$log_file"; then
    echo "${label}: Node cannot resolve this path (status ${status}):" >&2
    tail -n 20 "$log_file" >&2
    return 1
  fi
  if [[ "$status" -eq 124 ]]; then
    echo "${label}: timed out after 60s:" >&2
    tail -n 20 "$log_file" >&2
    return 1
  fi
  if [[ "$status" -ne 0 ]]; then
    log "warning: ${label} exited ${status} for a non-resolution reason; not blocking publish"
    tail -n 10 "$log_file" >&2 || true
  fi
  return 0
}

# 跑一条真实 CLI 命令，覆盖 TUI 之外的懒加载簇（agent 命令图）。
# 实测：`agent list --help` 会加载 agent chunk；`nolo --help` 不会（提前退出）。
assert_command_loads_under_node() {
  local label="$1"
  shift
  local node_bin load_log load_status
  node_bin="${NOLO_NODE_BIN:-node}"

  if ! command -v "$node_bin" >/dev/null 2>&1 || ! command -v timeout >/dev/null 2>&1; then
    log "warning: node/timeout unavailable; command load smoke (${label}) NOT executed (counted as uncovered, not as passed)"
    return 0
  fi

  [[ -x "$NPM_PREFIX/bin/nolo" ]] || {
    echo "command load smoke: missing executable $NPM_PREFIX/bin/nolo" >&2
    return 1
  }

  load_log="$(mktemp)"
  load_status=0
  timeout 60 "$NPM_PREFIX/bin/nolo" "$@" </dev/null >"$load_log" 2>&1 || load_status=$?

  if [[ "$load_status" -eq 0 ]]; then
    log "command loads under Node: nolo ${label}"
  fi

  if assert_no_node_resolution_failure "$load_log" "$load_status" "nolo ${label}"; then
    rm -f "$load_log"
    return 0
  fi
  rm -f "$load_log"
  return 1
}

is_oidc_publish() {
  [[ -n "${ACTIONS_ID_TOKEN_REQUEST_URL:-}" && -n "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:-}" ]]
}

validate_npm_token() {
  local token
  token="$(npm_auth_token)"
  if [[ -n "$token" ]]; then
    NODE_AUTH_TOKEN="$token" \
      "$NPM_BIN" whoami --registry https://registry.npmjs.org/ >/dev/null
    return
  fi

  if is_oidc_publish; then
    log "using GitHub Actions OIDC trusted publishing (no NPM_TOKEN required)"
    return 0
  fi

  echo "GitHub Actions OIDC (id-token: write) or NPM_TOKEN/NODE_AUTH_TOKEN is required for CLI publish." >&2
  return 1
}

validate_cli_version_alignment() {
  # 2026-10-19：守卫收敛到 scripts/release/validateCliVersionSource.ts。
  # 原先「用正则从 cliDownloads.ts 抠版本号并比对 package.json」这段逻辑在
  # 本文件、runCliPublishCi.sh、publishNoloCli.sh、applyCliVersion.ts 各有一份；
  # cliDownloads 改为构建期注入（__NOLO_CLI_VERSION__）后它们全部失配，
  # 把发布链直接打红。同一个错误不该逐份再犯三次。
  "$BUN_BIN" ./scripts/release/validateCliVersionSource.ts
}

verify_published_dist_tag() {
  # npm dist-tag reads are eventually consistent right after publish/tag.
  # Prefer the lightweight dist-tags endpoint with cache-busting headers/query
  # before falling back to `npm view` (which fetches the full packument and
  # can lag behind edge caches for minutes after a publish).
  local version published_tag fallback_tag attempt max_attempts delay_s
  local dist_tags_base dist_tags_url auth_token dist_tags_json
  local -a auth_args=()
  version="$(resolve_cli_version)"
  max_attempts="${NOLO_CLI_PUBLISH_TAG_VERIFY_ATTEMPTS:-180}"
  delay_s="${NOLO_CLI_PUBLISH_TAG_VERIFY_DELAY_S:-5}"
  dist_tags_base="${NOLO_CLI_PUBLISH_DIST_TAGS_URL:-https://registry.npmjs.org/-/package/nolo-cli/dist-tags}"
  auth_token="$(npm_auth_token)"
  if [[ -n "$auth_token" ]]; then
    auth_args=(-H "Authorization: Bearer ${auth_token}")
  fi

  for attempt in $(seq 1 "$max_attempts"); do
    published_tag=""
    if command -v curl >/dev/null 2>&1; then
      dist_tags_url="${dist_tags_base}?_=$(date +%s)-${attempt}-$$"
      dist_tags_json="$(
        curl -fsSL --max-time 10 \
          -H "Cache-Control: no-cache" \
          -H "Pragma: no-cache" \
          ${auth_args[@]+"${auth_args[@]}"} \
          "$dist_tags_url" 2>/dev/null || true
      )"
      if [[ -n "$dist_tags_json" ]]; then
        published_tag="$(
          printf '%s' "$dist_tags_json" | "$BUN_BIN" -e '
            try {
              const tags = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
              const key = process.argv[1];
              if (tags && typeof tags === "object" && Object.hasOwn(tags, key) && typeof tags[key] === "string") {
                process.stdout.write(tags[key]);
              }
            } catch {}
          ' "$DIST_TAG" 2>/dev/null || true
        )"
      fi
      if [[ "$published_tag" == "$version" ]]; then
        log "verified nolo-cli@${DIST_TAG} -> ${published_tag} via dist-tags (attempt ${attempt}/${max_attempts})"
        return 0
      fi
    fi

    if [[ -n "$auth_token" ]]; then
      fallback_tag="$(
        NODE_AUTH_TOKEN="$auth_token" \
          "$NPM_BIN" view "nolo-cli@${DIST_TAG}" version --registry https://registry.npmjs.org/ 2>/dev/null || true
      )"
    else
      fallback_tag="$(
        "$NPM_BIN" view "nolo-cli@${DIST_TAG}" version --registry https://registry.npmjs.org/ 2>/dev/null || true
      )"
    fi
    if [[ -n "$fallback_tag" ]]; then
      published_tag="$fallback_tag"
    fi
    if [[ "$published_tag" == "$version" ]]; then
      log "verified nolo-cli@${DIST_TAG} -> ${published_tag} (attempt ${attempt}/${max_attempts})"
      return 0
    fi
    log "dist-tag lag: nolo-cli@${DIST_TAG} -> ${published_tag:-<empty>} (want ${version}); retry ${attempt}/${max_attempts} in ${delay_s}s"
    sleep "$delay_s"
  done

  echo "Expected nolo-cli@${DIST_TAG} to resolve to ${version}, got ${published_tag:-<empty>} after ${max_attempts} attempts." >&2
  return 1
}

npm_auth_token() {
  # Prefer the repository publish secret over setup-node's ambient auth value.
  printf '%s' "${NPM_TOKEN:-${NODE_AUTH_TOKEN:-}}"
}

publish_or_update_dist_tag() {
  local version published
  version="$(resolve_cli_version)"

  if "$NPM_BIN" view "nolo-cli@$version" version --registry https://registry.npmjs.org/ >/dev/null 2>&1; then
    published=1
  else
    published=0
  fi

  if [[ "$published" == "1" ]]; then
    # 版本已发布过时分两种情况：
    #   a) 该 dist-tag 已指向这个版本 → 本次推送没有产出新版本，直接 return 0
    #      （发版请先 bump packages/cli/package.json 与 cliDownloads.ts）。
    #   b) 该 dist-tag 指向别的版本 → 把已验证版本提升到该渠道（合法，照做）。
    local current_tag_version
    current_tag_version="$(
      "$NPM_BIN" view "nolo-cli@${DIST_TAG}" version \
        --registry https://registry.npmjs.org/ 2>/dev/null || true
    )"
    if [[ "$current_tag_version" == "$version" ]]; then
      log "nolo-cli@$version 已发布且 dist-tag $DIST_TAG 已指向它，本次推送不产出新版本。" >&2
      return 0
    fi
    log "promoting nolo-cli@$version to dist-tag $DIST_TAG (was ${current_tag_version:-<none>})."
    local token
    token="$(npm_auth_token)"
    (
      cd "$OUT_DIR"
      if [[ -n "$token" ]]; then
        NODE_AUTH_TOKEN="$token" \
          "$NPM_BIN" dist-tag add "nolo-cli@$version" "$DIST_TAG" --registry https://registry.npmjs.org/
      else
        env -u NODE_AUTH_TOKEN -u NPM_TOKEN \
          "$NPM_BIN" dist-tag add "nolo-cli@$version" "$DIST_TAG" --registry https://registry.npmjs.org/
      fi
    )
    return
  fi

  local token
  token="$(npm_auth_token)"
  (
    cd "$OUT_DIR"
    if [[ -n "$token" ]]; then
      NODE_AUTH_TOKEN="$token" \
        "$NPM_BIN" publish --access public --tag "$DIST_TAG" --registry https://registry.npmjs.org/
    else
      env -u NODE_AUTH_TOKEN -u NPM_TOKEN \
        "$NPM_BIN" publish --access public --tag "$DIST_TAG" --registry https://registry.npmjs.org/
    fi
  )
}

main() {
  require_dist_tag
  timed_phase "validate-npm-token" validate_npm_token
  timed_phase "validate-cli-version-alignment" validate_cli_version_alignment
  timed_phase "install-dependencies" install_dependencies
  timed_phase "prepare-staged-package" prepare_staged_package
  timed_phase "assert-no-builtin-dynamic-require" assert_no_builtin_dynamic_require
  timed_phase "pack-staged-package" pack_staged_package
  timed_phase "smoke-install-staged-package" smoke_install_staged_package
  timed_phase "publish-or-update-dist-tag" publish_or_update_dist_tag
  timed_phase "verify-published-dist-tag" verify_published_dist_tag
  log "Published nolo-cli@$(resolve_cli_version) with tag $DIST_TAG"
}

main "$@"

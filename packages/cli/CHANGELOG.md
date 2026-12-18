
## 0.264.0 (2026-12-18)

### Features

* **desktop:** add cross-platform OS-as-SSOT autostart option (#1202) ([4e006c7](https://github.com/nolotus/bun-nolo/commit/4e006c7c2165afe23f3dfd9564feb5919b9d5777))
* **release:** enforce disk-truth sys.sqlite auto-mount and blue-green capability parity (#1226) ([7515cce](https://github.com/nolotus/bun-nolo/commit/7515cce5076621c019c57831f12c8337d275ee7c))
* **cli/tui:** scrollbar-free symmetric layout, redesigned tool display, restart fixes ([b09f5e1](https://github.com/nolotus/bun-nolo/commit/b09f5e15aaf1ac26dad4f65077dbaa1cf3a5de9c))
* **memory:** add scope hard filter, low-signal short-circuit, TTL and decay scoring (#1247) ([641b000](https://github.com/nolotus/bun-nolo/commit/641b0001f19ca95b6ec42c3b798fc70d88d7d394))
* **memory:** wire automatic allowedScopes across Web, CLI, Machine & query API (#1256) ([130277b](https://github.com/nolotus/bun-nolo/commit/130277b9945ef0ab31b2ecc9879b8dc751b6f918))
* **memory:** expose scope and expiresAt in /api/memory/list projections (#1268) ([4c89d2f](https://github.com/nolotus/bun-nolo/commit/4c89d2f1c0d030dd469fbfd184bc46838ef9bd29))
* **apps:** add nolo.space(alias).upload() with fail-closed Space write ACL (#1271) ([1e7223c](https://github.com/nolotus/bun-nolo/commit/1e7223cb404908efc7bd4e58873eb003252c3f99))
* **notifications:** add batch mutations, structured agent_notice payload, and budget_exceeded fix (#1276) ([2aa3421](https://github.com/nolotus/bun-nolo/commit/2aa34213599449956f6c54825b57160282fd35a9))
* **notifications:** upgrade inbox UI, subject rollup, batch actions, and bell popover (#1279) ([64a1de9](https://github.com/nolotus/bun-nolo/commit/64a1de91ea706e1810c28a7667b9e72be28aad52))
* **automation:** add sessionMode reuse_thread/headless, sidebar de-noising & output summary (#1282) ([2ea6349](https://github.com/nolotus/bun-nolo/commit/2ea63492c98d04971ac22a93d956216e999e8f2a))
* **growth:** add sys:growth-digests store, publishGrowthDigest tool & AI daily digest tab (#1285) ([5203e00](https://github.com/nolotus/bun-nolo/commit/5203e0095a287cb2f0e1d3a80fd35e887d57bbdf))
* **apps:** add user secret vault and controlled egress proxy (#1281) ([f3fee6b](https://github.com/nolotus/bun-nolo/commit/f3fee6bd14b5e4a00e488b784422a2edfab207d4))
* **mcp-outbound:** add space_upload_file tool for inline Space and personal uploads (#1287) ([8d1c66f](https://github.com/nolotus/bun-nolo/commit/8d1c66fc407704143a3e01b2963a187feff79544))
* **mcp-outbound:** add space_create_upload_url two-stage direct upload (#1291) ([3c91a0e](https://github.com/nolotus/bun-nolo/commit/3c91a0e387adec98c562cdef1a68e12dbc7e13d9))
* **database-engine:** auto-migrate legacy LevelDB on SQLite open and bind sysStore tokenUsageProjection (#1302) ([ca33c59](https://github.com/nolotus/bun-nolo/commit/ca33c59c7b42f1e8fb1c87b4837130002fddb6a2))
* **managed-apps:** decouple app sourceAccess from public visibility (#1317) ([cab9a74](https://github.com/nolotus/bun-nolo/commit/cab9a74e93eb0000a0c95ed9e4a7f1a77904455b))
* **shortcuts:** integrate TanStack Hotkeys 1.0 with layered scopes, recorder, and hint HUD (#1322) ([de931c7](https://github.com/nolotus/bun-nolo/commit/de931c7842340cb67d1dbe5a84299df8c42179b0))

### Bug Fixes

* **agent-runtime:** 工具使用纪律补包安装命令后台运行规则 ([590ab17](https://github.com/nolotus/bun-nolo/commit/590ab174b188ef782847dbc55d509ae0f2530d31))
* **agent-runtime:** 补审查跟进项（pwsh TTL 重探、runtimeMachineId、内置 nolo 发现、清理文档） ([2d75c59](https://github.com/nolotus/bun-nolo/commit/2d75c598ff9890ff897f3230c26981815d04ebb1))
* **cli/tui:** declare codeBlock and codeLabel on WrappedTranscriptRow (#1231) ([2cca056](https://github.com/nolotus/bun-nolo/commit/2cca0560079596857fb5c6a3d73f728ff88de746))
* **cli/tui:** forward HostApprovalContext to awaitHostApproval in workspace renderer (#1239) ([adee298](https://github.com/nolotus/bun-nolo/commit/adee298c25bcead6e924cd7ead8d5686253e8770))
* **cli:** restore thin in-grid TUI scrollbar glyphs ([b04b692](https://github.com/nolotus/bun-nolo/commit/b04b692639c7c2aff5f80aca9db3f330fa4f6ae2))
* **cli:** redesign TUI scrollbar as invisible track with thin thumb ([f41441c](https://github.com/nolotus/bun-nolo/commit/f41441cf40cfa1bfe0899eb8c98baab6f4b4d1ea))
* **memory:** treat legacy free-text value.scope as global in resolveStateScope (#1278) ([e69c482](https://github.com/nolotus/bun-nolo/commit/e69c482f904e6e4a83eab00b566dca59e21f9723))
* **d16-track2:** SQLite WAL, ownership lock & storage broker SRE hardening (6 branches) (#1259) ([c1e2c3b](https://github.com/nolotus/bun-nolo/commit/c1e2c3b0973555584a30c94dd7be61d40c77f25b))
* **d16-track5:** AI stream, agent-runtime, chat & 6-month memory scale hardening (14 branches) (#1262) ([e9fecc5](https://github.com/nolotus/bun-nolo/commit/e9fecc5c467f00fd33c0a357eaa57c7d56edcd98))
* **d16-track3:** server handlers, MCP outbound & scheduler security hardening (13 branches) (#1260) ([a965a5d](https://github.com/nolotus/bun-nolo/commit/a965a5d252aaf891658f0c6c9d2d8f67acdfe470))
* **d16-track4:** auth, identity, account, share & billing contract hardening (8 branches) (#1261) ([7b96ea3](https://github.com/nolotus/bun-nolo/commit/7b96ea3c34e54752fbf6dd8ff8e401b10bc582e2))
* **d16-track7:** CLI UX hygiene, desktop, RN, theme/i18n & CI/DX hardening (12 branches) (#1264) ([cc7c317](https://github.com/nolotus/bun-nolo/commit/cc7c317f4783a9bf13d916606aaaddec2068635e))
* **ai:** add client-side Valibot pre-flight validation to parityTools (#1289) ([63dc037](https://github.com/nolotus/bun-nolo/commit/63dc037ea7e6ed8fbd30011566429ba6f0350ed6))
* **connector,mcp-outbound:** expose defaultWorkspacePath and fall back when default cwd is missing (#1293) ([c46e791](https://github.com/nolotus/bun-nolo/commit/c46e7918baa078e041fbdaadace4487b5ad39946))
* **cli:** narrow cli-release-gate scope and fix CLI publish & test regressions ([946e8e0](https://github.com/nolotus/bun-nolo/commit/946e8e0201909ce278318dc8b95d032b7e791f46))
* **cli:** keep cli-release-gate CLI-only and fix tool icon & summary routing tests ([cde8a2d](https://github.com/nolotus/bun-nolo/commit/cde8a2d71059d974f65e17dfe0ceb4207fc59ade))

### Performance Improvements

* **database-engine:** add dedicated WAL readonly reader connection in SqliteAuthorityStore (#1308) ([35a6f8b](https://github.com/nolotus/bun-nolo/commit/35a6f8b5b2790871dd53191d87dee38fcf31fad2))
* **database-engine:** add WITHOUT ROWID ChangeLog SQLite projection (#1311) ([1ae8a2d](https://github.com/nolotus/bun-nolo/commit/1ae8a2db7db4c715932ff000e1ea6e72d08a6fb6))
* **database-engine:** add WITHOUT ROWID TableRow SQLite composite projection (#1316) ([017c941](https://github.com/nolotus/bun-nolo/commit/017c9411d265a6cc44e3d5aaf384d4e722fedca9))
* **database-engine:** add PRAGMA analysis_limit and non-blocking optimize() (#1320) ([276552c](https://github.com/nolotus/bun-nolo/commit/276552c1978b09dd68b63af50b570b32ac9a566d))


## 0.263.0 (2026-12-17)

### Features

* **agent-run:** add dual-OS CLI host locking, machine selection gate, and OS badges (#1138) ([ded96c2](https://github.com/nolotus/bun-nolo/commit/ded96c2dceeb6ef1e122859d1deab70aa4b6130a))
* **database-engine:** flip server default authority store driver to sqlite (#1140) ([ea9c7f0](https://github.com/nolotus/bun-nolo/commit/ea9c7f09d6451622f8146ac3e6ce7524ec399a1b))
* **database:** replace browser-level with zero-dependency IndexedDbKvStore (#1141) ([5749f9f](https://github.com/nolotus/bun-nolo/commit/5749f9f85c76361f0df1b570f70a93ef091aa260))
* **storage:** add native SQLite write projections, FTS5 trigram search, and VACUUM INTO snapshots (#1148) ([45ecdd9](https://github.com/nolotus/bun-nolo/commit/45ecdd9d5f177a46794a7d36e876cf7e2c8c717c))
* **storage:** wire native SQLite FTS5 trigram projection into dialog search (#1151) ([3970732](https://github.com/nolotus/bun-nolo/commit/3970732a95a23d7861f6cfc32ac3556c9ddf45d8))
* **storage:** add single-flight FTS5 backfill and Memory vNext state FTS5 projection (#1153) ([f4d7d5a](https://github.com/nolotus/bun-nolo/commit/f4d7d5a8d887f40bdd256bfef2cc12530b4264d4))
* **cli:** add nolo agent sync-credential command (#1155) ([a5c374d](https://github.com/nolotus/bun-nolo/commit/a5c374deb1b34faa6486cc087b0c5d590496e25b))
* **ai,plaza:** add GPT-6.3 Astra to platform catalog and upgrade Explore Astra agent (#1158) ([397db32](https://github.com/nolotus/bun-nolo/commit/397db32cfe775817819c5c44269175b5950467dd))
* **layout:** unify 3-state route shell and restore home return paths (#1156) ([6c5f034](https://github.com/nolotus/bun-nolo/commit/6c5f034e3902b0041222cadb003d7b9e8e6a4944))
* **explore:** move my-shares back to /life/shares and link community plaza (#1157) ([2963ae6](https://github.com/nolotus/bun-nolo/commit/2963ae60f2e2e018cab0b954f3eddccadbd9878c))
* **storage:** add co-transactional SQLite dialog_unread_index for unread summary (#1160) ([7002d19](https://github.com/nolotus/bun-nolo/commit/7002d192e2f6989951996776132a2a5291e118df))
* **billing:** add Ultra tier entitlements and harden flagship model gates (#1159) ([8238fe0](https://github.com/nolotus/bun-nolo/commit/8238fe05eb60170d4dcd200d25d0fbdb40c8b459))
* **ai,plaza:** promote GPT-6.3 Astra & Explore Astra upgrade (#1158) to main (#1161) ([4eabdd1](https://github.com/nolotus/bun-nolo/commit/4eabdd1aaa4dbf4acfc8357499226c7eb8ed0a36))
* **layout,explore:** promote 3-state route shell and share IA (#1156, #1157) (#1162) ([1e749bb](https://github.com/nolotus/bun-nolo/commit/1e749bb524302eaa3df0f51d08391a6aa83eb705))
* **recharge:** add Pro/Ultra membership selector and client Ultra gate (#1163) ([e453b39](https://github.com/nolotus/bun-nolo/commit/e453b3954126bc84427d3bbe3242abef7d4427fe))
* **database:** migrate RN local KV store from LevelDB to native SQLite WAL ([4964328](https://github.com/nolotus/bun-nolo/commit/4964328f1dd27431affe324be9ed32ceed1fb8ab))
* **storage:** add co-transactional SQLite token_usage_idx and hourly activity rollup (#1164) ([897fb3a](https://github.com/nolotus/bun-nolo/commit/897fb3a8677181d537593c9403229ef792fca227))
* **ai:** 平台托管 GPT 文本模型切回 Cloudflare AI Responses ([4706f3a](https://github.com/nolotus/bun-nolo/commit/4706f3a17f721cba940392c499b1ae551d9aa8f2))
* **ai:** 平台托管 GPT 文本模型切回 Cloudflare AI Responses ([8ac80d3](https://github.com/nolotus/bun-nolo/commit/8ac80d36c7773f0fb1c3f1debab472710ad35f27))
* **server:** worker standby/promote/demote + leader lock for blue-green deploy (#1167) ([89b0d7c](https://github.com/nolotus/bun-nolo/commit/89b0d7c8a19f6489c97e377fa01c3ca50a1292bc))
* **storage:** add co-transactional SQLite notifications_idx and dialog_owner_idx (#1168) ([83a5c01](https://github.com/nolotus/bun-nolo/commit/83a5c01786d8443e1d43a90e32106a5a012236bf))
* **server:** blue-green graceful drain, tiered connector 1012, and cross-slot abort bridge (#1169) ([145bd09](https://github.com/nolotus/bun-nolo/commit/145bd09ac34d04dbead2f173474ec6625ad740d8))
* **storage:** add co-transactional SQLite agent_threads_idx and sync PR #1167 boundary tests (#1174) ([72a69e5](https://github.com/nolotus/bun-nolo/commit/72a69e58cd4c3a91e7a9d55b1a2c25b2f6224bdb))
* **agent-runtime:** wire SQLite secondary indexes into agentThreadStore, dialogLookup, modelUsageToolHandlers, and searchDialogMessagesTool (#1177) ([fec5de8](https://github.com/nolotus/bun-nolo/commit/fec5de8d80fa112705fb70253aff47230f5384fe))
* **storage:** 支持通过 NOLO_COLD_DIALOG_RETENTION_DAYS 配置冷对话归档保留天数 ([3d0693d](https://github.com/nolotus/bun-nolo/commit/3d0693d5b414e1dbf111e1536225313dfa3cffe0))
* **storage:** 支持通过 NOLO_COLD_DIALOG_RETENTION_DAYS 配置冷对话归档保留天数 ([956a4e9](https://github.com/nolotus/bun-nolo/commit/956a4e9ee96d440244d6b6121c26a20af9ba5dd3))
* **skills:** add academic writing and paper-check builtin skills (#1179) ([7394a69](https://github.com/nolotus/bun-nolo/commit/7394a69e150a53c8372442821d6bf17cc4e3505f))
* **billing,recharge,web:** promote Ultra membership, Recharge UX, and native nolo-site links (#1180) ([d2d7ab8](https://github.com/nolotus/bun-nolo/commit/d2d7ab801c9e2e04d7c5fb27637b15789613eb9f))
* **skills:** promote academic writing and paper-check builtin skills (#1179) to main (#1185) ([a5a6340](https://github.com/nolotus/bun-nolo/commit/a5a63407731092799d06ebd4af65ce14e0c5f926))
* **managed-apps:** allow public read_app_source and fix /share/app-<id> 404 (#1194) ([6da23c0](https://github.com/nolotus/bun-nolo/commit/6da23c0815b9d3264bd9c4fa9c2ba1345df0b59b))
* **rn:** add react-native-bootsplash branded cold-start splash ([0a7f594](https://github.com/nolotus/bun-nolo/commit/0a7f594c155b6c91845697f7af16dca93d8f3e7c))
* **server:** add round-level mid-stream self-healing and unbilled retry attestation (#1190) ([974e05a](https://github.com/nolotus/bun-nolo/commit/974e05a3a46f43658c5552b958e18922cb47b955))
* **agent-runtime:** add C7-deterministic watermarked tool-output budget rescue (#1193) ([995239f](https://github.com/nolotus/bun-nolo/commit/995239f437873279687a8610ebc5df8d888850dc))
* **context:** pin user red lines across compaction and enforce runtime denylists (#1197) ([ef96513](https://github.com/nolotus/bun-nolo/commit/ef96513c5e8ffe16288a0448d6c200c5e8d1ab96))
* **agent-runtime:** add cross-surface unattended charter and split credential grant (#1198) ([f2c4405](https://github.com/nolotus/bun-nolo/commit/f2c4405cf1bdabe8d29178a7761133966335fe0a))
* **release:** promote disk-truth sys.sqlite auto-mount & blue-green parity (#1225, #1226) (#1227) ([bc43429](https://github.com/nolotus/bun-nolo/commit/bc43429677b11e61879f05ee76ead3d501d4c082))
* **memory:** promote scope hard filter, low-signal short-circuit, TTL, decay scoring & CLI hardening to main (#1247) (#1253) ([a5816a3](https://github.com/nolotus/bun-nolo/commit/a5816a36fd15f4ef21cc725a0430234a6fb8808c))
* **memory:** wire automatic allowedScopes across Web, CLI, Machine & query API (#1256) (#1266) ([14d74ed](https://github.com/nolotus/bun-nolo/commit/14d74eda836aa9f6a156e76fbbe2dd0a7cd8fc54))
* **memory:** expose scope and expiresAt in /api/memory/list projections (#1268) (#1273) ([ba850b7](https://github.com/nolotus/bun-nolo/commit/ba850b78321be7779fd29c8fe25e463058ff0b7f))
* **apps:** promote nolo.space(alias).upload() with fail-closed Space write ACL (#1271) (#1275) ([65590e1](https://github.com/nolotus/bun-nolo/commit/65590e1122352626605f20a8458f667c692d33ac))
* **apps:** add user secret vault and controlled egress proxy (#1281) (#1286) ([1fa092b](https://github.com/nolotus/bun-nolo/commit/1fa092ba43ce701d7ec0d627c33d7c6f39fedd97))
* **mcp-outbound:** promote MCP validation UX, Space upload (Phase 1 & 2), and parityTools pre-flight to main (#1294) ([578c96e](https://github.com/nolotus/bun-nolo/commit/578c96ea76dce2ad76196161962ab23c93b84086))
* **mcp-outbound,connector:** promote MCP P0 screenshotUrl, P1 base64 static assets, and P2 defaultWorkspacePath fallback to main (#1298) ([29b4577](https://github.com/nolotus/bun-nolo/commit/29b45773150945f48345677c9530d0e0606ad3ca))

### Bug Fixes

* **ai:** overnight T3 — Token/Usage/Prompt Cache economics, compaction, and dead code subtraction (#1144) ([48a6c22](https://github.com/nolotus/bun-nolo/commit/48a6c220c2e3cd47d1fe203a013c2211ceff018e))
* **database:** harden IndexedDbKvStore decode/close edges and lock web zero-level boundary (#1147) ([2f53589](https://github.com/nolotus/bun-nolo/commit/2f53589374b3c2eb23afa5de2bc69909b8e6b3de))
* **security:** overnight T1 — cross-tenant isolation, auth/SharePass/media/billing hardening (#1145) ([2d16e39](https://github.com/nolotus/bun-nolo/commit/2d16e39dec92fc4b64a608b6fb41953735e048ab))
* **sre:** overnight T2 — WAL/Broker/sync resilience and Space/Table/Memory/Automation CLI E2E (#1143) ([4cbbce6](https://github.com/nolotus/bun-nolo/commit/4cbbce6eb7dd470174f828f7dcace7135eca3bcc))
* **app:** legacy worker 可用 CLI 改可见性并给出可行动错误 ([7efad23](https://github.com/nolotus/bun-nolo/commit/7efad2382e71249ca0906459b757d11de8d1d9cd))
* **cli:** auto-upgrade legacy leveldb.sqlite broker and migrate data to authority.sqlite (#1152) ([7b6e9b4](https://github.com/nolotus/bun-nolo/commit/7b6e9b4647a2199907c3e754c652341875a82924))
* **server:** retry GCP Vertex 429/503, log route outcomes, and clean busy hints ([ca290c6](https://github.com/nolotus/bun-nolo/commit/ca290c62ca6d1ce7692a55687ae2b58e0dfb5d19))
* **server:** retry GCP Vertex 429/503, log route outcomes, and clean busy hints ([9e4ee3a](https://github.com/nolotus/bun-nolo/commit/9e4ee3a953625ab72b8eaaab464b59ea8f655eb6))
* **server:** converge upstream connect timeout policy and fix 30s non-streaming agentRun cutoff (#1170) ([69a1220](https://github.com/nolotus/bun-nolo/commit/69a1220a1a3165f70e59e99c51d6a1bd2b44d0eb))
* **server:** promote #1170 upstream connect timeout convergence to main (#1183) ([13733e3](https://github.com/nolotus/bun-nolo/commit/13733e381cd448dbe3c0763d898da834b67b0db8))
* **storage:** 全面加固冷热对话归档透读、墓碑鉴权、全文搜索、导出与账号注销清理 ([99a40e4](https://github.com/nolotus/bun-nolo/commit/99a40e4fd2fd820cf45de3c1fc3514136b775431))
* **web-build:** 通过无 Node 依赖 bridge 隔离 searchDialogMessagesTool 的冷归档透读引用 ([1e7c261](https://github.com/nolotus/bun-nolo/commit/1e7c261337e067b9a4e461192fe5b206074e8933))
* **cli:** place TUI scrollbar glyph in final column by appending after band ([4795f57](https://github.com/nolotus/bun-nolo/commit/4795f57eca8e001744d310bf188256b7a73b5b90))
* **agent-runtime:** tool improvements from session review — image passthrough, nested search excludes, shellKind projection, dispatch guidance ([8053f73](https://github.com/nolotus/bun-nolo/commit/8053f7300332ead9c6297d3ad2fa590fa168cd73))
* **tools:** clearer shell/discovery guidance and readable task labels ([01cf4b2](https://github.com/nolotus/bun-nolo/commit/01cf4b27eec5c997ea8b8d85edb22e40bc929544))
* **agent-runtime:** address review warnings on image passthrough — sub-signature checks, multi-format fixtures, honest search-policy comment ([0adac31](https://github.com/nolotus/bun-nolo/commit/0adac31efb6a71d36f7ae0426e21dd7eae3b4584))
* **memory:** treat legacy free-text value.scope as global in resolveStateScope (#1278) (#1280) ([33a7c7a](https://github.com/nolotus/bun-nolo/commit/33a7c7a844cffced8cc5df1fba5cb24d121af328))
* **cli:** promote CLI release gate scoping and CLI bug/test fixes to main ([192137f](https://github.com/nolotus/bun-nolo/commit/192137f01c8e75bfc20b15ac359cc33cf251e70a))
* **cli:** forward host approval AbortSignal context and align main CLI tests ([5e25832](https://github.com/nolotus/bun-nolo/commit/5e2583211781938f0adfc3e2621aab5388f5e7d2))

### Performance Improvements

* **explore:** speed up public agent catalog loading with GET cache, concurrency, and trailing skeletons (#1166) ([af15e00](https://github.com/nolotus/bun-nolo/commit/af15e00ced5d696ff84632bde5e7dc68df662279))
* **explore:** speed up public agent catalog loading with GET cache, concurrency, and trailing skeletons (#1172) ([85b13ee](https://github.com/nolotus/bun-nolo/commit/85b13ee9a8d4d585b08e7fc65e15544e479507a5))
* **storage:** 为冷对话归档读取增加 16 MiB 有界 LRU 缓存与分片指纹校验 ([4a45890](https://github.com/nolotus/bun-nolo/commit/4a458902a4aff13084bca32f885f5fb557211b2e))
* **storage:** 为冷对话归档读取增加 16 MiB 有界 LRU 缓存与分片指纹校验 ([4f059a2](https://github.com/nolotus/bun-nolo/commit/4f059a22fd1f8586c911c40973191256221d47ff))


## 0.262.0 (2026-12-14)

### Features

* **agent-runtime:** 将自明性写入提示词三处真源 ([2c83e0e](https://github.com/nolotus/bun-nolo/commit/2c83e0e51d216041400852bcea25e0fb18643047))
* **chat-ui:** retire NavigationRail into 260px single-column sidebar and fix attention popover clipping (#1100) ([60e83ee](https://github.com/nolotus/bun-nolo/commit/60e83ee0201d564aa282daf774ddf93e4beecdf4))
* **auth:** clarify email opt-out footer, add admin mute toggle, and warn on duplicate-email Google signup (#1103) ([783920d](https://github.com/nolotus/bun-nolo/commit/783920d7ee279ab41fa8a48556deaf724c3a8d04))
* **skills:** add first-class skill package store, loadSkill dual-read, and skillSummary sync ([51422ea](https://github.com/nolotus/bun-nolo/commit/51422ea825223529fedfcbc7413d0166e44d4e32))
* **theme:** tune palettes for ambient glare and add prefers-contrast support ([282b0de](https://github.com/nolotus/bun-nolo/commit/282b0de238a145eed62c9ca739935342a8d0525c))
* **skills:** materialize multi-file skill packages and pin bundleHash in checkpoint ([004da73](https://github.com/nolotus/bun-nolo/commit/004da7399c4e6453f59ec96bfa734e2a8d75895b))
* **skills:** wire bound-machine remote skill layers, trust-lock verification, and checkpoint pin restore ([c13b211](https://github.com/nolotus/bun-nolo/commit/c13b211b6f32e6d4ca65b1ad875feb75516d35f1))
* **tui:** 本地文件路径可点打开，与网址同款样式 ([546dd59](https://github.com/nolotus/bun-nolo/commit/546dd593f3c55b5f838e995e87ba6b426720f190))
* **web:** polish 6 high-frequency UX & interaction paths (#1131) ([f4a27f0](https://github.com/nolotus/bun-nolo/commit/f4a27f0b0755e767fa5580335a8aa1ab590e8cea))
* **acp:** bridge ACP vs direct API parity and cheap-model dispatch routing ([f00cd1e](https://github.com/nolotus/bun-nolo/commit/f00cd1e07f4c28577e9eaaa257696cac0a2b8d70))
* **acp:** unify 9-provider bidirectional CLI runtime, gates, scan, and cooldowns ([db7e172](https://github.com/nolotus/bun-nolo/commit/db7e172fcd6edacb44f5605d62e1dffb4e085420))
* **acp:** balance single-LLM warm cache, delta cursor relay, and local CLI adoption ([b556ad1](https://github.com/nolotus/bun-nolo/commit/b556ad1a5afc3d40e96f4821b3fa73a19115c4ad))
* **skill:** add Phase 2A CLI skill package commands and server API ([66b01aa](https://github.com/nolotus/bun-nolo/commit/66b01aa91b75cdfbcbbfde8efb44ff86047815f4))
* **skill:** add Phase 2C pre-run auto-refresh for plain-text skill packages ([87b37d8](https://github.com/nolotus/bun-nolo/commit/87b37d8cef5a78db8eeefa567b6fea957cf4b4a4))
* **mcp:** add Phase 3A outbound MCP skill resources and tools ([851c576](https://github.com/nolotus/bun-nolo/commit/851c57668f45ec90209a8fc791f79f58eef36e58))
* **skill:** add Phase 3C Memory vNext param injection and draft synthesis ([d33eb20](https://github.com/nolotus/bun-nolo/commit/d33eb20ef0db7ebd3c246997a90df0c4a4e19a1f))
* **agent-runtime:** add proactive working mode skills and restore cold ask_user ([134b186](https://github.com/nolotus/bun-nolo/commit/134b1868af0efc3edcea0527068290158311a4f2))
* **agent-runtime:** add proactive working mode guardrails, workflow gates, and TUI mode pill ([0bef731](https://github.com/nolotus/bun-nolo/commit/0bef731d789a7b5e57bf678a0d5bf6a857b55bdf))
* **desktop:** migrate desktop authority store to SQLite and wire golden thread CI gate (#1136) ([d9775a7](https://github.com/nolotus/bun-nolo/commit/d9775a7b050d05c9f0b3e7225460b4c83be713ad))

### Bug Fixes

* **agent-run:** preserve explicit runtime tool policy on owner machine ([58fb097](https://github.com/nolotus/bun-nolo/commit/58fb097bdb8fc252bcb21a61eb8db46cd2d25aa8))
* **ci:** wire SQLite authority contract gate into deploy bundle ([1c9625c](https://github.com/nolotus/bun-nolo/commit/1c9625c934a49e9487c00f8fbb0b092f52dbe589))
* **agent-runtime:** stop wake-safety =0 false target and require verified local URLs ([361e4e5](https://github.com/nolotus/bun-nolo/commit/361e4e5ec10d7e0eff3b0016ab89307b134e64a4))
* **prompt:** 清理两处尾巴——过期标题断言与正文内部符号名 ([063f0ae](https://github.com/nolotus/bun-nolo/commit/063f0ae821513a69ce6de99646e0544af24370d6))
* **database-engine:** make supportsDurableAtomicBatch fail-closed on missing capabilities ([5d412e2](https://github.com/nolotus/bun-nolo/commit/5d412e29babcc119b6da63c37cdb72a2adba8030))
* **database-engine:** partition WAL replay state and sys cursor batches for cutover DR ([9048a9e](https://github.com/nolotus/bun-nolo/commit/9048a9e8d8be0cb22a59e3a2db2881722d307b4b))
* **database-engine:** persist sys:wal-shipped inside lock and re-align cursor on empty replay ([3959d59](https://github.com/nolotus/bun-nolo/commit/3959d599c244f4042d8940808665705cbbb223d3))
* **database-engine:** reclaim SQLite WAL via non-blocking TRUNCATE and fail closed on corrupted values ([34d46f7](https://github.com/nolotus/bun-nolo/commit/34d46f7e123a3a42af196c26254b321a74cbc1e7))
* **database-engine:** linearize overlay writes with CAS and make dialog cascade delete single-batch atomic ([778602d](https://github.com/nolotus/bun-nolo/commit/778602d6a09ea180a28e9d9214b233663d3a01d9))
* **server:** bill estimated usage on mid-stream client cancel to close free-inference hole ([5c8d69f](https://github.com/nolotus/bun-nolo/commit/5c8d69fbe45fc7abe08ed0167abbbbb0b931a83d))
* **ai:** stabilize multi-turn prompt cache prefix ([01b084a](https://github.com/nolotus/bun-nolo/commit/01b084a5c61f1e3b5b9db463d035baba52c870fb))
* **agent-runtime:** enforce endpoint-first HTTPS prompt_cache_key allowlist ([a5dd726](https://github.com/nolotus/bun-nolo/commit/a5dd72663264ee7a3a68932a875b6450ebce74e4))
* **agent-runtime:** block protocol-relative URLs in prompt_cache_key endpoint check ([01c66b9](https://github.com/nolotus/bun-nolo/commit/01c66b99059637dd6238083bb5cae61e510306a5))
* **ai:** converge prompt_cache_key allowlist and gate responses wire ([c1d6f67](https://github.com/nolotus/bun-nolo/commit/c1d6f671cbecb6653664e865a526263a6804eddf))
* **chat-web:** restore flex-column height chain on single-column sidebar work list (#1102) ([b88b7f6](https://github.com/nolotus/bun-nolo/commit/b88b7f6679933cb339d83260a76e82c9a8517527))
* **memory:** skip auto capture for api/background dispatches and one-off facets ([4a7ee52](https://github.com/nolotus/bun-nolo/commit/4a7ee5228e148202311839fb6fd2af3bc561449d))
* **apps:** eliminate custom-domain 302 hijack via single-truth usesRuntimeSdk and bidirectional redirect guard ([40588f1](https://github.com/nolotus/bun-nolo/commit/40588f1ff03901e7d960554c68b9f6fe5393ad91))
* **memory:** preserve foreground api capture and entity-only mutations ([ae876b7](https://github.com/nolotus/bun-nolo/commit/ae876b75f638bb43f1f43ef30e4b4027a23b758b))
* **chat-web:** normalize bare dialog IDs in attention and remote-task links (#1107) ([89474c1](https://github.com/nolotus/bun-nolo/commit/89474c141e99fe346ab0b72f33246b9ebc3e7816))
* **server:** absorb core restart ECONNREFUSED on call-plan and unset stale reusePort (#1112) ([bdbc2cc](https://github.com/nolotus/bun-nolo/commit/bdbc2cc1a90732d7f1895720d4bde2c133d008a7))
* **server:** promote alpha bdbc2cc1a to main (deploy drain call-plan resilience & unset stale reusePort) (#1114) ([f52ffb8](https://github.com/nolotus/bun-nolo/commit/f52ffb8c505d8ebe85999e78b4052c2433d716d4))
* **memory:** preserve foreground api capture and entity-only mutations ([3f5089b](https://github.com/nolotus/bun-nolo/commit/3f5089ba4ac3ad514722326c88b6588a894ea457))
* **tui:** 普通左键与 Ctrl+O 打开对话链接，绕过 Ghostty 拦截 Ctrl+点击 ([f545e41](https://github.com/nolotus/bun-nolo/commit/f545e41c09a6724d9c303f5527a9af2d0a219824))
* **mcp:** local manage 命令默认走带 OAuth 解析器的 runtime 管理层 ([4c06baf](https://github.com/nolotus/bun-nolo/commit/4c06bafb5fbcbf2499cf734e0f98d5d428a43b91))
* **tui:** 裸 URL 与 Markdown 链接同款下划线样式 ([a28f76f](https://github.com/nolotus/bun-nolo/commit/a28f76ffca83edbd0764b4f04af4823dc4639271))
* **mcp:** 本地库存在时自动暴露 MCP 三工具，declared-only 面不污染 ([780e56e](https://github.com/nolotus/bun-nolo/commit/780e56e79be1592371a692c85f5d56af35d049af))
* **agent-runtime:** 纯 sleep 等待命令直接拒绝，终态唤醒已够用 ([e55727c](https://github.com/nolotus/bun-nolo/commit/e55727c9b3960ec1c3eb8a7e2668c08101554e5f))
* **tui:** 审批卡结算后必释放键盘 claim（允许一次后对话卡死/上下键无效） ([4338912](https://github.com/nolotus/bun-nolo/commit/43389125a042eb89604e2b2e2e81c4abb2c98688))
* **mcp:** 批准已结算时晚到的 abort 不丢弃调用（点允许后对话停住） ([47ca320](https://github.com/nolotus/bun-nolo/commit/47ca320c38eaf65b75f507c4c884afa921e25a96))
* **share:** harden SharePass concurrency locks, TTL validation, and live owner continuity ([a93769d](https://github.com/nolotus/bun-nolo/commit/a93769d6aa693f80c03fb86c30a95725e1c4b01f))
* **share:** enforce managed-apps deleting fence across unified app SharePass paths ([0550410](https://github.com/nolotus/bun-nolo/commit/0550410e2d5447b77780059741c23f6688bfda75))
* **cli:** harden memory/chatProxy hygiene and add structured JSON verification modes ([73134d9](https://github.com/nolotus/bun-nolo/commit/73134d91a496f79101e60b1039150da35017b557))
* **web:** extract browser-safe cliProviderQuota to stop child_process leaking into browser build ([6fe1c2a](https://github.com/nolotus/bun-nolo/commit/6fe1c2add56e579ebb2cffaa8f1bbd71f001e595))
* **cli:** fix Windows compiled CLI and migrate local store to SQLite ([5722e59](https://github.com/nolotus/bun-nolo/commit/5722e596386e8e1dcba410e3890d3fb012c27079))
* **openai:** include required summary array on Responses API reasoning items ([6b1eeea](https://github.com/nolotus/bun-nolo/commit/6b1eeea3a43ec83727cc76b2c5e31a9d05932e95))
* **server:** raise Responses connect timeout to 90s and filter unencrypted muse-ember reasoning ([6c78963](https://github.com/nolotus/bun-nolo/commit/6c78963e5b20c51fbff52a3ac77b1c067813081f))
* **cli:** fix Windows Terminal TUI light-canvas colors and ConPTY right-edge alignment ([383b8fe](https://github.com/nolotus/bun-nolo/commit/383b8fe6bbe291d42993194026bc12e6d71c7d1c))
* **agent-runtime:** harden provider endpoints, OAuth token store, and refresh guards ([313e305](https://github.com/nolotus/bun-nolo/commit/313e305e6b70b2042bae4efbe9b20243493047db))
* **share:** block tombstoned share reuse, fail-open paywalls, credential leaks, and account PII retention ([b3b71ce](https://github.com/nolotus/bun-nolo/commit/b3b71ce355b94076b606ede1f9d6915c28a6b816))
* **auth:** harden token window parsing and space invite authorization ([8054097](https://github.com/nolotus/bun-nolo/commit/8054097dfc183b54d0781c0381813c0ebca5301c))
* **billing:** harden ledger idempotency, balance guards, and session revoke boundaries ([c7a4aee](https://github.com/nolotus/bun-nolo/commit/c7a4aee1c689cdc52c2088b782f774cc9d88d358))
* **identity:** preserve Phase 5 disposed runtime references on unregisterStoreSessionBridge ([d247d3d](https://github.com/nolotus/bun-nolo/commit/d247d3d87345f8c4a32e9410ae2307db6f4920e6))
* **auth:** enforce fail-closed token claims and device cache epoch ([c7cdc44](https://github.com/nolotus/bun-nolo/commit/c7cdc44815e03f4e45ef588323a8bc7c9122853c))
* **contracts:** block ipv4-mapped ipv6 ssrf and harden llm pricing guards ([8a98166](https://github.com/nolotus/bun-nolo/commit/8a981665be0cfbc873c7b9fadb6ede06cdf52891))
* **agent-runtime:** harden SSE streams, spill store, and compaction telemetry ([5504e43](https://github.com/nolotus/bun-nolo/commit/5504e4337d49d32888521e18156aa032bea691e3))
* **agent-runtime:** harden sandbox quotas, process registry, and read-only scope ([ed307e5](https://github.com/nolotus/bun-nolo/commit/ed307e593f504d84be7977fed8f9702763343330))
* **agent-runtime:** harden subprocess lifecycle, bwrap teardown, and OAuth callback server ([a8f36dd](https://github.com/nolotus/bun-nolo/commit/a8f36dd963e723993d02d885ead3d90b6cfe627c))
* **database:** harden IndexedDB recovery, abort cleanup, and prototype-safe merges ([f7cfb09](https://github.com/nolotus/bun-nolo/commit/f7cfb09421145b5aba8a677d15ab5b1d6be0cc6a))
* **database:** harden SQLite lock reclaim, WAL limits/cursors, broker failover, and LevelDB iterators ([07d43f0](https://github.com/nolotus/bun-nolo/commit/07d43f0f18ca671e19828e6f46cb1a60bbb96208))
* **ai:** harden stream abort/EOF flush, SSE parsing, and usage/pricing clamping ([badf502](https://github.com/nolotus/bun-nolo/commit/badf50251768873f9cb15492a011a1cec2b20362))
* **integrations:** prune dead weather fixtures, bound HTTP reads/timeouts, and sanitize errors ([9f49101](https://github.com/nolotus/bun-nolo/commit/9f4910198c0a0e6c8ed7afb5a39e2434f552a0df))
* **memory:** guard legacy rekey deletion, normalize scan limits, and add CLI E2E ([1c8311e](https://github.com/nolotus/bun-nolo/commit/1c8311ecbcbff18262f2dcfbc08415acd3826499))
* **agent-runtime:** harden prompt cache key, telemetry, sanitizer, and read projection ([8f52e7e](https://github.com/nolotus/bun-nolo/commit/8f52e7e899df0d742f3dd2ddccfff48a2db1e5a3))
* **economics:** harden token accounting, cache/usage bounds, and add local CLI E2E ([f29a615](https://github.com/nolotus/bun-nolo/commit/f29a6150ee322cf9831016f91cd2a1cd270cf3c9))
* **shared:** harden attachment/embed contracts, toast/server stores, and prune dead create modules ([879d5f5](https://github.com/nolotus/bun-nolo/commit/879d5f57a97a49f6aebea1a4eafdd16a90164ec6))
* **create:** remove dead SpaceHomeFeaturedAgent, guard space races, and sanitize editor link URLs ([e260025](https://github.com/nolotus/bun-nolo/commit/e260025ec0ba89523000433a6ae437456ba3c2b4))
* **app:** harden workspace path boundary, deduplicate app routes, and fix nolo app CLI flags ([e4beb46](https://github.com/nolotus/bun-nolo/commit/e4beb465cfbad4d51610c90f6005e184efdf2838))
* **automation:** align cloud automation CLI contracts, preflight status, and server typing ([d78b7d6](https://github.com/nolotus/bun-nolo/commit/d78b7d6e103df63d220a7c335ac9e89793b8b9e6))
* **cli:** harden PKCE loopback replay, token redaction, and login/whoami flag parsing ([c0c0622](https://github.com/nolotus/bun-nolo/commit/c0c0622545232c9f398dd8deac7442f5be695503))
* **desktop-runtime:** harden native host auth, connector lifecycle, and local start races ([7c81809](https://github.com/nolotus/bun-nolo/commit/7c81809d6d2f3c2f99fbd7bec39530a6dcac15fe))
* **cli:** harden dialog read bridge, trace/usage math, and rebuild date windows ([7ee0dd1](https://github.com/nolotus/bun-nolo/commit/7ee0dd1bd4ad7d6cdae27909c973d7061dcea69c))
* **mcp:** harden MCP/Skill ownership, cursor loops, OAuth bounds, and CLI help/validation ([412983f](https://github.com/nolotus/bun-nolo/commit/412983f4376e8fe263a1d1fe63251c188963e7ca))
* **cli:** harden Space, Table, and Memory CLI contracts and server route typing ([34e880d](https://github.com/nolotus/bun-nolo/commit/34e880d22789d1c50fc685b0768287e5df05ce3b))
* **app-contracts:** harden routing/invocation/create contracts and add 12 test suites ([8833468](https://github.com/nolotus/bun-nolo/commit/8833468bf60a38ff245320abc944664f24f9d989))
* **create:** harden retry backoff and RN auth URL guards with dead-export cleanup ([5c8da0a](https://github.com/nolotus/bun-nolo/commit/5c8da0a57a79281f72cdd4cb5d675560947fb1ac))
* **identity:** harden identity/share/account contracts and add cold-package tests ([d22a9c0](https://github.com/nolotus/bun-nolo/commit/d22a9c08ad42e1cf2dd5dd2f5d44f976d4885cab))
* **app:** abort stale detail/update/grant/health/share fetches on switch and unmount ([db50052](https://github.com/nolotus/bun-nolo/commit/db50052606199d27040d936036fccb5e8995937e))
* **browser:** harden Nolo Browser RPC, dialog notify flags, and add CLI doctor/dialog E2E ([ad7a7d8](https://github.com/nolotus/bun-nolo/commit/ad7a7d8203abeb2d5055ab02664bca3ff748c43e))
* **chat:** harden streaming lifecycle, protocol sinks, and runtime stores ([6737264](https://github.com/nolotus/bun-nolo/commit/6737264c32b132dde95328142d32637f918f8611))
* **tui:** harden FSWatcher error teardown, raw input bounds, and clipboard subprocess lifecycle ([75fff1f](https://github.com/nolotus/bun-nolo/commit/75fff1f58cc219c22f856d3026fe2a1a1b5767d6))
* **render:** harden theme/i18n normalization, inline-edit/modal UX, and prune dead modules ([94adf57](https://github.com/nolotus/bun-nolo/commit/94adf5702811b14b3132295ab32e0f89063f93a3))
* **cli:** do not forward idle timeoutMs as hard total timeout on resident ACP turns ([7f8b526](https://github.com/nolotus/bun-nolo/commit/7f8b52669209c6df42da9050dc10290667306431))
* **cli:** do not forward idle timeoutMs as hard total timeout on resident ACP turns ([c454beb](https://github.com/nolotus/bun-nolo/commit/c454beb802aea0ac68b7884ecb8d2c4e574db4fa))
* **cli:** merge local SQLite dialogs in /resume, support UUIDs, and preserve URL titles ([7216ed7](https://github.com/nolotus/bun-nolo/commit/7216ed7a938e709f0c3900cb93d8dd37617d99e8))
* **test:** repair 42 cli-release-gate test suites and 4 production regressions ([32dbdfc](https://github.com/nolotus/bun-nolo/commit/32dbdfc256809197e6b0c81a0fa6b795dbd362e2))
* **database-engine:** harden SQLite migrator repack, cross-runtime NLZ1 zstd, and prefixRange (#1135) ([62b8148](https://github.com/nolotus/bun-nolo/commit/62b8148be985213e8a0c8bfa210997b1d888bf5e))

### Performance Improvements

* **cli:** optimize startup/exit latency and enforce structured turn sync (#1095) ([6aa9483](https://github.com/nolotus/bun-nolo/commit/6aa94832f56a94e399ddd1b1a58728a45644022b))
* **memory:** single-pass cached work-context recall to cut foreground DB scans ([57ca52a](https://github.com/nolotus/bun-nolo/commit/57ca52ac20f91a3b7f4e80ecd630e5736b8a9ed1))
* **agent-runtime:** close prompt cache key and tool breakpoint gaps on native providers ([d09a26f](https://github.com/nolotus/bun-nolo/commit/d09a26f9cb999820faf3bb89452be103c67240fa))
* **ai:** inject chat prompt_cache_key and make recallBudget O(N) ([6ca6609](https://github.com/nolotus/bun-nolo/commit/6ca6609b2ac4965f67d71f96c66bf034d1efe4c8))
* **web:** split lazy-route CSS out of cloud entry stylesheet ([95992a4](https://github.com/nolotus/bun-nolo/commit/95992a42faf5c37624de591b9dd247ca474dd4d5))
* **web:** isolate tool catalog metadata and lazy-load executable tools ([55755d1](https://github.com/nolotus/bun-nolo/commit/55755d1b49740896deb9934e91baedbdd125126f))
* **web:** lazy-load ObjectAssistantPanel out of non-chat route bundles ([759950c](https://github.com/nolotus/bun-nolo/commit/759950c5490b18ebc32b9e7e7239e637a15fdfc9))
* **ai-memory:** coalesce cold vnext catalog loads and parallelize pre-llm ttft recall ([3b176bd](https://github.com/nolotus/bun-nolo/commit/3b176bd8dab673fd609747ae88fa04a5eb1e6a03))
* **dx:** reduce readlineWorkspace test and typecheckCi wall clock ([3d49354](https://github.com/nolotus/bun-nolo/commit/3d493540a157c3838e2b5cdbcb78e661e66024d2))
* **agent-runtime:** close server custom native prompt cache gaps and unify canonical tool key serialization ([10a23c8](https://github.com/nolotus/bun-nolo/commit/10a23c8632491220f7fa80f506321db7cc0ec552))
* **tui:** cache /cd completion directory listings and avoid double menu scan ([f7b0387](https://github.com/nolotus/bun-nolo/commit/f7b03871b06616a7d0ae7c490fe1d5e752da357b))
* **tui:** cap /cd completion directory scan at CD_DIR_SCAN_BUDGET via opendirSync ([73d2f1a](https://github.com/nolotus/bun-nolo/commit/73d2f1aa7a7ecc22641fce99d365e0b257644de2))
* **render:** slim web bundle by removing pino/lazy-loading sucrase and harden render lifecycles ([d091608](https://github.com/nolotus/bun-nolo/commit/d091608dc6dc63acd7a2d5940a6ed23e58deffe6))
* **cli:** switch Windows standalone distribution to single-file bun-js + pinned signed bun.exe ([196bc56](https://github.com/nolotus/bun-nolo/commit/196bc564e2c7b59ad0149daef79f0d8da62c178b))


## 0.261.0 (2026-12-11)

### Features

* **server:** add isolated app-runtime role with fail-closed DB block (Wave 2A) (#623) ([bc67af0](https://github.com/nolotus/bun-nolo/commit/bc67af09d1d9fe5f4fcb91953dd6caa4a15c8261))
* **database:** add unified prefix capability guard and freeze legacy dash prefixes (Wave 2B) (#624) ([557bd49](https://github.com/nolotus/bun-nolo/commit/557bd493bb8f55c12fb13d865a79457eae157963))
* **server:** add Angel Gateway fuses and isolated agent-runtime role (Wave 3A) (#628) ([30dfab2](https://github.com/nolotus/bun-nolo/commit/30dfab2cd9ca8e8aff187886ac5f4b085105b2c6))
* **database:** add low-disk read-only fuse and Type 5 rebuildable derived index store (Wave 3B) (#631) ([9dc3162](https://github.com/nolotus/bun-nolo/commit/9dc3162d5e499ab5e27858171d59ab0baf7739c7))
* **auth:** move login-failure counters and alert cooldowns to bounded ephemeral store (Wave 4B) (#641) ([691df1b](https://github.com/nolotus/bun-nolo/commit/691df1b84f2f36d47ce65e5b36e151112b4ef592))
* **storage:** add Copy-on-Write Overlay store, shadow-mode side-effect guard, hard-link snapshot script, and compactRange passthrough (Wave 7) (#651) ([13746a5](https://github.com/nolotus/bun-nolo/commit/13746a548df5ef6627db7de4602bd43e3084a71c))
* **app:** add revocable Share Pass links with passcode, expiry, and 3-surface parity (#652) ([1bf46a8](https://github.com/nolotus/bun-nolo/commit/1bf46a88925617943ee006f586ae952a4d473179))
* **alpha-shadow:** wire CoW overlay boot in serverStoreFactory and email shadow air-gap (Wave 8) (#654) ([6ec43db](https://github.com/nolotus/bun-nolo/commit/6ec43db1a17bf50ad38aeded017e8ec8af5abdf6))
* **server:** add client version headers, 426 minimum-version gate, and API/LevelDB compatibility spec ([939e1dd](https://github.com/nolotus/bun-nolo/commit/939e1ddbde9a986a8b9925d64e7411e78f2ca063))
* **app:** add zero-sandbox App Static Assets backed by fileService (nolo.assets.json) (#655) ([98e1de5](https://github.com/nolotus/bun-nolo/commit/98e1de5c88071b952e520898773f9830f56a058c))
* **alpha-shadow:** air-gap S3/R2 mutations, automation scheduler, and add hardened shadow systemd unit (Wave 9) (#657) ([bbca30c](https://github.com/nolotus/bun-nolo/commit/bbca30c424ec619c17c056510013d0cd1a6dd20e))
* **shortcuts:** unify 4-surface shortcuts sync and fix Rail multi-agent UX ([862feed](https://github.com/nolotus/bun-nolo/commit/862feed79d6fbb00efd516888460815185d09298))
* **harness:** Wave V universal dynamic tool discovery (discoverTools) across CLI/Desktop/Web/Server (#658) ([57c617b](https://github.com/nolotus/bun-nolo/commit/57c617bb931b924c55b256ac576491a5894ce780))
* **harness:** Wave X runtime paid-platform-agent approval hard gate across CLI/Desktop/Web/Server (#669) ([1295474](https://github.com/nolotus/bun-nolo/commit/1295474cbfbaadd7ea2f039bc4803f96c9d6d2ad))
* **alpha-shadow:** air-gap payment routes + fix 3 real classic-level CoW overlay bugs via E2E rehearsal (Wave 11) (#675) ([1cc8f76](https://github.com/nolotus/bun-nolo/commit/1cc8f7617b25aade4d0abb215888ffa64420ca51))
* **storage:** add DerivedIndexStore-backed LevelDB prefix audit + move mediaJobs receipts to TTL RAM (Wave 14) (#681) ([f660823](https://github.com/nolotus/bun-nolo/commit/f660823e1366518c37960ecbf1d455f051319a20))
* **share:** add generic ExploreListingProvider registry and authoritative ManagedApp Explore provider (Phase 2A) ([0d0ebba](https://github.com/nolotus/bun-nolo/commit/0d0ebbaf970c6260c1499b87a81e7d4397419768))
* **share:** add generic ExploreListingProvider registry and authoritative ManagedApp Explore provider (Phase 2A) ([245f981](https://github.com/nolotus/bun-nolo/commit/245f981e5e2fc302346b7b7a8f5d9dd42f4c35af))
* **ops:** add ?prefix= scoped audit + structural topKeys inspector + R2 WORM timer installer (Wave 15) (#701) ([7dd6e49](https://github.com/nolotus/bun-nolo/commit/7dd6e49b8aa8a05185712178f608c100edb7024d))
* **share:** implement unified live SharePass store, Dialog cutoffCreatedAt delivery, and API routes (Phase 3 A2) ([ea08475](https://github.com/nolotus/bun-nolo/commit/ea08475f457cd774261e97bb3f6822fa74d922e1))
* **share:** implement unified live SharePass store, Dialog cutoffCreatedAt delivery, and API routes (Phase 3 A2) ([b550058](https://github.com/nolotus/bun-nolo/commit/b550058cb630da79f78dde9e309d75f3594689cc))
* **harness:** Wave AA — TUI context meter parity & hot eager tool schema slimming (#704) ([69b5032](https://github.com/nolotus/bun-nolo/commit/69b5032ae5107096548fdb7015906e04e2e7fe65))
* **share:** wire live SharePass open flow and passcode prompt into ShareImportPage ([a2bdc80](https://github.com/nolotus/bun-nolo/commit/a2bdc808aaed46dc3faf74541104f54d8744ad50))
* **share:** wire live SharePass open flow and passcode prompt into ShareImportPage ([fbf016d](https://github.com/nolotus/bun-nolo/commit/fbf016d7786b07689f464b9dace7149b202ceb59))
* **share:** wire ShareModal private Page/Dialog creation to live SharePass API ([77d6f97](https://github.com/nolotus/bun-nolo/commit/77d6f97101ae7dc3975883a7499867302ffcb308))
* **share:** wire ShareModal private Page/Dialog creation to live SharePass API ([c292003](https://github.com/nolotus/bun-nolo/commit/c29200322835d143cb975ddca9209f9ae2edfa19))
* **harness:** Wave AB slim min-protocol & cold tool schemas, harden B4/B5 safety gates (#709) ([45b4b73](https://github.com/nolotus/bun-nolo/commit/45b4b7397e018d5da7a1da19140cb0d1b552eb9d))
* **harness:** Wave AC guide fetchWebpage discovery, slim remaining cold schemas & clean PR #709 follow-ups (#719) ([667b36d](https://github.com/nolotus/bun-nolo/commit/667b36d488bf8b360d0e6292a15981b83dc16911))
* **harness:** Wave AD losslessly slim dispatchIntent=true protocol & policies across all 4 surfaces (#732) ([810bda2](https://github.com/nolotus/bun-nolo/commit/810bda2b76119e20a8b2d9a3d6ed7d620de1cd98))
* **share:** wire MySharesPage live passes, Table SharePass, and retire legacyCybotCodec ([0b26690](https://github.com/nolotus/bun-nolo/commit/0b26690d0d96829e34c260ab76b9cb0f3b8dc8d0))
* **share:** wire MySharesPage live passes, Table SharePass, and retire legacyCybotCodec ([4aa8e43](https://github.com/nolotus/bun-nolo/commit/4aa8e43a1a613ecbc732e7c00e52a196cba9d7a8))
* **explore:** remove user category from Explore navigation ([183493b](https://github.com/nolotus/bun-nolo/commit/183493b81067dba9d9d200414c2393cd8727b201))
* **explore:** remove user category from Explore navigation ([5ad3591](https://github.com/nolotus/bun-nolo/commit/5ad3591bc20349f4af09225f09e39541bde22f18))
* **explore:** move app to 2nd and temporarily hide dialog/article ([6a71905](https://github.com/nolotus/bun-nolo/commit/6a7190528b03b1f77e90c549ebf4227efe40d46d))
* **explore:** move app to 2nd and temporarily hide dialog/article ([0877cda](https://github.com/nolotus/bun-nolo/commit/0877cda0fe09b3987675f412e022187257c77e0a))
* **mcp-memory:** add remember_memory, incremental changedSince export, and nolo://memory/resident (#767) ([d8ea580](https://github.com/nolotus/bun-nolo/commit/d8ea5802b6cab7f103b87a7ddfb38bcd7a849b62))
* **database-engine:** add RoutedAuthorityStore for Type 1 sys.db physical split and backfill-sys-db-v1 (Wave 19A) (#772) ([f589a85](https://github.com/nolotus/bun-nolo/commit/f589a855db2c19fc4d761ad1ebf17705e58f5826))
* **ops:** add zero-downtime online legacy memory migration and hot-reloadable runtime feature flags (#778) ([d8a0ff7](https://github.com/nolotus/bun-nolo/commit/d8a0ff7335a689177e906036d008dc5617969a3c))
* **chat-web:** add 90s stale-evidence freeze for agent runs and auto-fold long user prompts ([7fad7bd](https://github.com/nolotus/bun-nolo/commit/7fad7bdf703e50c57beb7ad45de4e4a89fd71bea))
* **chat:** G2 Milestone B — shared RunGraphClientStore, zero-extra-SSE user stream wiring & attention entry ([b8a36b5](https://github.com/nolotus/bun-nolo/commit/b8a36b585739cb758f94d6d0f8dca97665051ece))
* **app:** promote Memory from settings modal to standalone /memory workspace page (#805) ([989163d](https://github.com/nolotus/bun-nolo/commit/989163d718e14d4decd38817ac7a3b7c48b1ee87))
* **app:** wire /memory route, redirect /setting/memory -> /memory, and link NavigationRail directly (#806) ([f32fe31](https://github.com/nolotus/bun-nolo/commit/f32fe31589a59810bbdcd09aaf770a22fd978ed0))
* **memory:** redesign /memory into 3-tab compact workspace with 2-column card & portability grids (#817) ([9114f73](https://github.com/nolotus/bun-nolo/commit/9114f737abd2924672dfd826da946f24c636032d))
* **app:** promote Memory from settings modal to standalone /memory workspace page (#805) ([14ad1d9](https://github.com/nolotus/bun-nolo/commit/14ad1d975113eca56efbfa13ee0a8947ec0706d0))
* **app:** wire /memory route, redirect /setting/memory -> /memory, and link NavigationRail directly (#806) ([f44a349](https://github.com/nolotus/bun-nolo/commit/f44a349d03155e7d5790b1d45bf4711d9c87ae27))
* **memory:** redesign /memory into 3-tab compact workspace with 2-column card & portability grids (#817) ([a242c73](https://github.com/nolotus/bun-nolo/commit/a242c7330f1ca792880e2c583779c05cd78742d5))
* **managed-apps:** tighten free quota to 3 apps/10 deploys and use durable totalRecharged for Pro (#830) ([aebc94a](https://github.com/nolotus/bun-nolo/commit/aebc94ab3893fa8da4a8b8aec48306452d83032b))
* **apps:** support .html/.css text imports and add inline script & unicode health gate (#829) ([96e5fc0](https://github.com/nolotus/bun-nolo/commit/96e5fc0ffef692808094722e581114c0a8257539))
* **app-sdk:** add nolo.ai.stream()/complete()/json(), SSE MessageChannel bridge, and AI billing/policy RFC (#832) ([3f96566](https://github.com/nolotus/bun-nolo/commit/3f965661b2df48ff39432fbc1d2df076026306e1))
* **payments:** add provider-agnostic Pro Pass entitlement (grantProPass/revokeProPass) and Waffo monthly/yearly SKU (#843) ([8ca977d](https://github.com/nolotus/bun-nolo/commit/8ca977d3b1866446b0049a97211699638bc6a341))
* **app-ai:** support ephemeral multimodal image_url content parts in nolo.ai runtime (#857) ([3dec4b5](https://github.com/nolotus/bun-nolo/commit/3dec4b58ba6cce2fd81659788a95ff8aaa5bacbd))
* **database-engine:** add DomainStore storage plane abstraction and decouple routedAuthorityStore callers (#861) ([22ebacc](https://github.com/nolotus/bun-nolo/commit/22ebacc85c498b06f37450b459af38a44661d096))
* **ci:** lock routedAuthorityStore behind database-engine, wire domainStore gate, and fix CrossPlaneBatchWriter type (#863) ([de36437](https://github.com/nolotus/bun-nolo/commit/de36437de02553e5e74dc890cb602669dea8e457))
* **rail,app:** render custom ContentIcon & app monogram fallback in quick rail + add icon picker to AppDetailPage header (#864) ([6adbab2](https://github.com/nolotus/bun-nolo/commit/6adbab2431307a1fad042f2750653cc741cbab60))
* **monetization:** cumulative hotStorageBytes accounting, Pro expiry UI refresh, upgrade links, funnel events, and P1 E2E test (#865) ([da53e30](https://github.com/nolotus/bun-nolo/commit/da53e30f187286f2de6ff154660449dca9da7e73))
* **monetization:** gate custom domains to Pro, reclaim storage on app delete, add 3-day renewal reminder, growth funnel columns, and live avatar Pro sync (#870) ([6a6b7fe](https://github.com/nolotus/bun-nolo/commit/6a6b7fe0957c0905e8e1d0901b0bb8fe3ee0abd6))
* **mcp-outbound:** add capture_app_screenshot tool backed by Cloudflare Browser Rendering (#873) ([313f74d](https://github.com/nolotus/bun-nolo/commit/313f74dc1ccfd3ec182758350112dac2f7747f1f))
* **database-engine,auth:** add declarative runCrossPlaneMutation and wire auth lifecycle into deploy-gate cutover tests (#879) ([fde72bf](https://github.com/nolotus/bun-nolo/commit/fde72bf86ca1549d635f13693a5ffe2cbcebfe5b))
* **storage:** add strictly read-only audit-state-db-hot-keys-v1 migration (#885) ([c56e541](https://github.com/nolotus/bun-nolo/commit/c56e54142efc4dd4eaccd9d48b499859978b4753))
* **app-spec,mcp:** codify Pre/Post preview-check harness rules and guide capture_app_screenshot before promote (#887) ([8a37447](https://github.com/nolotus/bun-nolo/commit/8a37447e3cde07f2bafbd14a3eea9a5f534c4a44))
* **database-engine:** add zero-delete Carrier 5 cold dialog message exporter & read-through verifier (Wave 21A) (#904) ([4f23e49](https://github.com/nolotus/bun-nolo/commit/4f23e4911154dd2eeca350892ca1d0d3761ad357))
* **database-engine:** add opt-in Carrier 5 cold dialog read-through fallback (Wave 21B) (#910) ([f7f08c0](https://github.com/nolotus/bun-nolo/commit/f7f08c0dd9e6b2a9d2ad1ed657455358b714fb46))
* **app-visibility:** add autoEnableSharedRead batch fix and deprecate legacy worker framework (#912) ([a61c749](https://github.com/nolotus/bun-nolo/commit/a61c7490b26b42b77b9febf12b2cc802cdbd5c6f))
* **app-branding:** add controlled nolo.app.json branding whitelist for Trusted App Host (#913) ([c95e4e4](https://github.com/nolotus/bun-nolo/commit/c95e4e474352ddb96d5854581d90dd3e72bf9a7e))
* **app-detail:** add platform standalone desktop window launcher & 3D parametric DSL guidance (#916) ([eeb114c](https://github.com/nolotus/bun-nolo/commit/eeb114cc195f674dc4e1175ffdbf4f5a6d70f66d))
* **cli:** add standalone Windows x64 binary and install-nolo.ps1 (no npm) (#920) ([7ffcb17](https://github.com/nolotus/bun-nolo/commit/7ffcb17ed5b9aa4c5ef3f1bc3ec70ec0015c5196))
* **auth,cli,ui:** add PKCE loopback zero-click nolo login and slim external preview toolbar ([34e3bc5](https://github.com/nolotus/bun-nolo/commit/34e3bc5378e8f02449cb12ed6cf9827f4ecbd5b7))
* **harness:** Wave AE unify Web-Hosted Sandbox schemas, timeout_s, discovery hints & executionId compaction (#930) ([1ba82bb](https://github.com/nolotus/bun-nolo/commit/1ba82bb466ce30ebdf824f08821c3775ba164648))
* **agent-runtime:** B3-Core PR 1 — RunEnvelope, 4-stage monotonic compiler, Effect 4.2 execution gate & matrix CI (#935) ([06d3104](https://github.com/nolotus/bun-nolo/commit/06d3104d938b4557982fe2113687e30bfe534e0d))
* **agent-runtime:** B3-Core PR 3 — unified CLI/Desktop local turn assembler & single Valibot workspace schemas (#937) ([c675b9d](https://github.com/nolotus/bun-nolo/commit/c675b9d8b4ee89feb968cc380f3fb5d5fb0eff43))
* **plaza:** list Gemini 4 Hydrogen and Gemini 4 Carbon public agents (#939) ([1434f5c](https://github.com/nolotus/bun-nolo/commit/1434f5c54f61365cd9b1410a7c6f8bd82dd2668a))
* **plaza:** list Gemini 4 Hydrogen and Gemini 4 Carbon public agents (#939) (#945) ([4addaa7](https://github.com/nolotus/bun-nolo/commit/4addaa7930ca42f5b121c0fbb51a68d78cc2a60c))
* **agent-runtime,ai:** B3-Core Step 3/4a — C4 flag stripping & C11 filePath/path + timeoutMs/timeout_s parity across CLI, Desktop & Web (#955) ([4577814](https://github.com/nolotus/bun-nolo/commit/457781420b8b0b9f17d318466d18a313c0229cdf))
* **managed-apps,mcp:** allow authorized preview runtime, agent allowAppUsersInvoke, and MCP create_agent (#964) ([cfa4e7d](https://github.com/nolotus/bun-nolo/commit/cfa4e7d716685f3b4a71fc2518cc075740f49206))
* **managed-apps,sdk:** add Three.js loaders allowlist, membership batch-upload quotas, and SDK queryAll + truncation warning (#969) ([12872f1](https://github.com/nolotus/bun-nolo/commit/12872f1634f13c432a51d3b326cb4ab331351daa))
* **server,auth:** multi-account delete-approval guidance, accountHint & login returnTo (#979) ([243707f](https://github.com/nolotus/bun-nolo/commit/243707fe377b025431e3835c4847ec7f6cddd97c))
* **server,auth:** multi-account delete-approval guidance, accountHint & login returnTo (#986) ([6438fd9](https://github.com/nolotus/bun-nolo/commit/6438fd9760aedbf928a65978329819f30df1ebe2))
* **agent-runtime:** enforce C4 forged-confirmation stripping & C6 secret scrubbing universally in toolCallTransaction (#1002) ([7ffbee7](https://github.com/nolotus/bun-nolo/commit/7ffbee770b773540d6b7a1707caee27da3a79bc0))
* **managedApps:** expose manifest-gated GET /api/apps/:appId/asset-proxy route (#1021) ([899c741](https://github.com/nolotus/bun-nolo/commit/899c741988e40fbf27e98bcafea955eeb319eda8))
* **agent-runtime:** bridge localLoop tool execution through Effect 4.2 executeWithEnvelope (#1046) ([3c8cb39](https://github.com/nolotus/bun-nolo/commit/3c8cb39dc1c45205b55f92d742d5c61a608ffdb7))
* **cli:** wire CLI and connector turns through B3-Core RunEnvelope gate (#1048) ([8414f7d](https://github.com/nolotus/bun-nolo/commit/8414f7da597b34404847548ec1f228358b89910c))
* **desktop:** wire Desktop turns through B3-Core RunEnvelope gate (#1051) ([30ae811](https://github.com/nolotus/bun-nolo/commit/30ae81197af8933d99ef7bfec625a283b5222521))
* **ai:** 上线 Cloudflare AI 托管模型 Meta Muse Ember 1.1 与 MiniMax M4 ([242afc3](https://github.com/nolotus/bun-nolo/commit/242afc345367728ae53778d104a958e429919651))
* **server:** gate all server platform and delegation tools through Effect 4.2 RunEnvelope (#1055) ([7cbd28a](https://github.com/nolotus/bun-nolo/commit/7cbd28a6d20d87d3c59a8556ac78d1f36c8b9594))
* **sdk:** add nolo.assets.proxyUrl() and deliver runtimeMeta over host handshake ([dbf5a0e](https://github.com/nolotus/bun-nolo/commit/dbf5a0e10a5aa40403f8f73069db2a03e89ac890))
* **apps:** add publicRead, agent.stream, knowledgeSpaceIds and fix preview router ([82febdf](https://github.com/nolotus/bun-nolo/commit/82febdf6ab310f43da2707eeaaaa18f123cbaee9))
* **skills:** register product-demo-video builtin skill for market ([dc55929](https://github.com/nolotus/bun-nolo/commit/dc5592974b795667561a3ebdef5520fda103f59a))
* **apps:** default existing app updates to preview across spec, MCP, and CLI ([5558bd2](https://github.com/nolotus/bun-nolo/commit/5558bd2334ed663d8fef83922edd7551ed095694))
* **apps:** default existing app updates to preview across spec, MCP, and CLI ([77c3d14](https://github.com/nolotus/bun-nolo/commit/77c3d143b5d096f60cb4cfeb054ebf273ace08e0))
* **plaza:** 上架 Muse Ember 1.1 与 MiniMax M4 公开助手 ([f38ff06](https://github.com/nolotus/bun-nolo/commit/f38ff069f0f72fb4b9f3928bdbc9df9c53bbfb30))
* **ai:** 对话标题与摘要主模型切换至 Muse Ember 1.1 (minimal) ([1fad020](https://github.com/nolotus/bun-nolo/commit/1fad02035da196c7ad07484d9cfb362c53a9ec61))
* **platform:** switch default @nolo to muse-ember-1.1 and drop aux cross-model fallbacks ([7764e16](https://github.com/nolotus/bun-nolo/commit/7764e1656a519c5f20a767a2adf244ba424b7e28))
* **cli:** add --output-format json, --require-tool-call, and multi-fallback to agent run ([dc004d9](https://github.com/nolotus/bun-nolo/commit/dc004d9bcb794c010fbf65475598d903bfee7bef))
* **image:** upgrade to Nano Banana 3 Interactions API, add image-creation skill, and consolidate plaza ([51eecc0](https://github.com/nolotus/bun-nolo/commit/51eecc0c968141cd6d89a708c8ea29decdf64774))
* **image:** inline image display, Muse 1.1 orchestration, and compact composer controls ([1fd1c30](https://github.com/nolotus/bun-nolo/commit/1fd1c309f6dbf1b4a35f24c81200dcdcce94eec3))
* **ai:** add builtin instruction-audit skill for Occam/MECE AGENTS.md and Skill reviews ([c934947](https://github.com/nolotus/bun-nolo/commit/c934947c6dbe07ac637dfb2c7e516491fd21627f))
* **domain:** integrate Cloudflare plugin for one-click custom domain DNS (#889) ([e6d48f9](https://github.com/nolotus/bun-nolo/commit/e6d48f91294bc352678ec06947f8e4d031c537c2))
* **database:** align SQLite AuthorityStore parity, dual-plane routing, disk fuse, and verified migration ([02eff9b](https://github.com/nolotus/bun-nolo/commit/02eff9b804fcfc3a4b50632fa149278c1c633467))
* **billing:** add cross-process SQLite CAS ledger commit, readonly overlay mode, and atomic migration swap ([ca059df](https://github.com/nolotus/bun-nolo/commit/ca059df587b56c56e140e9b6663bb6fae5533dd1))
* **database-engine:** add periodic SQLite WAL checkpoint guard and VACUUM INTO online backup CLI ([0c858a8](https://github.com/nolotus/bun-nolo/commit/0c858a8f972bb5de9ddf8566ec891cfe374675ed))
* **email:** upgrade agent inbox to split-pane layout and add deleteEmail ([928531c](https://github.com/nolotus/bun-nolo/commit/928531cc8d9586bacf72bf0a1114bc3e36c8224c))
* **server:** add shared safeFetch, record owner primitives, useVisibleInterval and security invariants gate ([c2bb2bf](https://github.com/nolotus/bun-nolo/commit/c2bb2bf67ee5ed3116ce32ce788ab0f5a70621eb))
* **cli:** upgrade TUI /compact UX, harden SQLite parity and align release retention ([9b882b0](https://github.com/nolotus/bun-nolo/commit/9b882b0042252c9ef3b3e5237d3f5df6aa925338))
* **ops:** add Stage 3 incremental delta tap, idempotent replay and cutover/rollback CLI ([ed9e053](https://github.com/nolotus/bun-nolo/commit/ed9e0534fb2a81ae6c26495f6225d08ab10f71da))
* **verify:** add single Golden Dialog Thread cross-surface probe (MCP+Web+CLI+RN) ([164345d](https://github.com/nolotus/bun-nolo/commit/164345d63cf86aa89fdefd4e8559ec5f8b6ee579))

### Bug Fixes

* **cli:** use valid read_only MachineRunPermissionMode in machineWsRunDispatch.test.ts (#625) ([72a2cd3](https://github.com/nolotus/bun-nolo/commit/72a2cd3a87e44482567a3165fb226a4ac851d524))
* **typecheck:** implement matchesCronSchedule via croner v8 nextRun and restore green ai/agent-runtime/server typechecks (#638) ([ff8196c](https://github.com/nolotus/bun-nolo/commit/ff8196c73e7d6df7860bd37d4d769a230e198702))
* **page:** record tenantChangeLog put event in createPageServer (#646) ([028ba02](https://github.com/nolotus/bun-nolo/commit/028ba0269bfe646971bbaaccb39d3d77ea5cc523))
* **rn:** restore Android release autolinking, Metro bundling, and Hermes path ([5b30645](https://github.com/nolotus/bun-nolo/commit/5b3064519af276f8876fc4f7c5d4c7e21f20e80a))
* **cli:** seamlessly restart verified outdated authority broker on protocol upgrade ([da21621](https://github.com/nolotus/bun-nolo/commit/da2162130c9943b9749dcab28fb3aa2c8c0080f5))
* **desktop:** switch default downloads to dl.nolo.chat and harden desktop stability ([9a89d30](https://github.com/nolotus/bun-nolo/commit/9a89d301f7ddf4c0133635028cf1befed25d8b5e))
* **rn:** resolve RN health audit P0 and P1 issues (versioning, iOS Podfile, pairing, headers, SSE, Keychain, navigation) ([2506fa1](https://github.com/nolotus/bun-nolo/commit/2506fa1594b45c732efc8dcf6c8a288fae8ac7bb))
* **ci:** exclude native tests from node platform typecheck and remove react-native require from core ([4edc58f](https://github.com/nolotus/bun-nolo/commit/4edc58f1777257a7a03a5df1ea0346e9d57e8a66))
* **database-engine:** canonicalize LocalFsBlobAdapter physicalLocationId via realpath across symlinked releases ([482c8ac](https://github.com/nolotus/bun-nolo/commit/482c8acfe6d429c797138fe87f09cfd8153ba314))
* **database-engine:** canonicalize LocalFsBlobAdapter physicalLocationId via realpath across symlinked releases ([27c1b74](https://github.com/nolotus/bun-nolo/commit/27c1b743ef0b44ee1bd3d68b6a00ccafaf4ad602))
* **ai:** resolve callerUserId via selectIdentityUserId and accept tsrs9 noEmit exit 2 in typecheck:scripts ([13e6f7d](https://github.com/nolotus/bun-nolo/commit/13e6f7d858ced444e37fe3cd6ac4ede08e9db281))
* **cli:** guard optional toolNames and prompt in localRuntimeSurfaceContract test ([73f61d9](https://github.com/nolotus/bun-nolo/commit/73f61d937092357e84ba1c7305d51a0178208408))
* **cli:** remove duplicate agentId declaration in cliRemoteDialogSync test ([89f6914](https://github.com/nolotus/bun-nolo/commit/89f691444d1cbaadd53feaa6188826ded4e70c8f))
* **cli:** remove duplicate agentId declaration in cliRemoteDialogSync test ([9496da8](https://github.com/nolotus/bun-nolo/commit/9496da8c675029c78e17c7578ee87312363581e8))
* **storage:** resolve relative /api/v1/db/file/content URLs in googleNativeChat & trustedInlineFile + set ownerId ACL on offloaded images (Wave 16.5) (#729) ([f7eb5a7](https://github.com/nolotus/bun-nolo/commit/f7eb5a777d00439b02120dcaa85aac264d3f777c))
* **mcp:** improve app host session check, nature tokens, head binding fallback, deploy waitMs and structured inputs ([c6590b5](https://github.com/nolotus/bun-nolo/commit/c6590b5b7e3528d31f0d85710e10e3944e1b991f))
* **mcp:** improve app host session check, nature tokens, head binding fallback, deploy waitMs and structured inputs ([ab1e30e](https://github.com/nolotus/bun-nolo/commit/ab1e30efac120e4a4940b52b973f88ee4a7757f9))
* **space:** open more menu for dangling items and auto-prune server space refs ([d6fe11f](https://github.com/nolotus/bun-nolo/commit/d6fe11f886780bda5b51f54473d952eb8ef599f7))
* **ops:** stream R2 WORM backup hash, upload, and restore to avoid VPS OOM (#752) ([cb4f5bc](https://github.com/nolotus/bun-nolo/commit/cb4f5bc871db4c7ea7920053432ca174ffc2e32c))
* **auth:** type handleGetUser and handleGetUserGrowthReport with AuthRequest for typecheck:ai ([1c282be](https://github.com/nolotus/bun-nolo/commit/1c282be1e098a665f0be040ed92ea196a2eae7b4))
* **agent-run:** unify background run progress across Web/Desktop/RN and eliminate progress write amplification ([e64bd99](https://github.com/nolotus/bun-nolo/commit/e64bd99a74c501e1fa101883a5ca9ea46bff2e05))
* **database-engine:** forward authorityBacking through withPublicationBatch for backfill-sys-db-v1 unwrap (#780) ([cb6a873](https://github.com/nolotus/bun-nolo/commit/cb6a8735673250b3b6c8a832df7a26cd089f6c79))
* **database-engine:** forward authorityBacking through withPublicationBatch for backfill-sys-db-v1 unwrap (#780) ([ac90c42](https://github.com/nolotus/bun-nolo/commit/ac90c42307894986361993e70036663313ca2220))
* **memory-vnext:** preserve explicit resident memories under PURE_READ and deduplicate promoted st-legacy states (#789) ([0dbad77](https://github.com/nolotus/bun-nolo/commit/0dbad77fdbc6993a7ceffe3e89473a5410e62cdf))
* **memory-vnext:** preserve explicit resident memories under PURE_READ and deduplicate promoted st-legacy states (#789) ([368b452](https://github.com/nolotus/bun-nolo/commit/368b452b19e40944cea593cc765458518d81a583))
* **memory:** normalize Level v10 undefined missing-key reads to null in vnext store (#809) ([6de5761](https://github.com/nolotus/bun-nolo/commit/6de57615a411ed12f3efa4f92d3d11b22929c32d))
* **memory:** normalize Level v10 undefined missing-key reads to null in vnext store (#809) ([8af36b5](https://github.com/nolotus/bun-nolo/commit/8af36b58e72d093aa604ae462629a17e1d936baa))
* **database-engine:** fix routed compareAndBatch in sys.db cutover and log MCP app tool errors (#808) ([c453f06](https://github.com/nolotus/bun-nolo/commit/c453f06c1acfbfbd15edc51bfda8d1abb8a612ce))
* **database-engine:** fix routed compareAndBatch in sys.db cutover and log MCP app tool errors (#808) ([af15662](https://github.com/nolotus/bun-nolo/commit/af1566216b96cf18a2d9bfa1cd9331ed4bc41d8f))
* **database-engine:** route pro-pass:* entitlement ledger keys to Type 1 sys.db (#858) ([dde842e](https://github.com/nolotus/bun-nolo/commit/dde842e78f786e1313cc621a3cd7ff47b8e18446))
* **alpha:** resolve Recharge userId ReferenceError and PR #864/#865 typecheck errors (#866) ([07b902b](https://github.com/nolotus/bun-nolo/commit/07b902b0ef637829e7cffca6dd3d57793f908984))
* **auth:** split cross-plane sys/state batches in signup, OAuth, and user delete (#867) ([39785c4](https://github.com/nolotus/bun-nolo/commit/39785c4eddaa833ca985edbc0ec8e48ef15d5fdd))
* **auth-web:** coalesce optional funnel counts in UserGrowthPanel (#874) ([e74fd4c](https://github.com/nolotus/bun-nolo/commit/e74fd4cfa6ded309550ed59201898dfe38d18684))
* **cli:** use appCommandShared helpers and AppCommandDeps in appScreenshotCommand (#875) ([f609073](https://github.com/nolotus/bun-nolo/commit/f609073f846d7e192e6083561ded70ae1a6abd08))
* **auth:** hotfix cross-plane sys/state batches in signup, OAuth, and user delete (#867 + #872) (#876) ([be5136d](https://github.com/nolotus/bun-nolo/commit/be5136d52a63647a135d7cb8abf84a6b9746983f))
* **security:** bound cliLogin sessions against OOM DoS (O(1) poll, collision & double-auth guards) and stat-cache buildManifest (#897) ([433fb15](https://github.com/nolotus/bun-nolo/commit/433fb15a60c001ba11eb8e8931e82fab0bbee09b))
* **chat:** resume agent after tool confirm, optimize dialog owner registration, enrich diagnostics, redact aux LLM inputs, and show undeployed app empty state ([68bf0d4](https://github.com/nolotus/bun-nolo/commit/68bf0d4e4d4149e258dffc21d14cdb71529b872c))
* **shared:** add optional powershellCommand to PublicDownloadsPayloadSchema (#922) ([5c6d6e4](https://github.com/nolotus/bun-nolo/commit/5c6d6e46f65330f0bc493fb43de41b5266fca29b))
* **desktop:** dispatch internal authority-broker commands before instance-lock focus ([a634cb1](https://github.com/nolotus/bun-nolo/commit/a634cb1935b09267ce8c50e440e76049f07c0e98))
* **ui:** fix split preview swap grid row, add close button, and compact code blocks ([e610d62](https://github.com/nolotus/bun-nolo/commit/e610d62eedf359b38d8572101be82210d8828ae5))
* **agent-runtime:** collapse shell progress noise, fix single-line spill, and harden title/tool errors ([6c0fbdb](https://github.com/nolotus/bun-nolo/commit/6c0fbdb73b6d5ce78fed161e656068727afb4c70))
* **chat,server:** throttle auto dialog title LLM calls and slim title context ([2b2c3ac](https://github.com/nolotus/bun-nolo/commit/2b2c3ac78c54d361e695c5db9e5437aeec984fec))
* **database-engine:** import isTombstoneRecord from core/db/tombstones to preserve zero-upward-dependency boundary (#927) ([875690c](https://github.com/nolotus/bun-nolo/commit/875690c17bfc2b37fbd87b5997bb70194d5f6e29))
* **database-engine:** import isTombstoneRecord from core/db/tombstones to preserve zero-upward-dependency boundary (#927) (#928) ([1e629e0](https://github.com/nolotus/bun-nolo/commit/1e629e0a425cde1f57951967a1a1c6760149bed6))
* **cli:** fix Windows update script backslash escaping, drop nolo.ps1 shim, and register retroactive review for #920/#922 ([86c5a02](https://github.com/nolotus/bun-nolo/commit/86c5a024ae62c6b310fd3cc4ffa31d5ec01ed228))
* **gemini,chat:** route platform-hosted Gemini 3/4 tools via native generateContent, restore OpenRouter fallback, and classify SSE busy/upstream errors ([9b207c4](https://github.com/nolotus/bun-nolo/commit/9b207c4dc7f3137e07885a72aee36c12e9c22990))
* **gemini,chat:** route platform-hosted Gemini 3/4 tools via native generateContent, restore OpenRouter fallback, and classify SSE busy/upstream errors ([084dee4](https://github.com/nolotus/bun-nolo/commit/084dee4bb8be19a9255c2bff0cd72c7ccce8404b))
* **agent-runtime,server:** block tombstone resurrection in resolvePlatformAgentRecord and converge read/agentLookup (#974) ([326386f](https://github.com/nolotus/bun-nolo/commit/326386fae0cc518e8db84965709e158bc3cdb873))
* **alpha:** resolve blocking typecheck:server errors across managedApps, noloAppSdk, and mcp-outbound (#980) ([9315df6](https://github.com/nolotus/bun-nolo/commit/9315df6a334136411ccf6c180069b722f4db5d0b))
* **agent-runtime,server:** unify public catalog agent resolution, fix 404 on unseeded plaza agents, and add smoke probe (#982) ([7861ccd](https://github.com/nolotus/bun-nolo/commit/7861ccdc7cdee3bf6d61233dde7c0dd0f4c5716d))
* **gemini,server,ai:** Phase 1 hardening + 2026-12-08 Gemini incident postmortem (#985) ([29f3818](https://github.com/nolotus/bun-nolo/commit/29f3818d372ab2c2a683a1daaf2d0e2c97e5107d))
* **runtime:** bound 4 unbounded runtime Maps and fix compactedHistoryArchive LRU eviction ([234cc54](https://github.com/nolotus/bun-nolo/commit/234cc547aa7b4d12f171d70a1ea4aff94f971eda))
* **ai:** bound cliSessions with LRU max cap and 6h TTL eviction ([e716f14](https://github.com/nolotus/bun-nolo/commit/e716f145ff775efa54034253dc57896f8c3fe020))
* **cli:** add explicit parameter types to 6 fetch mocks to satisfy typecheck:cli baseline ([d29f1f5](https://github.com/nolotus/bun-nolo/commit/d29f1f511553bb6954e8f844d2f2027164ab3e0e))
* **managed-apps:** fix alpha typecheck errors and anonymous access policy from 82febdf6a (#1072) ([cab65a9](https://github.com/nolotus/bun-nolo/commit/cab65a93123f0fef1a2acfc068b10ee9ee04f4c9))
* **cli:** lazy-import LevelDB owners in localLevelDbCleanup (#1081) ([eadba26](https://github.com/nolotus/bun-nolo/commit/eadba2660b6fc72854d731fd8ffae127043d147b))
* **cli:** 修复 tuiSummaryLlmCaller 单测中 complete 参数个数触发 TS2554 ([bad093e](https://github.com/nolotus/bun-nolo/commit/bad093eec40ed7b3f9629c7d67ecb15c45af85fd))
* **muse-ember:** switch to native Responses wire with encrypted reasoning replay and prompt_cache_key passthrough ([b9640f2](https://github.com/nolotus/bun-nolo/commit/b9640f25c63b19ea243fbd44431ff1a3d8039b22))
* **chat:** unify public catalog agent overrides on client, add 8K image size, and warn on 0-image tool output ([1fab003](https://github.com/nolotus/bun-nolo/commit/1fab003201aadff1de4e5e7639690b2a74e3a219))
* **image:** respect NOLO_DATA_DIR for uploads on shadow slots and polish image/code-block UI ([3e7eed1](https://github.com/nolotus/bun-nolo/commit/3e7eed1b57a86f325cb7db4a2c4a0504f36ebdf2))
* **image:** render tool images at natural aspect ratio with checkerboard, strip filePath, and harden NSFW moderation ([ab8e9c2](https://github.com/nolotus/bun-nolo/commit/ab8e9c2c1bb193882f7d3cc87fc8d1caea011930))
* **agent-runtime:** strip historic tool-turn narration for muse-ember-1.1 Responses replay ([7c55128](https://github.com/nolotus/bun-nolo/commit/7c55128a3d873d00a685e7ffceea2f59b99c472e))
* **tools:** transparently retry 503 core_draining in callToolApi and tighten drain retry interval ([33cde2b](https://github.com/nolotus/bun-nolo/commit/33cde2b39fcb7d4be617ff87d2c87e38146b70b8))
* **image:** exclude runtime meta tools when checking dedicated image agent short-circuit ([16ab600](https://github.com/nolotus/bun-nolo/commit/16ab6003d5a5acd1a35a8fb6cc43d4f901059515))
* **database-engine:** use prepare() in sqlite iterator and add dual-plane E2E ([3b1d509](https://github.com/nolotus/bun-nolo/commit/3b1d5091ee8fc87ed70adf7f360c86d353ea5dcc))
* **server:** harden auth, sqlite cursor, space scan and chat tail latency ([0d22632](https://github.com/nolotus/bun-nolo/commit/0d22632fbaa4cc0aacc21597def930fe34577688))
* **server:** harden moderation, waffo refund, overlay CAS, app list and space locks ([581da8c](https://github.com/nolotus/bun-nolo/commit/581da8c857fb7c9f11d19a5b1303c7ba43eebf80))
* **chat:** harden web 409 recovery, image SSRF/timeouts and oversized tool fallback ([2c6f8c5](https://github.com/nolotus/bun-nolo/commit/2c6f8c5a5ec0390d069f9613b4efffce06410568))
* **server:** fix share table IDOR, cover XSS, WS hijack, OOM limits and SQLite backup ([7a0139b](https://github.com/nolotus/bun-nolo/commit/7a0139bc114742c749820fd60f5fedff4c54c4be))
* **app:** preserve doc drafts, table column widths, agent tool safety and sync cursor guard ([c7d776e](https://github.com/nolotus/bun-nolo/commit/c7d776edd1cb59307be61ee340f1a9fc8ff06c0a))
* **server:** add deploy chunk fallback and harden billing, sandbox and desktop security ([68be058](https://github.com/nolotus/bun-nolo/commit/68be0586c273ee64f0864d55f5d9213924d4bc0e))
* **db:** harden SQLite migration, WAL/shutdown safety, dual-plane locking and chat queue UI ([ff6ead3](https://github.com/nolotus/bun-nolo/commit/ff6ead306432fcc0909f9dbd74c6e93524827a1a))
* **cli:** resolve typecheck:cli narrowing in tuiSlashRouter and add --exclude-users to activity report ([83181d4](https://github.com/nolotus/bun-nolo/commit/83181d4b05fbfcbac265b9545cc8f36fd4621848))
* **clients:** bound desktop, React Native, and web client state caches ([b3af426](https://github.com/nolotus/bun-nolo/commit/b3af4264ea487bd9b7f411a18852d25cdb4a47df))
* **render:** retain bounded canvas patch replay log across remounts ([5710760](https://github.com/nolotus/bun-nolo/commit/5710760b162932d00771831cabc7bad85ff09b88))
* **agent-runtime:** throw DataCloneError on symbols in clonePlainValue ([a13a27e](https://github.com/nolotus/bun-nolo/commit/a13a27ead8b3f0e6ef8df6a6559689da321054d3))
* **security:** 补齐 Grok STT 密钥脱敏与规范对话消息写入归属校验 ([33290cd](https://github.com/nolotus/bun-nolo/commit/33290cdf1e61d90226df597c333aa6edac987dc3))
* **table:** 补齐 uiTableState dbKey 回退与回填脚本缺参早退 ([0b8db07](https://github.com/nolotus/bun-nolo/commit/0b8db0714e4dca345d4f8558784a8db4f02382d0))
* **billing:** 收敛 GLM 5.3 Flash 单源价表与内置 Nolo 身份判定 ([19d8708](https://github.com/nolotus/bun-nolo/commit/19d870824829710b2e0831d4451a3762d03a8ee1))
* **security:** 修复 secretScan 引号内含撇号时段落漏报 ([cfced14](https://github.com/nolotus/bun-nolo/commit/cfced1475247a35b0677ca8256619bed8c3579db))
* **server:** use AuthorityStore capabilities instead of hardcoded level driver check ([3697be7](https://github.com/nolotus/bun-nolo/commit/3697be7dc1d160e15a23ae7590f6fc0924641eca))
* **database-engine:** guard SQLite broker from LevelDB repair and align alpha typecheck assertion ([caa9631](https://github.com/nolotus/bun-nolo/commit/caa96310a671fb1a980ce741bf833d5b47465b7a))
* **cli:** deduplicate remote sync ops by key to avoid invalid_message_key 400 ([3295d8c](https://github.com/nolotus/bun-nolo/commit/3295d8cc39f04b875e9cb97017b6f2cf44b68ec6))

### Performance Improvements

* **sync:** native batchGet for tenant snapshot and dialog-message portability imports (#629) ([0a629f4](https://github.com/nolotus/bun-nolo/commit/0a629f43d418ebd0b8858794798efb4120610bd6))
* **storage:** add native batchGet parity to SQLite and Memory authority stores (#630) ([6d062c1](https://github.com/nolotus/bun-nolo/commit/6d062c17b8d7f087fed4f036c4862717051915f7))
* **web:** stabilize MessageList scroll listener and avoid per-token scroll-shadow attribute thrash (#636) ([cf9adeb](https://github.com/nolotus/bun-nolo/commit/cf9adebccc4128fa662371abe573320b5a02d3d6))
* **mcp:** reuse Ajv instances and add bounded LRU cache for compiled tool schemas (#640) ([a0f346b](https://github.com/nolotus/bun-nolo/commit/a0f346bf37183b66b2b653ad89c2ba1a19b51491))
* **release:** parallelize desktop/CLI publishing and harden release pipeline gates ([42c9155](https://github.com/nolotus/bun-nolo/commit/42c9155f05bf328583d7a38b7578b106ac16026e))
* **harness:** Wave W lossless 4-surface static system prompt slimming (-1,927 tok/round) (#667) ([cd1676f](https://github.com/nolotus/bun-nolo/commit/cd1676f32548f06c3083a03addf05dc54e9e82e4))
* **harness:** Wave Y slim remaining 10 4-surface static prompt blocks (-827 tok/round) + round-0 wire tool budget ratchet (#678) ([a8d8aad](https://github.com/nolotus/bun-nolo/commit/a8d8aad3eca8dc4c9648f915d3f02dc90b767fb4))
* **harness:** Wave Z slim dispatchIntent=true orchestration & selection protocols (-4,565 tok/round) across CLI/Desktop/Web/Server (#684) ([7714af2](https://github.com/nolotus/bun-nolo/commit/7714af20128627ea171ebdb0d9c8ad10423d3467))
* **sync:** maintain authoritative in-memory stream head index for O(1) zero-I/O sync & writes (#755) ([68e8f51](https://github.com/nolotus/bun-nolo/commit/68e8f511dc71df2128cefe252e65a37dff89cec1))
* **auth:** add per-store write-through LRU cache for hot-path device revocation checks (#758) ([2426daa](https://github.com/nolotus/bun-nolo/commit/2426daae1fdc7b675133efd5b35bae192aa10900))
* **web:** incremental O(N) block-freezing streaming Markdown parser with memoized top-level blocks (#759) ([6e057a7](https://github.com/nolotus/bun-nolo/commit/6e057a725bbed469213751e7589d28538c6ff86f))
* **memory:** add compiled inverted token index for Memory vNext local recall (120x faster) and batched iterator scans (#763) ([830d36c](https://github.com/nolotus/bun-nolo/commit/830d36c7b315f1b10f3e47a24d124c61db45c7c2))
* **database-engine:** forward batchGet and authorityBacking through diskSpaceFuse ([ff4f76b](https://github.com/nolotus/bun-nolo/commit/ff4f76b52e0b1eb24346e3de568671061e441d80))
* **database-engine:** add hardware-adaptive LevelDB tuning and cold-scan fillCache bypass ([23eed93](https://github.com/nolotus/bun-nolo/commit/23eed93bd66bff5a312bc3333cd7e8a195516507))
* **auth:** cache deny-ip/tokens/assets and use native Ed25519 verify on hot path ([1b11c6e](https://github.com/nolotus/bun-nolo/commit/1b11c6e147c3d3bd0557c9f2f7eab4763cd387e3))
* **server:** adapt heavy-route prewarm to RAM, coalesce SSR writes, and add fail-closed drain bypass ([b283508](https://github.com/nolotus/bun-nolo/commit/b283508a9d5c57dd7e42f9d8d827aa924679609e))
* **server:** bound user SQLite/lock/machine maps, coalesce SSE heartbeats, and async CAS I/O ([cc63362](https://github.com/nolotus/bun-nolo/commit/cc6336267962d0257ffe33a9b8bbd2f21fe48ad2))
* **database-engine:** replace global write Mutex with 64-stripe lock and decouple scheduler execution ([16197d1](https://github.com/nolotus/bun-nolo/commit/16197d1d70b68d59690f77b337ce9a89a82dd0c7))
* **memory-vnext:** add write-through catalog cache (190x recall) and vNext correction decay (#770) ([d3d7999](https://github.com/nolotus/bun-nolo/commit/d3d7999192ad9b7e2148e91f33e42af546654f70))
* **server:** add CPUQuota, fair concurrency gate, and idle-first LRU pool for app sandbox ([ecf4191](https://github.com/nolotus/bun-nolo/commit/ecf4191c149504a9b340ca7f426053a3e46078dd))
* **server:** add Shared-Nothing multi-core tenant sharding foundation and router ([bded58a](https://github.com/nolotus/bun-nolo/commit/bded58aa1ca0aab99b002a032f79fef80f0a9c39))
* **editor:** add two-tier WeakMap block highlight cache to Slate syntaxHighlighting and hoist renderText in StreamingInlineReactArtifact (#899) ([de178dd](https://github.com/nolotus/bun-nolo/commit/de178dd2ebde23ac2fdc1d7b7b353c6c164b95e2))
* **ai:** zero-alloc charCodeAt estimateTokenCount (36x faster) and WeakMap memoization for Valibot tool schemas (#900) ([cb3221c](https://github.com/nolotus/bun-nolo/commit/cb3221c45c6bc470e44f6218c62a7b5c41a4c476))
* **desktop,agent-runtime:** silence process-query log spam, compact shell tool payloads, and prevent double spilling ([3def2df](https://github.com/nolotus/bun-nolo/commit/3def2dfa031bb85e0914b1fe20f6646f33cc8a48))
* **storage:** batch cold auth report & engine iterators with fillCache:false and native batchGet conflict checks in delete ([9c0a94e](https://github.com/nolotus/bun-nolo/commit/9c0a94e1dd0839ae6f5188eba71b8981277a9567))
* **editor:** add WeakMap-cached zero-alloc wordCount (49.7x faster) and hasPlainCodeBlock subtree cache ([9fc7620](https://github.com/nolotus/bun-nolo/commit/9fc7620e81d9abc9e31d6c4630d62c25c15347c6))
* **cross-platform:** memoize shared runGraphClientStore summary (25.8x faster) and lazy-stringify/memo RN ToolMessageContent ([0da3487](https://github.com/nolotus/bun-nolo/commit/0da3487d36fbf4f38c436f98f39b3aa2bbda815e))
* **ai:** batch Memory vNext archive lookup via batchGet (1.77x faster) and upgrade public-agent & token cold iterators with fillCache:false ([ac5efcf](https://github.com/nolotus/bun-nolo/commit/ac5efcf6b3319c7a1b3c20b3de3990a051227a77))
* **agent-runtime:** pre-tokenize targetLine & single-pass charCodeAt scan in findClosestEditSnippet (1.73x faster) ([cf2c2ec](https://github.com/nolotus/bun-nolo/commit/cf2c2ecce539856a3d1c57b6ff05728d1307665c))
* **storage:** use readIteratorWindow and fillCache:false on remaining analytics and reconciliation scans ([ea65956](https://github.com/nolotus/bun-nolo/commit/ea659564d6713a1bd9b593a8d9f18db1ce744f4a))
* **ci:** persist cross-turn reasoning_items, fix promoted bundle-key, and split SSR bwrap tests ([52142fa](https://github.com/nolotus/bun-nolo/commit/52142fabd14ee10ec12cab902768ae867d7a01e2))
* **image:** optimize continuous image editing latency and follow-up UX ([79965a0](https://github.com/nolotus/bun-nolo/commit/79965a05b33524de6e04dbbf877957a1186a7dea))
* **image:** downscale moderation payloads with sharp and hug single-image card width ([f1ab795](https://github.com/nolotus/bun-nolo/commit/f1ab795f54ecb17b495f0a62b38a6c63b3ca2c99))
* **image:** short-circuit Round-2 LLM for dedicated image agents and cap single-process drain wait at 10s ([252bd15](https://github.com/nolotus/bun-nolo/commit/252bd1519e28ca291d446aa2401d15db3fd02256))
* **database-engine:** enable WITHOUT ROWID and transparent zstd compression for sqlite store ([a716c33](https://github.com/nolotus/bun-nolo/commit/a716c33e78c2ab27780d3b3e52c6a0f6ded9d347))
* **migrate:** add bulkLoadMode, 10k batching, and disk budget guard for sqlite migration ([82f9faa](https://github.com/nolotus/bun-nolo/commit/82f9faa9fe8d21d1a83a84749d2ae5ff10904996))
* **database-engine:** use 8KB page_size for SQLite state/overlay and 4KB for sys ([51223d4](https://github.com/nolotus/bun-nolo/commit/51223d4aa504f166688c40562694ec2d561b6aa5))
* **server:** eliminate auth serialization, lock leaks and scheduler stalls ([a6e9854](https://github.com/nolotus/bun-nolo/commit/a6e9854b32efedc9887c6addde4f0f58dae9d323))
* **web:** skip closed command-palette sync, pause hidden polling and stabilize tool hydration ([61797a8](https://github.com/nolotus/bun-nolo/commit/61797a82034a1e9fc66951421fcedfac1294c6ca))
* **ai-token:** migrate remaining iterators to batched nextv + fillCache:false and bound fallback warning set ([d84dfc7](https://github.com/nolotus/bun-nolo/commit/d84dfc76fad1dd0f2f043c1a317a1baee345b675))
* **database-engine:** migrate all remaining scans to batched nextv + values:false cascade delete + migrationLedger batchGet ([4f1220a](https://github.com/nolotus/bun-nolo/commit/4f1220a179f42e283648fdd4d91963c7fd41fa05))
* **database:** batch nextv + fillCache:false iterators in sync/table/client and eliminate sort allocations in protectedSyncJsonEqual ([7742196](https://github.com/nolotus/bun-nolo/commit/7742196028b085208579a14fbb09571c1f1139a1))
* **ai-memory:** migrate all memory scans to batched nextv iterators with fillCache:false and batchGet ([1cf34ca](https://github.com/nolotus/bun-nolo/commit/1cf34ca59808c2dea1b463c673d242749b095299))
* **render:** replace JSON round-trip clone and cache Intl formatters ([2afd0a5](https://github.com/nolotus/bun-nolo/commit/2afd0a57edb63750232852c1acaa87b7cf7fccf9))
* **chat:** incremental ThinkingSection parsing and LRU-cached ReadOnlyMarkdownContent ([fa1a3bd](https://github.com/nolotus/bun-nolo/commit/fa1a3bdb42b81e69193ba1ea7276344b66cc8bf8))
* **ai:** eliminate hot-path JSON clones, precompile regexes, and bound formatter cache ([eb6f9e5](https://github.com/nolotus/bun-nolo/commit/eb6f9e5b43b98d8385f8b47cf4beebf87f9f9921))
* **agent-runtime:** switch remaining cold scans to nextv batching and fillCache:false ([9b8398c](https://github.com/nolotus/bun-nolo/commit/9b8398c4a89dfd40d01c4dfe1a902d299a079325))
* **agent-runtime:** replace structuredClone hot paths with clonePlainValue and bound warnedReasons ([c3e3431](https://github.com/nolotus/bun-nolo/commit/c3e3431795a6ab14c383c338c0b95fcda5c290b5))
* **ai:** accelerate memory ranking, vNext local recall, and work context filtering ([2d71677](https://github.com/nolotus/bun-nolo/commit/2d71677aafdba20b840fc5a1a68415cbdc37bbb0))
* **frontend:** bound chat/render state maps and eliminate remaining structuredClone calls ([df1c0f3](https://github.com/nolotus/bun-nolo/commit/df1c0f3828f2f81f694b31051ec6ce15ce780a46))
* **auth:** migrate all 7 auth/server range scans to batched nextv iterators with fillCache:false ([912e935](https://github.com/nolotus/bun-nolo/commit/912e9354e1e6064d2ee28d3a7876821579f2556b))
* **share:** switch all 12 bare email and share server iterators to readIteratorWindow + fillCache:false ([db8b340](https://github.com/nolotus/bun-nolo/commit/db8b3407fc6d89a6aeae6918fced06eac20316e2))
* **core:** eliminate execution-plane structuredClone calls via clonePlainValue and bound readiness cache ([b09a699](https://github.com/nolotus/bun-nolo/commit/b09a699553e813826aaf19870c5a53edbb2eb4d6))
* **ci:** parallelize TYPECHECK_LANE gates and align CLI SQLite broker path check ([674c9c2](https://github.com/nolotus/bun-nolo/commit/674c9c287c55683f9246bc3e778f21bce53cf5e5))

### Reverts

* **cybot:** restore dialog.cybots, message.cybotKey, and token.cybotId reads before data migration ([8cf6530](https://github.com/nolotus/bun-nolo/commit/8cf653028751ec87085d0c9ef2225efcad8cc639))
* **cybot:** restore dialog.cybots, message.cybotKey, and token.cybotId reads before data migration ([41058b3](https://github.com/nolotus/bun-nolo/commit/41058b38fba4cecfaf26b3c580814b1eac8cf675))


## 0.260.0 (2026-12-05)

### Features

* **zoho-mail:** add one-click Zoho Mail OAuth connect and read-only chat tools ([486c6ce](https://github.com/nolotus/bun-nolo/commit/486c6ceae66b6b147685157b14cd7d0d5a84f4a7))
* **mcp:** add OAuth 2.1 auto-discovery and redirect connect for custom HTTPS MCP ([bbc15d1](https://github.com/nolotus/bun-nolo/commit/bbc15d17d6e4daab12d2dceaf5188bba411bf784))
* **zoho-mail:** add Zoho Calendar incremental OAuth and unified O(1) web MCP tools ([a523850](https://github.com/nolotus/bun-nolo/commit/a523850476f9bd8ef29c69ca55790223f318adf9))
* **mcp:** add local stdio MCP transport and Colab MCP preset ([68b5d6f](https://github.com/nolotus/bun-nolo/commit/68b5d6f03873afd14a80b760422e565666f87341))
* **automation:** support once triggers, stopPolicy, and machine executionTarget ([8c9a65e](https://github.com/nolotus/bun-nolo/commit/8c9a65e856d850c2ee75e5a7e95e92d55cece95b))
* **server:** consolidate Cloudflare browser rendering 4-in-1 and add contracts (baseline 85 -> 78) ([efa5513](https://github.com/nolotus/bun-nolo/commit/efa5513e825f3948757d057cfe40337def9b98b7))
* **server:** add Valibot API contracts for billing ledger and artifact routes (baseline 78 -> 64) ([ddb6f5b](https://github.com/nolotus/bun-nolo/commit/ddb6f5b754b88c0952e586d33994bbf61173e5b1))
* **automation:** add local daemon scheduler, misfire guard, preflight probes, and CLI commands ([b3bf9fc](https://github.com/nolotus/bun-nolo/commit/b3bf9fc3c6264062d8891734adc838b36f70e076))
* **server:** add Valibot API contracts for media, zoho-mail, and usage routes (baseline 64 -> 43) ([ff30c6a](https://github.com/nolotus/bun-nolo/commit/ff30c6a8c1a9e1c113aa5e61a8f854187ef933f0))
* **server:** add Valibot API contracts for core and devTool routes (baseline 43 -> 20) ([361fd71](https://github.com/nolotus/bun-nolo/commit/361fd7196fcf6ed71e7deff4fd25b004188bdf84))
* **server:** contract final 20 /api/* routes and zero out legacy baseline (20 -> 0) ([bee90f6](https://github.com/nolotus/bun-nolo/commit/bee90f69a14ed2db96301a3f65aec775bc23e874))
* **server:** unify 3 image generation routes into /api/media/image and tighten Valibot schemas ([1f4f496](https://github.com/nolotus/bun-nolo/commit/1f4f4963a84a593e93f32ffb69ba3a820c113248))
* **portability:** add cross-platform chat and memory import/export ([e79c587](https://github.com/nolotus/bun-nolo/commit/e79c58708c2e6a2a6a338ae92790fb01f4e0aa17))
* **contracts:** add zero-magic cross-platform createContractClient with :param interpolation ([efe517f](https://github.com/nolotus/bun-nolo/commit/efe517fe6eae6275720678513e41c75f32a8db86))
* **portability:** add DeepSeek, Grok, Gemini Takeout parsers, sidebar badge, and CLI commands ([5ac4885](https://github.com/nolotus/bun-nolo/commit/5ac4885f8d9e3ab40cdb82bb4ca379bc997fcf0f))
* **web:** redesign plugin explore plaza with connected overview and task grouping ([88a9c4f](https://github.com/nolotus/bun-nolo/commit/88a9c4febf4fa1d1a523b1209b3472fcc5e8f9ed))
* **zoho-mail:** add ISO timestamps, attachment metadata, and bounded batch read ([8000a5e](https://github.com/nolotus/bun-nolo/commit/8000a5ebb3f49a2b0fb0a77f505009a9f3dff612))
* **gmail:** add managed read-only Google OAuth MCP integration ([4f8c462](https://github.com/nolotus/bun-nolo/commit/4f8c4624ca4596e615dc5fc95f9904e62cc5f8fc))
* **chat:** readable MCP tool rows, server execution location, and tighter dialog titles ([055323a](https://github.com/nolotus/bun-nolo/commit/055323aa8f2467d7cf2363e5b720f3b0e83795d0))
* **web:** wire Gmail OAuth status into plugin plaza and unify card badges ([eaa7a98](https://github.com/nolotus/bun-nolo/commit/eaa7a98731b81b9d3f6ec904844be78084675bd7))
* **runtime:** record read-only dialog origin metadata for TUI and desktop ([b2fdbd3](https://github.com/nolotus/bun-nolo/commit/b2fdbd345dbe565c5f9a3e686a92d9c1777277f1))
* **gmail:** add incremental read-only Google Calendar OAuth MCP support ([d433f4e](https://github.com/nolotus/bun-nolo/commit/d433f4ec92191adf9dabc54b60b056c12a19d3c4))
* **connector:** enforce strict workspace authorization contract across server and connector ([cb6dc9b](https://github.com/nolotus/bun-nolo/commit/cb6dc9be6bb61128839c81d3bcce1b118e7ab7d5))
* **rn:** flatten workspace sidebar and home stream with local-first auth and gesture dismiss ([1b204c0](https://github.com/nolotus/bun-nolo/commit/1b204c01f89551cdff486a63bfaea60240b266f3))
* **rn:** adopt server-owned foreground turns, nanostores recovery, and exact executionId stop ([ef474fb](https://github.com/nolotus/bun-nolo/commit/ef474fbcff5b86f9d2c3066c4ca86594b4e2ce9a))
* **github-mcp:** add server-managed read-only GitHub OAuth MCP integration ([f148672](https://github.com/nolotus/bun-nolo/commit/f148672ff394740f787c258d148b521861816d3b))
* **web:** wire Google Calendar and GitHub OAuth into plugin plaza and chat presentation ([8c7d749](https://github.com/nolotus/bun-nolo/commit/8c7d74983dcd4914d2f4e6cb738e0e237d31ed29))
* **compaction:** P0 observability attribution, summary structure inspection, and CLI report (#271) ([ba6c1eb](https://github.com/nolotus/bun-nolo/commit/ba6c1ebc2bb97a8183a50db744d5738509e5d7df))
* **compaction:** P1 deterministic eval bench + P2-1 bounded readFile ops cap (#274) ([6e7c7ef](https://github.com/nolotus/bun-nolo/commit/6e7c7efa07d7b4a75bb3f730624848e3d09319a6))
* **compaction:** add T+1 post-compaction verification telemetry and semantic eval layer (#275) ([3e0d9ec](https://github.com/nolotus/bun-nolo/commit/3e0d9ec174d33b05b79fb92fa08c6a062c716a48))
* **rn:** redesign flat full-screen AuthScreen with inline server picker and session commit serialization ([51a50fe](https://github.com/nolotus/bun-nolo/commit/51a50fe70f2058497ebf0e1d4b2fcda50fbf29b2))
* **ai:** prefer GPT for deep systems and architecture consultation ([c272a27](https://github.com/nolotus/bun-nolo/commit/c272a27a872538b5e7cb17b22dbf442fcd15e258))
* **database-engine:** add store-owned dialog turn authority primitives ([ddfce2c](https://github.com/nolotus/bun-nolo/commit/ddfce2c831f58549fba9cf60ca524907abcd2615))
* **server:** wire agentRun lifecycle to store-owned dialogTurnAuthority ([a7797b2](https://github.com/nolotus/bun-nolo/commit/a7797b2c98c48c0728f9ff3339a8a6ce6f60086f))
* **rn:** enable origin machine continuity, offline guard, and 409 dialog_busy observation ([169d9ad](https://github.com/nolotus/bun-nolo/commit/169d9adaba6beb5744bccf521e024aeddf86d2d9))
* **database-engine:** support lockless mode="idle_sync" on commitDialogTurn ([89598f8](https://github.com/nolotus/bun-nolo/commit/89598f887282ac3e8170dcfb54dc71974dfdeb07))
* **cli:** wire TUI, Connector, and remote sync to store-owned dialogTurnAuthority ([a7af8b0](https://github.com/nolotus/bun-nolo/commit/a7af8b0fd124189aafa2fec26e7170dc00f5bd9d))
* **database-engine:** detect outdated authority broker protocol with actionable restart guidance ([6608f71](https://github.com/nolotus/bun-nolo/commit/6608f71de1b682def8d6c0ae0b0d378cda957d97))
* **cli:** catch up remote dialog turns and align sync watermark on TUI resume ([51ca63f](https://github.com/nolotus/bun-nolo/commit/51ca63f98bf38de3049cf170123967f1b3e5b15c))
* **rn:** compact chat detail header with safe-area and refine chat icons ([30a1cef](https://github.com/nolotus/bun-nolo/commit/30a1cef8362b4a4b722e53d436728a67a14b5087))
* **chat:** paginate initial RN history, coalesce machine probes, and harden chat error recovery ([7928c7c](https://github.com/nolotus/bun-nolo/commit/7928c7c72029da54fa4b67f68eb636340e578ad2))
* **browser-connector:** filter decorative icons, fix open-tab --active, and add click settle observation ([05a4a2b](https://github.com/nolotus/bun-nolo/commit/05a4a2b33480a6e7173845867df9b902b7f7eb58))
* **mcp:** add 6 CRM table tools with atomic space mount and explicit-key batch upsert ([2acaa1c](https://github.com/nolotus/bun-nolo/commit/2acaa1c5f8ca7d27b1f3f4e5a3c1cc727f86bcae))
* **server:** add managed apps P0.1 bare-Git source service and atomic compareAndBatch ([79655c9](https://github.com/nolotus/bun-nolo/commit/79655c94a1eb49d249fca6c42afe76d0030f0cc5))
* **connector:** stream live deltas immediately with canonical sync and process-group lease fencing ([54f3c45](https://github.com/nolotus/bun-nolo/commit/54f3c4582eca7b28f6870dd7fefaa0485a1db06e))
* **agent-runtime:** add opt-in Responses tool discovery ([08cc167](https://github.com/nolotus/bun-nolo/commit/08cc167b1a87655b4ef893fa741d10ec26d65c17))
* **agent-runtime:** complete P0 deferred tool loading protocol fidelity, persistence recovery, and strategy contract ([90a1c59](https://github.com/nolotus/bun-nolo/commit/90a1c599faffb7cdb32f152d84a798deed15d8ee))
* **agent-runtime:** add P1 shared progressive discovery, Inbound MCP wiring, and compaction rebuild ([5dd253e](https://github.com/nolotus/bun-nolo/commit/5dd253ecc859fa75b3d96d02c4f7ef70fa049368))
* **agent-runtime:** add P2 Anthropic and OpenAI native tool discovery adapters, benchmark, and docs ([7fd6fdb](https://github.com/nolotus/bun-nolo/commit/7fd6fdb04b3e8276842a800221f82895f2ab5096))
* **chat:** add inline sendMessage action button with cross-view dedupe and full-text confirmation ([d5e436f](https://github.com/nolotus/bun-nolo/commit/d5e436fa1b46d72a54f54b7e3fcaed9e84e14176))
* **apps:** implement Phase 2.0 Unified App Catalog and identity/authority boundary (#277) ([d0d85cd](https://github.com/nolotus/bun-nolo/commit/d0d85cdf091d06aab3fbbf7a1650b6867b2ec9e3))
* **mcp:** add Outbound MCP Automation tools, CAS updates, cron timezone guards, and independent OAuth scopes ([e977826](https://github.com/nolotus/bun-nolo/commit/e97782693e6a7e825188d6e0ba65aeda6f70d8b6))
* **agent-runtime:** add targeted listAgents agentKeys filter, fold long changedPaths in readFile projection, and tighten delegation guardrail ([67f2ae1](https://github.com/nolotus/bun-nolo/commit/67f2ae17dc3d4598cbe744924d4fceaa5614f9a0))
* **rn:** polish mobile chat composer with unified flat capsule layout and clear button states ([5ae95c9](https://github.com/nolotus/bun-nolo/commit/5ae95c9d0960e38e7e99f51abfd75fc2e39e5bf6))
* **rn:** coalesce adjacent tool calls, drop singleton count badge, localize tool labels, and polish tool row layout ([27994f7](https://github.com/nolotus/bun-nolo/commit/27994f7a6dfd63f602fdba115cb2b481c3e197da))
* **rn:** polish assistant body alignment, chat Markdown typography, turn-scoped assistant headers, and cold-start auth hydration guard ([c52990a](https://github.com/nolotus/bun-nolo/commit/c52990a36b554b25b02a87e89080dcfd8aa8b447))
* **rn:** polish tool row readability, compact header target pill, and single-border bottom composer chrome ([e2ca2a2](https://github.com/nolotus/bun-nolo/commit/e2ca2a2d7297963df4a05d1f579a48222572bd33))
* **agent-runtime:** tighten multi-viewport paragraph, long-line, and total-length guidance in responseGuidelines ([9b6e4cb](https://github.com/nolotus/bun-nolo/commit/9b6e4cb87bd2b6df5f438fbd5e0f25ea99d47959))
* **table:** integrate and harden Phase 1BC mutation, schema, index engine & MCP ([52e2f0c](https://github.com/nolotus/bun-nolo/commit/52e2f0c782070557bfe900143a83a2964e6b59f5))
* **live-voice:** add dual-provider server runtime (gpt-live-1.1 + gemini-3.8-live), persistent $10/provider budget caps, and route-level cross-origin auth ([a7adafc](https://github.com/nolotus/bun-nolo/commit/a7adafc162eed1454979e04635753a0ce738d859))
* **chat:** remove tool-card delete buttons on RN/Web and unify cross-platform tool display language ([06762a5](https://github.com/nolotus/bun-nolo/commit/06762a5953d6481b47a4859a345d40541b0a9a04))
* **table:** Phase 1D — index fencing, unified upsert, Protected Record & offline sync ([0f9aefe](https://github.com/nolotus/bun-nolo/commit/0f9aefeae7b5e3005df36a4caa4541c54f68b9a4))
* **managed-apps:** Phase 2A ResourceRef, App Manifest, Resource Binding & Authority ([74af889](https://github.com/nolotus/bun-nolo/commit/74af889af7cbc4d6d8a94fc7db45319bf6e5ccea))
* **chat:** add dual-provider Desktop/Web LiveVoice clients with trusted paired-origin WebRTC and explicit billing states ([f2da52d](https://github.com/nolotus/bun-nolo/commit/f2da52d80947608e3bb65d7346effd3ac4200b1e))
* **agent-runtime:** unify private top-level connection eligibility, align scheduler server runs, and enforce readonly tool boundaries ([9800207](https://github.com/nolotus/bun-nolo/commit/9800207861b49d55e867cbe3878ce1efcd8b2580))
* **page,attachment:** add Phase 3A Slate source-of-truth, shared contracts, and resource adapters ([4565579](https://github.com/nolotus/bun-nolo/commit/456557929186026d88f5bf54a97dedcaf6ccec0b))
* **apps:** Phase 2B Revised — Minimal App Runtime, Table SDK, MessageChannel & Lifecycle ([17d7dd8](https://github.com/nolotus/bun-nolo/commit/17d7dd8cf0bf4403db81f56998d98ac445d8257f))
* **phase3b:** real trusted app host, lifecycle hardening & composable page/attachment runtime ([1cc7f62](https://github.com/nolotus/bun-nolo/commit/1cc7f62d8558d70d4187d895fe1dfa4e4ed5c081))
* **render:** converge #295 native table views onto #287 schema and integrate #296 architecture docs ([27448c5](https://github.com/nolotus/bun-nolo/commit/27448c5cc064a16b9cea94403887eb4c9113a6ff))
* **agent-runtime:** converge #289 agent resource domain onto #287 services and wire toolExecutor ([da919a1](https://github.com/nolotus/bun-nolo/commit/da919a1e1df73b5f391cee4af2f62ce5f6c1384c))
* **managed-apps:** integrate #291 deployment compatibility and #294 external git portability with strict security guards ([42c3194](https://github.com/nolotus/bun-nolo/commit/42c31948f829ec2eda441509c3b12173e9297346))
* **scheduler:** converge #288 automation events onto TableMutationService, SchedulerService, and account deletion ([954db60](https://github.com/nolotus/bun-nolo/commit/954db60981440dfe681ec909cc80f9bfcd0588d1))
* **database-engine:** integrate #292 pluggable blob storage and unify AttachmentResourceAdapter streaming reads ([1789177](https://github.com/nolotus/bun-nolo/commit/1789177a36ea3d7f7d3a4cfc878039abe2e9bbed))
* **server:** wire unified contracts/routes, harden table row erasure and cross-kind bindings, add §12 acceptance ([cb91bef](https://github.com/nolotus/bun-nolo/commit/cb91bef758b63b2d3a38a74bb6802cd810a8a439))
* **agent-runtime:** improve controlAgentRun list ordering, listProcesses filtering, searchFiles schema, and prompt parity ([e71e943](https://github.com/nolotus/bun-nolo/commit/e71e943cf9db76ca9962a96511bcc1cb8465713a))
* **managed-apps:** integrate PR #299/#300 with Phase 6A+ P0 security hardening and multi-user UX ([ba98691](https://github.com/nolotus/bun-nolo/commit/ba9869149b64c6215516d7b49255cf0ca6982c7f))
* **server:** deduplicate React web builders and serve react-spa as in-process static Web Artifacts ([fb350a4](https://github.com/nolotus/bun-nolo/commit/fb350a49076dca9695822d14108c0ec31dad8f9f))
* **app:** add Managed/External Git domain, delete, and Legacy migration parity to AppDetailPage and CLI ([24eb33b](https://github.com/nolotus/bun-nolo/commit/24eb33b86fe2aab0b56f2977a2a1df48230b6039))
* **memory:** migrate anonymous local vNext explicit memories on CLI login ([75c6993](https://github.com/nolotus/bun-nolo/commit/75c6993899f1e417c3b1e766c5fead57d9912ab1))
* **web:** phase 1 website optimization, auth OAuth parity, unified typography & SEO ([4320512](https://github.com/nolotus/bun-nolo/commit/43205126ff7f000c9ffad0c3a1ac9e24ad9e2f35))
* **web:** phase 2 homepage subtraction, single App+Agent stage & serif font removal ([764ffbe](https://github.com/nolotus/bun-nolo/commit/764ffbe73808f8e60e7bf47dff47d8ed34e579cf))
* post-convergence P0 verification, KV-native subtraction, and header/footer polish ([02705eb](https://github.com/nolotus/bun-nolo/commit/02705ebc7a2a2635017ee58f92d563d1f79ed29c))
* **app:** integrate #307-#310, complete Managed Git Remote sync, harden Space CAS, and remove deprecated scan prefixes ([c04e690](https://github.com/nolotus/bun-nolo/commit/c04e690e2ae4713dd7b5a450b5ad2981a4363e56))
* **app:** closeout Managed Git single-track, retire External Git creation, add minimal Git Remote UI and New Space backfill ([4ae7a4d](https://github.com/nolotus/bun-nolo/commit/4ae7a4de748906fc3ce23d40c8275eda246b898f))
* **memory-mcp:** M01-M04 scoped Memory MCP (list/query/export/import) and Portable Exchange v1 ([80239f1](https://github.com/nolotus/bun-nolo/commit/80239f1a79e51394648de116eb95cfd54d7d5e39))
* **app-builder:** unify 11-principle App UI/design spec across skills, MCP resource, edit guard and starter template ([b1c6a13](https://github.com/nolotus/bun-nolo/commit/b1c6a135083f5da62bbb48cf5f607f10e6ea5ecc))
* **nolo-react:** converge SSR/SSG and SPA Navigation with shared nolo/router ([3aac62c](https://github.com/nolotus/bun-nolo/commit/3aac62c243e65994149c0db6459cda396a0c73d6))
* **automation:** default Nolo executor, agent decoupling, and safe fallback (P0-A~P0-J) ([fed9845](https://github.com/nolotus/bun-nolo/commit/fed98458f7f064627a22cbd8bb160010667959b7))
* **memory:** complete M04b exchange fidelity, M05 conflict classification, and M06 recall metrics ([21aaaca](https://github.com/nolotus/bun-nolo/commit/21aaaca839b9978aeaf835776667d5196aaf1afe))
* **auth:** change reengagement email cadence to 1m, 3m, and 6m stages ([d976c64](https://github.com/nolotus/bun-nolo/commit/d976c64cf77f10c02495b04f4cdb095bacc141c5))
* **routing:** unify and decouple standalone Nolo Router Core, React Adapter, and Platform Adapters ([025b020](https://github.com/nolotus/bun-nolo/commit/025b020ce270dc1d3e8baae4b6d7133d31c9ce35))
* **i18n:** extract @nolo/i18n workspace package with t.rich, Intl.PluralRules, and TS7 types ([7f00415](https://github.com/nolotus/bun-nolo/commit/7f004153f752cb2f0c71b33bee0a15c5e85958fd))
* **theme:** extract @nolo/theme workspace package for web, SSR, Electrobun, and RN ([a4fe327](https://github.com/nolotus/bun-nolo/commit/a4fe3271a9ed3c37d5babdd3628b2b2bd943a012))
* **analytics:** add unified Nolo analytics core, /_nolo/e custom-domain beacon, and cross-subdomain attribution ([7535919](https://github.com/nolotus/bun-nolo/commit/7535919723712cc3b063299653248e506b885535))
* **server:** add GET /api/v1/public/models contract and NOLO_SITE_APP_ID first-party site mount ([93fa415](https://github.com/nolotus/bun-nolo/commit/93fa41515a6d79edd7afbf3384b712363fe71ab4))
* **email:** add EMAIL_DELIVERY_PAUSED_TAGS pause guard with fail-closed defaults ([be0e84f](https://github.com/nolotus/bun-nolo/commit/be0e84f48d9879e2f58cd0cc0451b7f4bb1604fd))
* **email:** enforce low-balance episode state machine with resumable ledger checks ([dd21cd6](https://github.com/nolotus/bun-nolo/commit/dd21cd6b7259e8cc4d1abd67fbc54b233301a030))
* **analytics:** track pricing_view, server-side first_recharge_success, and 7d agent/app core activation ([5de3241](https://github.com/nolotus/bun-nolo/commit/5de3241b065d66d689d9959f49fb6c0481a921f5))
* **ai:** agy ACP 主 Agent 常驻会话接入，`agy --print` 保留给 subagent ([e59b10f](https://github.com/nolotus/bun-nolo/commit/e59b10f9694b4e3269c0f4230110b20a10c5c1b6))
* **server:** add public downloads API and expand first-party site routes with 404 fallback (#359) ([16b52c8](https://github.com/nolotus/bun-nolo/commit/16b52c8e7b8279454ff2d96247b1d3e5dec29bd4))
* **parity:** align MCP, CLI, and Web skills with Valibot SSOT & nolo-app (#363) ([564152a](https://github.com/nolotus/bun-nolo/commit/564152a43cb45ebaf12058d5487594c095b801a9))
* **managed-apps:** preview/0ms promote, same-domain preview, unified inspector & three-surface parity (#364) ([c7f98c9](https://github.com/nolotus/bun-nolo/commit/c7f98c9b3a9b00246bb97419499f617d1f9d7dd5))
* **server:** add optional preact-compat UI runtime for nolo-react SSR apps ([edf111a](https://github.com/nolotus/bun-nolo/commit/edf111a9858c7e70a90cf7f15114d9a7bde9926e))
* **space:** add dangling ref inspection and safe prune across shared model, CLI, and server tool (#412) ([e1444af](https://github.com/nolotus/bun-nolo/commit/e1444af24b79885cedc224b774cee20761785a77))
* **desktop:** native notifications and Dock badge for the desktop shell ([c741080](https://github.com/nolotus/bun-nolo/commit/c741080588aff6abe4fa4999914beb8067704a6f))
* **table:** streamline toolbar views, overhaul Kanban UX, and trim dead code/hot-path work (#423) ([1b6d937](https://github.com/nolotus/bun-nolo/commit/1b6d9373c997ab9016ef7f1ec0409964ddf39ba5))
* **mcp-outbound:** wire multi-cloud runtimeKey dispatch and owned update_agent ([12f2c85](https://github.com/nolotus/bun-nolo/commit/12f2c8599247e17db5e28903a6f15201e49f5825))
* **space:** unify atomic Space and Item CRUD across server, MCP, and CLI ([76db223](https://github.com/nolotus/bun-nolo/commit/76db2237b05b64d315159fd3a7ed1182a9768493))
* **auth:** add ML-DSA PQC authToken v2 and password reset key rotation (#457) ([1b973e8](https://github.com/nolotus/bun-nolo/commit/1b973e828a475d43d0dbe7c6952d94a7cb5c92b7))
* **server:** add read-only POST /api/zoho-mail/search endpoint ([2ada518](https://github.com/nolotus/bun-nolo/commit/2ada5188616b2b18c0ca7711de1b4f8d5842c0b8))
* **migrations:** add sys:migration ledger and space cybot/null cleanup with backfill ([fcdca7b](https://github.com/nolotus/bun-nolo/commit/fcdca7b88563a91772f2221eae4c9f53ca0f668a))
* **connector,mcp:** expose machine resource telemetry and live run progress (#491) ([554c2c6](https://github.com/nolotus/bun-nolo/commit/554c2c6056c09b59bbdca0ef7dc76e9f49224bf4))
* **space:** Wave 1B unified spaceApiClient and atomic remote removeMemberAction ([891c479](https://github.com/nolotus/bun-nolo/commit/891c47995ff224eeb6e9f894081bde8972c11d2f))
* **space:** Wave 1C migrate categoryActions to /api/v1/spaces/* and decouple spaceApiClient ([bc45e38](https://github.com/nolotus/bun-nolo/commit/bc45e3842baac8f8d238f6e79253e26fa581d415))
* **space:** Wave 1D migrate updateSpace, pinned, and category item actions to /api/v1/spaces/* ([09d5373](https://github.com/nolotus/bun-nolo/commit/09d5373463dca5ab80f866a97a80f334ea85e9c3))
* **space:** Wave 1E deduplicate categoryActions and migrate title/unlink actions to /api/v1/spaces/* ([8422d17](https://github.com/nolotus/bun-nolo/commit/8422d179880e4c761edc5ab54ad2a38f272b72c8))
* **space:** route remote Space mutations through unified C1+ /api/v1/db/mutate (#500) ([db74e71](https://github.com/nolotus/bun-nolo/commit/db74e7174764c6d6c5ef42e92e3e0ae96250e02a))
* **space:** Wave 2A incremental GET /api/v1/db/scan read layer with sp:*:mem:* & usr:*:sp: (#505) ([afa4be3](https://github.com/nolotus/bun-nolo/commit/afa4be344e110123aac9ff6028b2a5e826259508))
* **space:** Wave 2B switch user Space memberships fetch to incremental db/scan (#506) ([ea3cfc4](https://github.com/nolotus/bun-nolo/commit/ea3cfc4328e8f82e0f05dccf2b25fbe0b994c7a5))
* **browser-connector:** 新增只读的 select 选项列举通道 ([aad2cbe](https://github.com/nolotus/bun-nolo/commit/aad2cbe6b3bf879c3624505b1bffcdd0361a17c3))
* **app-spec:** add non-intrusive motion engineering baseline and opt-in motion-polish skill ([8fa2230](https://github.com/nolotus/bun-nolo/commit/8fa22301403775e6dc557085b85b4fd6f7cdcbcb))
* **dispatch:** agy 推理档联动 + startAgentRun 显式 reasoningEffort ([968774c](https://github.com/nolotus/bun-nolo/commit/968774c9d9fd00b991404c869547ea5b1411f261))
* **agy:** ACP 路径接入 thought_level 推理档 ([f9b4e82](https://github.com/nolotus/bun-nolo/commit/f9b4e8253dbc51ed66f6e5bcc9f1208d4e774db7))
* **cli-tui:** polish markdown tables, heading hierarchy, and code highlighting (#520) ([132f22a](https://github.com/nolotus/bun-nolo/commit/132f22a5f09d4bd3d38fe4bc66c5cbdb6d412818))
* **sync:** A2-Thin Phase 1A dual-stream change-log index and GET /api/v1/sync/changes (#525) ([328b248](https://github.com/nolotus/bun-nolo/commit/328b2483dccae74c2117b0217c97dd35f7ef008a))
* **sync:** A2-Thin Phase 1B cross-platform cursor client & useUserData O(delta) sync (#527) ([8a8455b](https://github.com/nolotus/bun-nolo/commit/8a8455bda262c87f2015b9654d09049adfb46c88))
* **sync:** A2-Thin Phase 2 homeAuthorityGuard (409 HOME_MOVED) & standby failover client (#530) ([160ca69](https://github.com/nolotus/bun-nolo/commit/160ca692051aa07b3bb72fa4f52d90b4efb82b83))
* **sync:** A2-Thin Phase 3B verified blob import API & cross-node migration client (#534) ([634ef01](https://github.com/nolotus/bun-nolo/commit/634ef01998516f0c773a3577d6af05627a07b3cb))
* **devices:** add RN QR quick-connect and redesign Devices & Compute settings (#533) ([fb050fd](https://github.com/nolotus/bun-nolo/commit/fb050fd88da2f8da458ef8c500594c67486ff0c0))
* **web:** add global automations view in navigation rail (#535) ([9e6b52d](https://github.com/nolotus/bun-nolo/commit/9e6b52de6b46e170598ca335645fa94acb1a0fbe))
* **rn:** add dual STT and Live Voice buttons to RN chat composer (#536) ([37065d8](https://github.com/nolotus/bun-nolo/commit/37065d85ef8cd0844dd6ed8af8aa3058d8945446))
* **sync:** A2-Thin Phase 4A async R2/S3 Fat WAL shipper, standby replay & home promotion (#539) ([12bafb4](https://github.com/nolotus/bun-nolo/commit/12bafb4d6e83c6be65f9944d6a9c8ef3f10e14b9))
* **sync:** A2-Thin Phase 4B 50-byte sync_hint wake bridge & per-device revocation (#541) ([fd1e0c6](https://github.com/nolotus/bun-nolo/commit/fd1e0c630fae597feef4b1e451d561eeb226ec15))
* **auth:** A2-Thin Phase 5A cryptographic JWT deviceId binding & global revocation (#542) ([ab82a21](https://github.com/nolotus/bun-nolo/commit/ab82a218e2a2f9d01490aa35bffcb87d07b12b87))
* **browser:** add read-page --filter and fix 删除线/已发送 sensitive false positives (#544) ([47bfd95](https://github.com/nolotus/bun-nolo/commit/47bfd953f227d9def0deaf3f62758d773538c9ba))
* **agent-runtime:** turn meter, host-capped execShell timeout_s, and capability-gated static prompt layers (#540) ([155d43c](https://github.com/nolotus/bun-nolo/commit/155d43c87d2d1f0bc4ee377bf0bc9713fc3abe1c))
* **browser:** raise candidate cap, skip structural wrappers, and expose read-page --region (#545) ([e4034f4](https://github.com/nolotus/bun-nolo/commit/e4034f43cd744cd732d4957f395f3c7d7888ae6e))
* **sync:** consolidate sync/device APIs to 5 RESTful paths & add dialog-msg portability (A2-Thin Phase 5B) (#546) ([e0ca1f8](https://github.com/nolotus/bun-nolo/commit/e0ca1f81eca071bb1f8a895eda7fca3796357e69))
* **sync:** add 3-tier content-addressed client blob cache (A2-Thin Phase 5D) (#548) ([c831a08](https://github.com/nolotus/bun-nolo/commit/c831a08c451870f462be234049c6520c5dff6c15))
* **wal:** add R2 WAL base snapshot checkpointing & manifest concurrency fencing (A2-Thin Phase 5E) (#549) ([1e5636d](https://github.com/nolotus/bun-nolo/commit/1e5636d87e37d30db51ab16eeb1b9db12643c4ce))
* **sync:** add client outbox, SSE sync_hint/device_revoked bridge & Settings UI (A2-Thin Phase 5C) (#550) ([177dc0b](https://github.com/nolotus/bun-nolo/commit/177dc0b6f3a1a1a0b1eb86174ddc170e2ca5c511))
* **sync:** wire live S3/R2 ETag fencing, useUserData sync_hint wake & outbox sign-out reset (A2-Thin Phase 5F) (#551) ([8c2d5e1](https://github.com/nolotus/bun-nolo/commit/8c2d5e11c4717acc348e854906054c6488ad5ca4))
* **agent-runtime:** tier-aware dual-track harness profile (standard vs frontier) (#547) ([63c63a2](https://github.com/nolotus/bun-nolo/commit/63c63a224e4fc3bd9372760fd2d7bcbd844e4f81))
* **auth:** add stable client deviceId registration & live device_revoked sign-out (A2-Thin Phase 6A) (#552) ([078f16a](https://github.com/nolotus/bun-nolo/commit/078f16a3d4b63c33d85fbbc1a30358421792076d))
* **cli:** add nolo sync command family for devices, WAL DR & node migration (A2-Thin Phase 6B) (#553) ([557ce6a](https://github.com/nolotus/bun-nolo/commit/557ce6ac59f87eecc6aea3a347ae14bb40dcee50))
* **agent-runtime:** compacted history recall archive (3A), 65% soft watermark (3B), and unified hot/cold tool discovery (2A) (#554) ([a64586d](https://github.com/nolotus/bun-nolo/commit/a64586d22621346e79021d0bf03e817dff00fe43))
* **browser:** add open-tab --wait / waitForLoad with bounded native-host timeout (#560) ([3d24d5c](https://github.com/nolotus/bun-nolo/commit/3d24d5c082a5881ae5475261e14b50a838acd097))
* **ai:** diagnostic-aware middle clipping for shell tool outputs (#561) ([231fb86](https://github.com/nolotus/bun-nolo/commit/231fb86557aa1ccf851a0cc89e890da46feab186))
* **eval:** add reproducible standard vs frontier harness A/B eval script (#563) ([bbe92f4](https://github.com/nolotus/bun-nolo/commit/bbe92f42a3893023839f2e7922b05cb12680182b))
* **desktop:** add built-in browser RPC bridge and default desktop target (#564) ([82c989c](https://github.com/nolotus/bun-nolo/commit/82c989c2fd3d691887326fe9cf7eb146119ccc45))
* **cli:** emit llm-end and compaction events in --events jsonl mode (#568) ([ca0edff](https://github.com/nolotus/bun-nolo/commit/ca0edff67a5a87a7b6e0f2fd85c5268143203f62))
* **desktop:** add upload/select-options tools, --browser desktop CLI, and browser UX polish (#567) ([4dd4ed5](https://github.com/nolotus/bun-nolo/commit/4dd4ed5144bcfe3b9978554dcdf1f26c4775a9c8))
* **agent-runtime:** unify lean frontier harness default and repair hollow tool-intent narration (#571) ([0e3436d](https://github.com/nolotus/bun-nolo/commit/0e3436d0578d71e26e6e8e0b2e22561548dadbeb))
* **agent-runtime:** tighten menuUsage, share hollow repair with server runAgentLoop, add Wave B/C E2E test (#580) ([b06a0f4](https://github.com/nolotus/bun-nolo/commit/b06a0f4e49e109a134bd02b8c39cae70203515a7))
* **nolo-react:** SSR prefetch public read-only resources into initialData (#578) ([a8971b9](https://github.com/nolotus/bun-nolo/commit/a8971b9fdaeec5a436588acb8e73fd2fb0a269ca))
* **apps:** read-only Space document collection binding (PR5 #5B) (#579) ([2b562e7](https://github.com/nolotus/bun-nolo/commit/2b562e74a0ebca1c20d32e02284149741f7d1bc3))
* **agent-runtime,server:** compress fattest tool schemas and add 160-char buffered SSE hollow repair (#582) ([7715ae5](https://github.com/nolotus/bun-nolo/commit/7715ae59c779a152abc9511f7dc5220d5fbfaeff))
* **agent-runtime,cli:** tighten credentialHygiene, compact offload nudge, add CI context budget guard (#584) ([5ae12ca](https://github.com/nolotus/bun-nolo/commit/5ae12ca67e504c8638013fd6a99462f3f4105f64))
* **ai:** unify agy ACP persistent sessions, prewarm, MCP injection, and streaming across TUI/Web/Desktop/RN ([3746f09](https://github.com/nolotus/bun-nolo/commit/3746f09096d8c768131b114009d37a7f064257ea))
* **ai:** add 4-surface nolo-platform-ops builtin skill for Shell-First & deferred platform ops (#587) ([1d630ba](https://github.com/nolotus/bun-nolo/commit/1d630ba3107c31876d8956a9b6f6ccaaf15de1f8))
* **sync:** wire IndexedDB ClientBlobCache adapter and scrub local file cache on sign-out (#590) ([1965a33](https://github.com/nolotus/bun-nolo/commit/1965a3343d0cec8d1f351ad68a7e4e18e32739eb))
* **agent-runtime,cli:** consolidate process tools into static manageProcess (Wave G) (#591) ([9b06c2e](https://github.com/nolotus/bun-nolo/commit/9b06c2e1781b911ca373b4263ac46990a60711f8))
* **ai,agent-runtime,server:** unify Skill Bundle assetPath/attachments in loadSkill and retire readSkillDoc from default surfaces (Wave H) (#592) ([b12463b](https://github.com/nolotus/bun-nolo/commit/b12463b01c725ce647069718b0e6f1734902038c))
* **harness:** Wave J unified manageMemory + CLI schema pruning (-1,054 tok) (#602) ([0a79329](https://github.com/nolotus/bun-nolo/commit/0a7932934df5ea5567c56932a9f482a80fc9221b))
* **harness:** Wave K compact manageMemory output, slim Web loadSkill, AGENTS.md & orchestration schemas (#605) ([9910c03](https://github.com/nolotus/bun-nolo/commit/9910c03bb88b9ae183fd55a68682f485b699e882))
* **harness:** Wave L compact listAgents & server queryMemory payloads + Web/Server schema slim (#609) ([5566189](https://github.com/nolotus/bun-nolo/commit/5566189884e1c86dae18dbdac1fd763e2a85b702))
* **tools:** unify Web/Server memory tools into manageMemory with fail-closed action gating (Wave P) (#617) ([91ca4c9](https://github.com/nolotus/bun-nolo/commit/91ca4c91b3ecf69cd59dbea2eebf1fa83b38e4ed))
* **storage:** add Type 3 CAS blob store and offload htmlArtifact payloads from LevelDB (#618) ([4d9687f](https://github.com/nolotus/bun-nolo/commit/4d9687f057544035adb4687e9feaf6bce7067c9f))
* **server:** move app deploy jobs to bounded ephemeral store and eliminate full-DB scan (Wave 1B-2) (#619) ([4b56a18](https://github.com/nolotus/bun-nolo/commit/4b56a182d66e513b54cd05dda45f5626bdaa67b8))

### Bug Fixes

* **mcp:** prefer same-origin web baseUrl and inject active MCP tools on built-in auto turns ([e8973e3](https://github.com/nolotus/bun-nolo/commit/e8973e3a989b2365befca1aa5ff7ced94ce946ff))
* **agent-runtime:** avoid /dev/tty password prompt hang in macOS Keychain broker ([d085c98](https://github.com/nolotus/bun-nolo/commit/d085c982a93de108a4ec226c489ee55ad61f3442))
* **agent-runtime:** merge macOS Keychain /dev/tty hang fix and incident report into alpha ([cb4eb6a](https://github.com/nolotus/bun-nolo/commit/cb4eb6a83af92639e1e40051daabe4ba084f6ad2))
* **agent-runtime:** capture Win32 LastError inside C# wrapper and force UTF-8 in Windows CredMan ([10a54df](https://github.com/nolotus/bun-nolo/commit/10a54df056fb096c78d27a2dfcadb35723457605))
* **agent-runtime:** merge Windows CredMan LastError and UTF-8 fix into alpha ([bad9c1d](https://github.com/nolotus/bun-nolo/commit/bad9c1d4a3252b01b0dd6d71f3360d6a0bb66615))
* **agent-runtime:** use redirected standard streams for UTF-8 I/O in Windows CredMan ([306d5a9](https://github.com/nolotus/bun-nolo/commit/306d5a98fa41914acda18a1cafe9d571606914f5))
* **agent-runtime:** merge Windows CredMan standard-stream UTF-8 fix into alpha ([f4f4059](https://github.com/nolotus/bun-nolo/commit/f4f405948eeedbf13c222c5218492349cbc9699b))
* **agent-runtime:** normalize Windows CredMan Win32 errors to 8-bit exit codes ([69c361e](https://github.com/nolotus/bun-nolo/commit/69c361ee5228c74f480efa65b1b6febf1fb302e5))
* **agent-runtime:** merge Windows CredMan 8-bit exit code fix into alpha ([d8c30bf](https://github.com/nolotus/bun-nolo/commit/d8c30bf3f3ab64416645920870508ae5a85cb7df))
* **cli:** fall back to remote HTTP when local dialog record is a meta-only stub ([e56bf0f](https://github.com/nolotus/bun-nolo/commit/e56bf0f5e58982685669a71bb515d58225b075ea))
* **ci:** declare stdout/stderr on DialogPortabilityCommandDeps and import bun:test in 4 tests ([1b8ec5d](https://github.com/nolotus/bun-nolo/commit/1b8ec5df0a8d1778b1fa4f15b47593b176b04955))
* **chat:** return authoritative history read status and prevent false pagination end ([cc0fa36](https://github.com/nolotus/bun-nolo/commit/cc0fa36b8b8500fcc283d371e8349b234c7a6fcd))
* **sync:** harden dialog read errors, parallelize history probe and bound sync timeouts ([82348b1](https://github.com/nolotus/bun-nolo/commit/82348b1c7066678bafc5d05cee7edb4a24a512c7))
* **rn:** fix Hermes send and title crashes and show runtime target picker without cached agent entity ([46df6e7](https://github.com/nolotus/bun-nolo/commit/46df6e791bb3e4fa2bf9ad0210af54d388e55230))
* **email-admin:** 先展示发送概览并分离排查与群发 ([55334ef](https://github.com/nolotus/bun-nolo/commit/55334efc917efc8bbdd7c083ac766c29f01869c2))
* **rn:** hydrate full dialog continuity metadata via DbEntityStore and useDbEntity ([b969f19](https://github.com/nolotus/bun-nolo/commit/b969f197493f6c6212f5dba98d4044e66073558c))
* **cli:** hydrate leased connector dialog header after lock and guard Hermes structuredClone ([04b0d82](https://github.com/nolotus/bun-nolo/commit/04b0d82bda1072aaf30f3005dde8d6fac9c63398))
* **sync:** serialize detail cache writes, suppress peer-satisfied cluster 404 banner, and add doctor workdir check ([0cf316f](https://github.com/nolotus/bun-nolo/commit/0cf316f4e985646ad9f440f089a5ddccfdab6a23))
* **ai:** cast setInterval timer handle before optional unref for web typecheck ([33ce3e6](https://github.com/nolotus/bun-nolo/commit/33ce3e6ae62003e56bc43b6289ab3e31be0d30b4))
* **chat:** suppress QuickChat initial-create 404 race banner and clear stale recoverable 404 on turn progress ([c6af555](https://github.com/nolotus/bun-nolo/commit/c6af5557abb5121a0ffd759eea708797b015c6bc))
* **agent-run:** share empty listAgents fragment guard and project turn-verified stopReason/summary on MCP get_agent_run ([63d64b9](https://github.com/nolotus/bun-nolo/commit/63d64b964d22f17fa76b6b13d804169d8a3a7cf3))
* **cli:** emit concise scoped diagnostics with exit code 1 on unknown subcommands and options ([70f4306](https://github.com/nolotus/bun-nolo/commit/70f4306216b54959fa63f4f2166e4960969eaaeb))
* **security:** enforce app browser sandbox isolation and table cursor row identity bounds ([699da60](https://github.com/nolotus/bun-nolo/commit/699da60eae3433312ba6bd1185435083e469da26))
* **agent-runtime:** preserve deferred discovery termination on alpha ([7b4e68c](https://github.com/nolotus/bun-nolo/commit/7b4e68c32927d80a5699504516a45a5e8a686ac8))
* **agent-runtime:** merge deferred discovery fixes into alpha ([c1e9e41](https://github.com/nolotus/bun-nolo/commit/c1e9e41442cf593392b63f94e9965952cd89bce4))
* **chat:** narrow i18n translator result to string in Web ToolMessageItem ([d9ed3c7](https://github.com/nolotus/bun-nolo/commit/d9ed3c79a53b8b2ccdade5d5d4eb0d17de382d3c))
* **agent-runtime:** prioritize persisted platform/nolo source over stale customProviderUrl, harden chatCallPlan lookup identity, and refine 404 classification ([e5a9f41](https://github.com/nolotus/bun-nolo/commit/e5a9f411fdcd3fb1542f0d20fa5e5f19b5743c70))
* **cli:** fail closed on unconfirmed exit sync including kept subjectRef leases and align authority test fixtures ([720a8bc](https://github.com/nolotus/bun-nolo/commit/720a8bcd2afee0c524af73b48024714d2a5eafff))
* **cli:** validate runId when reading local run records ([e6b908c](https://github.com/nolotus/bun-nolo/commit/e6b908c5504ebdf2b5edf47ba1eb5029a54303aa))
* **agent-runtime:** preserve useServerProxy on platform routes, fix negative scroll delta, and align CLI/AI tests ([7c447ea](https://github.com/nolotus/bun-nolo/commit/7c447eac85074987be4fd43562b584dc6ae3f944))
* **memory:** carry explicit lasting response preferences across topics ([df60df5](https://github.com/nolotus/bun-nolo/commit/df60df577e179f1fbee6242d025943082cd0bd8c))
* **agent-runtime:** continue independent authorized work before closing a turn ([cad73e9](https://github.com/nolotus/bun-nolo/commit/cad73e999c415b17066fcc01967aa7142f0a5d9f))
* **memory:** restore scoped work context on first CLI turn and distinguish closed steps ([6667ed0](https://github.com/nolotus/bun-nolo/commit/6667ed03c9be495ec01e945eddbef95afbe26eb5))
* **memory:** project rekeyed legacy login memories into vNext recall while preserving archive ([295165c](https://github.com/nolotus/bun-nolo/commit/295165c0c0698a32ca6b736b8cf2c34c26835eea))
* **memory:** set rememberMemory strict:false, bound repeated invalid-goal stalls, and dedup CLI output ([30e2fef](https://github.com/nolotus/bun-nolo/commit/30e2fef0adc1880971bef49678684bca468e5052))
* **cli:** use keyless platform route for dialog compaction summaries and surface prior failure during retry-backoff ([73bdf7a](https://github.com/nolotus/bun-nolo/commit/73bdf7ae1d2379f9f360ed851eca5a0e7e1bf945))
* **mcp:** require explicit consent for high-risk app permissions ([4a0b52c](https://github.com/nolotus/bun-nolo/commit/4a0b52c3fcbe15aa49ed4a6672925ec8476fc4c4))
* **images:** pass uploaded references to web image generation ([6285c38](https://github.com/nolotus/bun-nolo/commit/6285c3844f377b630508f0efbce51724b4a6c924))
* **auth:** align browser provider availability with local OAuth routing ([f71a09a](https://github.com/nolotus/bun-nolo/commit/f71a09acbd718ab414029d2324de17bb6f9636cc))
* **mcp:** preserve browser OAuth redirects through client relays ([d2042ed](https://github.com/nolotus/bun-nolo/commit/d2042ede19520986d4b122bfdffdb2a5bf882092))
* **ssr:** serve opt-in route bodies before hydration ([c8e75ae](https://github.com/nolotus/bun-nolo/commit/c8e75ae50f96db91aabf98c2141c6b34c6e54c03))
* **agent:** verify objective UI fixes without redundant approval ([312f51e](https://github.com/nolotus/bun-nolo/commit/312f51eded68b0659f3229eabdaafedd2c795a8c))
* **runtime:** close verified temporary previews safely ([1393350](https://github.com/nolotus/bun-nolo/commit/139335052c4bbd154246be3b6be5e934b07f4510))
* **codex:** preserve unpaired tool results as replay text ([7544e59](https://github.com/nolotus/bun-nolo/commit/7544e598855e6109be485b52a5ed2955fd63173e))
* **app:** unify Managed App discovery, metadata lifecycle, and sync tombstones ([7c2bd84](https://github.com/nolotus/bun-nolo/commit/7c2bd84cf1e99e3724fe425bdedde5ee9b1d14b4))
* **app:** harden fail-closed Space auth, incremental sync cursor, and collision safety ([47f9da5](https://github.com/nolotus/bun-nolo/commit/47f9da50d9ae35f086579a1405b1cd8fd25b7ada))
* **app:** close release-gate P0/P1 edge cases in Space filtering, collision, and sync ([caaece2](https://github.com/nolotus/bun-nolo/commit/caaece25e7b74e53450be0919b69c62a23a1d50b))
* **app:** converge App Space refs onto atomic sp:item and close db/scan gap ([4e7de05](https://github.com/nolotus/bun-nolo/commit/4e7de058fad8b0d402d083ffc467d445d7075a10))
* **runtime:** answer users before reporting internal work ([49f7ffb](https://github.com/nolotus/bun-nolo/commit/49f7ffb9b0ce5de504a73bb048d3e4107d0eb754))
* **runtime:** continue authorized work on background completion ([0680fb1](https://github.com/nolotus/bun-nolo/commit/0680fb13f47cd9e5ae04097953422ad4947298de))
* **space:** make legacy Space backfill CAS-safe and report-only for membership ([221fb28](https://github.com/nolotus/bun-nolo/commit/221fb288e1b5fd81badb56eeee5cd46c864d668b))
* **automation:** converge Server Automation tool assembly, preflight alignment, and unattended Zoho read grant ([2af7381](https://github.com/nolotus/bun-nolo/commit/2af738168ba1c23bb7cece95ef9f67233ddd0356))
* **ci:** repair CLI release gate regressions, keep visualRenderer security tests gated in deploy workflows, and raise affected-tests daily budget ([a5f2962](https://github.com/nolotus/bun-nolo/commit/a5f2962f324e308c3a48216206ed04f121ece477))
* **automation:** declare the Zoho grant route contract ([636326e](https://github.com/nolotus/bun-nolo/commit/636326e683d9a544ace97731d6a904d37401e870))
* **authority:** safely initialize and upgrade trusted authority_home for protected writes ([b8b55d2](https://github.com/nolotus/bun-nolo/commit/b8b55d20e9b47d09041654fe1d6a4e435c94f1d1))
* **i18n,server:** resolve TS7 type errors, wire @nolo/i18n into SSR app builder, and update MCP tool count ([d1a1f01](https://github.com/nolotus/bun-nolo/commit/d1a1f011ee1559b22e8782988faf5307151de9df))
* **tui:** keep ANSI edit-diff colors intact before Markdown links ([65c0980](https://github.com/nolotus/bun-nolo/commit/65c098036f2456bb5b8f54595375ff8bd825d880))
* **memory:** harden memoryExchange bounds, NUL/blank/prototype checks and compact fallback ([85af219](https://github.com/nolotus/bun-nolo/commit/85af219d8f11422b3509e388ea6eacf57c6a157b))
* **tui:** remove thinking label and lower title spinner frames ([f035940](https://github.com/nolotus/bun-nolo/commit/f03594070f6ac30262cf34eb2a4c133eb482c4c2))
* **tui:** remove thinking label and lower title spinner frames ([6e260be](https://github.com/nolotus/bun-nolo/commit/6e260be04313161bdd56bf1f8a06210ef3f225d4))
* **email:** tighten paused-tag fail-closed fallback, sweep queued accounting, and retry threshold range retention (#360) ([35ae62c](https://github.com/nolotus/bun-nolo/commit/35ae62c0866e223255f1aec773e769fe252402b6))
* **deps:** bump root bun.lock cross-spawn to 7.1.2 ([397273a](https://github.com/nolotus/bun-nolo/commit/397273aceb36dd149c774cba47086d77e9e2244c))
* **tui:** fix markdown table wrapping, inline code protection, nested styles & CommonMark fences (#358) ([f79c348](https://github.com/nolotus/bun-nolo/commit/f79c3488152b854a06ec4c9962a000bdc3121630))
* **pricing:** retire Gemini 4 Argon and GPT-6.1 Sol, raise Carbon to official price ([9da143a](https://github.com/nolotus/bun-nolo/commit/9da143aa207e4dd9ec7e016efc4c5d70eca77ca2))
* **cli:** sync COMMAND_DESCRIPTIONS with live COMMANDS registry (#369) ([57c452e](https://github.com/nolotus/bun-nolo/commit/57c452e110953b3d0fa9c17aa716abc665c0bd6d))
* **desktop:** harden local desktop API trust boundary and rotate desktop.log (#399) ([0bf0ba6](https://github.com/nolotus/bun-nolo/commit/0bf0ba6403b50155d6a3512dfefe56b1dc127d30))
* **table,mcp:** prevent TableMeta summary downgrade, unify TableRepository, add MCP delete/schema tools, and unlock degraded UI (#409) ([d08d66a](https://github.com/nolotus/bun-nolo/commit/d08d66a0e09200a5cd5c92f2408fd0bcd6b04d26))
* **favorites:** restore retired favoriteStore exports that break the alpha build ([e81a652](https://github.com/nolotus/bun-nolo/commit/e81a65234695be9d85984f896f8037f18356c6ae))
* **cli:** query /rpc/getUserSpaceMemberships in nolo space list (#432) ([2279d9d](https://github.com/nolotus/bun-nolo/commit/2279d9d5630463bf6359858afe7cc2fd8ada09cf))
* **ci:** resolve cli-release-gate regressions blocking alpha version-bump ([ce58420](https://github.com/nolotus/bun-nolo/commit/ce584200473449676775f83b2817d2ee3c23ed4f))
* **cli:** cast mock fetch via unknown in spaceListCommand.test.ts (#434) ([12067ad](https://github.com/nolotus/bun-nolo/commit/12067addf02b68a84dc08ad5745889e9fc6cc55c))
* **cli:** filter host internal notices from dialog titles and optimize title pipeline ([c2d8230](https://github.com/nolotus/bun-nolo/commit/c2d8230ba2cb8e21bf50c2e3d1b3a11f9bf549cd))
* **database:** default to single-origin server and prevent CliAuthorize auth flash ([56c1530](https://github.com/nolotus/bun-nolo/commit/56c1530bcda46f4eab2000a1824cd9f6171b3f79))
* **deps:** declare lucide-react explicitly in root package.json (#451) ([e0b6797](https://github.com/nolotus/bun-nolo/commit/e0b679789583706ce42472c0a6e7b861936cd8dc))
* **icons:** migrate remaining multiline react-icons/lu import in FileDetailsPanel and widen MyContentSelectableCard.Icon (#452) ([0943a1e](https://github.com/nolotus/bun-nolo/commit/0943a1e22582f059c4941b116ef5f2b4958bc06f))
* **instabox:** 删机补 X-Confirm-Delete、readiness 走创建合同、模板解析收敛单点 ([08866ef](https://github.com/nolotus/bun-nolo/commit/08866ef84a728409c1672c070669cb7397297bb7))
* **redux:** align createPlainAsyncThunk with synchronous RTK action envelope semantics (#462) ([9a9cad1](https://github.com/nolotus/bun-nolo/commit/9a9cad1c157ee04bcd8695d608204162cd17409d))
* **types:** restore runAgentBackground action thunk contract and fix listusers User cast ([8d402f8](https://github.com/nolotus/bun-nolo/commit/8d402f8a10fc33d66706214d4cf2985087fa7af2))
* **ci:** align plainStore listener notifications, update web coverage RN exemptions, and drop 3 dead deps (#464) ([077be12](https://github.com/nolotus/bun-nolo/commit/077be12b71f000213ef6c43a827b30ee2c3bf626))
* **cli:** fail fast with config_unresolved on unknown agentKey and fix SkillExplore TS2322 ([16d3554](https://github.com/nolotus/bun-nolo/commit/16d35549e67465a031384580d5fafe4fb4fa2a24))
* **plugins:** replace undefined CSS theme tokens across MCP & plugin panels (#475) ([3deb45b](https://github.com/nolotus/bun-nolo/commit/3deb45b854f4a231f14ca5ad67a85003a53a66d1))
* **admin:** compact UsersPage table layout and viewport-anchored action menu (#476) ([9a76e5d](https://github.com/nolotus/bun-nolo/commit/9a76e5de0b918ff20d67a934afde6b4e6608a8c7))
* **core:** add RTK-compatible PlainMiddlewareTuple.prepend to plainStore ([24bf36f](https://github.com/nolotus/bun-nolo/commit/24bf36f1db1f85cd76bd638bc2ed22a1e9956f11))
* **space:** resolve 4 strict TS2322 errors blocking Alpha Deploy and RN type gate (#502) ([3fed758](https://github.com/nolotus/bun-nolo/commit/3fed758bd2401182060e807fcfb3505bdc19ec1b))
* **ai:** harden agy --print flag, per-turn yolo, and bidirectional ACP gate (#503) ([293140e](https://github.com/nolotus/bun-nolo/commit/293140ef080ccdc51eb3fc638ebf4f0a9068b894))
* **browser-connector:** 让 select 的选项在失败与读取结果里可见 ([a26e974](https://github.com/nolotus/bun-nolo/commit/a26e974f52f95e9070551d66b2c30ed4e01cabcc))
* **connector:** 非 macOS 也补齐用户级 CLI 目录，避免能力扫描漏报 ([908c022](https://github.com/nolotus/bun-nolo/commit/908c022669217859eb7c591bbf098cae101fb7ca))
* **cli:** 让 list-options 真正出现在 nolo browser 命令里 ([08afe30](https://github.com/nolotus/bun-nolo/commit/08afe3026f824ba06a29e7e4f13b317ecd8788fb))
* **hooks:** pre-merge 门只审本地新合入，并清掉「已退役的门会兜底」 ([7d1fc52](https://github.com/nolotus/bun-nolo/commit/7d1fc524e68d92a14c5be11c72a02f202bfcd096))
* **agy:** 无输出看门狗 + 超时回收进程 + 运行期配额上抛 ([ebd63e1](https://github.com/nolotus/bun-nolo/commit/ebd63e19c58099cc75592d5ca34e715895570126))
* **browser:** status/doctor 在 manifest 指向别处时给出两条路径 ([ee47165](https://github.com/nolotus/bun-nolo/commit/ee47165896fcf70d51108b63bd02525a29a91809))
* **browser:** 审批结束后按结局分开文案，并把「怎么办」补上 ([b10e2be](https://github.com/nolotus/bun-nolo/commit/b10e2be1e82010ee8e76e20fe13c53d4e10e5c64))
* **seo:** restore OG/Twitter cards, i18n SSR head, favicons, hreflang, and JSON-LD for nolo-react & firstPartySite (#526) ([54e4f6a](https://github.com/nolotus/bun-nolo/commit/54e4f6abde426adfb5407c212b65aa7e0ad9ed1d))
* **cors:** isolate X-Nolo-Authority-Epoch into dedicated CORS_HEADERS_SYNC_AUTH (#532) ([8f7cabc](https://github.com/nolotus/bun-nolo/commit/8f7cabc0134d86372f367f812c789ae9e998148d))
* **agent:** enforce apiSource and cliProvider consistency across create, compatibility, and endpoint resolution (#538) ([44f0423](https://github.com/nolotus/bun-nolo/commit/44f0423d4fe5785e73301eba846c462676047ca6))
* **cli:** dedupe space help entries, allow positional doc read, and polish browser filter (#558) ([afb14c5](https://github.com/nolotus/bun-nolo/commit/afb14c5ecb6d7e35c923e8ba799538c00e1e7b21))
* **sync:** resolve 4 live E2E bugs across WAL promoteHome, cutover, CLI & DEVICE_REVOKED (#562) ([9114922](https://github.com/nolotus/bun-nolo/commit/91149224a4efe7dd18f15abd7b16f443794bb2e2))
* **sync:** resolve 3 browser E2E privacy/revocation bugs & CLI typecheck gate (#565) ([07ef618](https://github.com/nolotus/bun-nolo/commit/07ef61846ffb6b0b8ec0ea1c50976f53e1a1d49b))
* **sync:** lazily initialize validated deviceId on first sync & rotate on sign-out (#569) ([eb41e30](https://github.com/nolotus/bun-nolo/commit/eb41e30338f3844e99b0b9f7cc7293c0b3eb27bd))
* **deps:** declare @modelcontextprotocol/sdk directly in root dependencies (#570) ([3337d88](https://github.com/nolotus/bun-nolo/commit/3337d885c7ec0675dbf23c17423e665576662702))
* **release:** unblock public projection gate and SSR render.css artifact ([e0545ca](https://github.com/nolotus/bun-nolo/commit/e0545ca425dd133b1d9388959d822fde48690d33))
* **ci:** resolve tool icon, browser open-tab copy, desktop tool list, and skill budget failures ([b96ec19](https://github.com/nolotus/bun-nolo/commit/b96ec19ad0d8598aad83a9e3356531ec9e09f48a))
* **ci:** preserve tool discovery JSON under turn meter and clear cli-release-gate failures ([e6cab4b](https://github.com/nolotus/bun-nolo/commit/e6cab4bf2d6f3e8f72092d3aac7150474e8df3d9))
* **ai:** split agy model effort suffixes for ACP configOptions, set auto mode in yolo, and share ACP daemon in /api/cli/chat ([38d15c8](https://github.com/nolotus/bun-nolo/commit/38d15c87db8d09850d8041cd369da13f708410e0))
* **cli:** resolve undefined agentConfig ReferenceError and AgyAcpConfigOption.name type error ([2e10e0a](https://github.com/nolotus/bun-nolo/commit/2e10e0a51b3f556a247895d551592ed9cd2928f8))
* **cli:** render agy ACP tool details and accurate tool families in TUI ([571c1ed](https://github.com/nolotus/bun-nolo/commit/571c1edc9c29cb74fe1169a756ce5cc3b758bfef))
* **ai:** recycle stalled shared agy ACP sessions and guard in-flight tool watchdogs ([5c2d22c](https://github.com/nolotus/bun-nolo/commit/5c2d22cab14d72fca8f4ca5256c6e097d43c9782))
* **agent-runtime,server:** fix WorkspaceFileArgs action typecheck and retired readSkillDoc test (#598) ([99bbfe3](https://github.com/nolotus/bun-nolo/commit/99bbfe3f3b817c7885844023406c9cd0fd3b5972))
* **agent-runtime:** add missing action property to WorkspaceFileArgs (#599) ([02780e2](https://github.com/nolotus/bun-nolo/commit/02780e2937f08a67e48d8ff621f2c133a8680bf7))
* **server,agent-runtime:** resolve remaining alpha server typecheck errors (#601) ([6bb0e61](https://github.com/nolotus/bun-nolo/commit/6bb0e61bbd440759b567ffe0c384c0e7734b978b))
* **ci:** resolve remaining whatwg-url fallback, dialogPicker host scan, and opencode abort rejection ([abba095](https://github.com/nolotus/bun-nolo/commit/abba095ebabd3e3d272efe0beb544da0bed94d5f))
* **cli:** narrow metadata.memoryAction access in manageMemory.test.ts (#611) ([421bcdc](https://github.com/nolotus/bun-nolo/commit/421bcdccb0bd58608c6a4aeb29d91d7b68dfe2b0))
* **ci:** use isRecord in noloWorkspaceTools and align single-home tests after PR 608 ([c69725a](https://github.com/nolotus/bun-nolo/commit/c69725adbfd73509bb74e39a2cc482b869b3ed1e))
* **agent:** unify CLI provider mode detection via resolveAgentProviderMode and align safeAgentSummary OAuth test ([a35f9dd](https://github.com/nolotus/bun-nolo/commit/a35f9dd5a9439a763bcc46e74fd5802ce920bad5))
* **cli:** remove default 10m agy ACP wall-clock kill and classify CLI timeout errors accurately ([d562e83](https://github.com/nolotus/bun-nolo/commit/d562e83c897f5cab712690bae7370c7928b692d3))
* **cli:** align connector CLI dispatch with server isCliAgentConfig for legacy agents missing apiSource (#622) ([4cacc0f](https://github.com/nolotus/bun-nolo/commit/4cacc0f1e294ab806baa6b6de499a41a3979943e))
* **ci:** clear main release-gate failures in automation CAS, zoho routes, boundary scan, and RN mocks ([b7f36ad](https://github.com/nolotus/bun-nolo/commit/b7f36ad813f5320833720ccc9a9a6330dbd91341))

### Performance Improvements

* **database-engine:** integrate #297 Phase 4P+ LevelDB optimizations with cross-tenant/broker/UTF-8 hardening ([df88396](https://github.com/nolotus/bun-nolo/commit/df8839624f9ab9ca77beca10eab604a6c2276129))
* **explore:** import grid components from their public subpath ([c1fa9cc](https://github.com/nolotus/bun-nolo/commit/c1fa9ccab703c2b6ff5961534b38493bdc6a23ae))
* **i18n:** replace i18next with zero-dep fast engine and SSR language pool ([3f250d0](https://github.com/nolotus/bun-nolo/commit/3f250d08506ae8c649b1c3346960f5a70a00f347))
* **web:** lazy-load non-default AgentExplore category views ([41c06bb](https://github.com/nolotus/bun-nolo/commit/41c06bba6a12aa8b0e1cbbb05a069769bb9bbe97))
* **web:** serve settings.css as route-style in bun cloud builds ([1679b6a](https://github.com/nolotus/bun-nolo/commit/1679b6adba1f0561aeb0644232023e83369fd0d8))
* **api:** harden contract validation, timeout classification, in-process dispatch, body limits, and SSE backoff (#402) ([de3c3b6](https://github.com/nolotus/bun-nolo/commit/de3c3b61f37176289253d1aa44edd8554e40df49))
* **sidebar,db:** remove dead DeleteContentButton/deleteFile, short-circuit showSpaceGroups, skip prod freezeRecord (#426) ([f79786c](https://github.com/nolotus/bun-nolo/commit/f79786c780285b54fd0dfc4c38101f6ab5a474d3))
* **deps:** replace @lobehub/icons with inline SVG brand icons (drops ~232 MB antd/@lobehub) (#445) ([0f1cf7c](https://github.com/nolotus/bun-nolo/commit/0f1cf7cc705f0655990fe902b6b03ea860190790))
* **deps:** replace @react-three/fiber and @react-three/drei with native three in GlbViewer (~120 MB removed) (#449) ([3a4dee3](https://github.com/nolotus/bun-nolo/commit/3a4dee3ee4acf69acc89f005cd3334e4c3c25fa7))
* **deps:** migrate all react-icons imports to lucide-react (removes ~85 MB react-icons) (#448) ([835be95](https://github.com/nolotus/bun-nolo/commit/835be95e908996a5ef9891f16c254f6496976ba8))
* **render:** replace echarts with @tanstack/charts@1.5.0 (#459) ([69dac9e](https://github.com/nolotus/bun-nolo/commit/69dac9ec7977b68811c6e1acbc96368a63c83106))
* **server:** add zero-dep BoundedLruMap & KeyedAsyncLock to bound server caches and lock pools (#467) ([a5faf0d](https://github.com/nolotus/bun-nolo/commit/a5faf0d032a4afc701f017d73015998268b19c26))
* **cli,agent-run:** lazy-load authority broker deps and unify external sandbox target checks ([6005b2c](https://github.com/nolotus/bun-nolo/commit/6005b2ce7838296ca8128871dfa889d6792aa98a))
* **agent-runtime:** support NOLO_SPILL_DIR tmpfs override and bounded retention env vars ([e5117db](https://github.com/nolotus/bun-nolo/commit/e5117db30112440459add553e7a5ddaec9ca7c07))
* **space:** Wave 2C optimize db/scan summary projection, client LRU & dedup, and post-mutate cache invalidation (#507) ([a013cf9](https://github.com/nolotus/bun-nolo/commit/a013cf98935b919e1ab000ff751ab7a1c6161ffb))
* **cli-tui:** add inlineMarkdown delimiter fast paths and CJK/mid-line wrap fast paths (#523) ([c236d95](https://github.com/nolotus/bun-nolo/commit/c236d95c5f669957538c85a974d4425a0a81a685))
* **cli-tui:** Bun.stripANSI, lazy identity sourceMapping (-59% heap), and 1x table width (#524) ([a7451e4](https://github.com/nolotus/bun-nolo/commit/a7451e4674c5056c384b2f33476adc874525161a))
* **wal:** native batchGet for WAL ship/replay, values:false discovery, and dirty-stream polling (#543) ([4688e2c](https://github.com/nolotus/bun-nolo/commit/4688e2ccbb5f26cf74ec85695a9b6e478780a604))
* **memory:** load vNext catalog via 2 parallel prefix scans and native batchGet for indexed reads (#559) ([1f92e12](https://github.com/nolotus/bun-nolo/commit/1f92e124d0530363d878ae346254e8d3fb677858))
* **web:** yield View Transition capture to rAF on heavy DOM documents (#528) ([f4df72a](https://github.com/nolotus/bun-nolo/commit/f4df72a32f1c7802047ffd8492eff306f87bb521))
* **ai:** add shared agy ACP daemon multiplexer, startup prewarm, and 14ms one-shot fast path ([2ef4922](https://github.com/nolotus/bun-nolo/commit/2ef49227c36dfb70b1e12b720b686bc44a2c2cf4))
* **ai:** squeeze remaining local latency to ~0ms via exact session prewarm, parallel config RPCs, and skipping CLI memory recall ([ced5926](https://github.com/nolotus/bun-nolo/commit/ced59267ed68cc998cb07143a133fd1b3130253f))


## 0.259.0-alpha.1 (2026-11-25)

### Features

* **cli:** space upload 支持重命名与个人私有存储，新增纯 Skill 电子书 Agent 脚手架 ([cafa3b5](https://github.com/nolotus/bun-nolo/commit/cafa3b58a90e6ac20ed681a3baa738a9faeb4322))
* **sandbox:** Web Sandbox 通用底座补齐白名单外网出口、加密 Secret 注入与配额 ([f7cccbc](https://github.com/nolotus/bun-nolo/commit/f7cccbc1c1c15c76314ffcbece8c154e52fac755))
* **space:** EPUB 阅读器 v2 迁入主区域 FilePage，支持排版主题与文件助手 AI 联动 ([d13da44](https://github.com/nolotus/bun-nolo/commit/d13da4476aa8982fce11e3155aced3d1b0d84ae7))


## 0.258.0-alpha.1 (2026-11-25)

### Features

* **agent-run:** add client execution bridge, cursor catch-up, and idempotent db batch contract ([bace172](https://github.com/nolotus/bun-nolo/commit/bace172e3562234e61cf5e718ed6af15042277e5))


## 0.257.0-alpha.1 (2026-11-25)

### Features

* **agent-run:** unify ApiContract auth/client and wire cross-device execution control bridge ([0dce2f3](https://github.com/nolotus/bun-nolo/commit/0dce2f3d72bffe15be2e21ec8049593b2a298fa7))


## 0.256.0-alpha.1 (2026-11-24)

### Features

* **cli:** collapse consecutive TUI Run output and add /tools last ([4e4609d](https://github.com/nolotus/bun-nolo/commit/4e4609d838b29913090d8276a96473f3d6ede36b))
* **core:** expand read-only shell gist coverage and reject side-effect flags ([a09697a](https://github.com/nolotus/bun-nolo/commit/a09697a789ecd842063352476e46d7a3eb4b2089))
* **space:** 空间内 EPUB 在线阅读器 v1 ([f2ac37f](https://github.com/nolotus/bun-nolo/commit/f2ac37fdb715fa19c081475d3988b9ea3eb9e477)), closes [#g](https://github.com/nolotus/bun-nolo/issues/g)

### Bug Fixes

* **space-upload:** 支持任意文件类型，并阻止主动内容同源内联 ([9472768](https://github.com/nolotus/bun-nolo/commit/947276846927becb2eb0a90ad5ec289dcf6c426a))


## 0.255.0-alpha.1 (2026-11-24)

### Features

* **agent-runtime:** add live process output reading and launchProcess readyPattern ([cfb07e9](https://github.com/nolotus/bun-nolo/commit/cfb07e95183bbf91c8cddabaee9b0794ab7365d7))
* **agent:** add pool-relative callerIsPoolTop posture with server and CLI wiring ([54e0283](https://github.com/nolotus/bun-nolo/commit/54e028356375f6cf468957a6047bb003beebd5bf))
* **cli:** add structured dialog trace CLI and RunRecord token/tier fields ([b57481d](https://github.com/nolotus/bun-nolo/commit/b57481dd959f26ebbeacce55bfb70a18773574d1))
* **cli:** inline redacted result summary capsules in wake notifications ([d6208ef](https://github.com/nolotus/bun-nolo/commit/d6208ef1ded689e3e677352a6540e8fdce7eda6c))
* **diagnostics:** add protected web tool error reporting ([7d9a8b9](https://github.com/nolotus/bun-nolo/commit/7d9a8b9b9e9ee6be0bd2a3c731c970bef0fb862d))
* **diagnostics:** integrate protected tool error reporting and dedupe ([85927b9](https://github.com/nolotus/bun-nolo/commit/85927b94416d1e0724a39176fa130a564e83a308))
* **sandbox:** support Space AGENTS.md and Space Skill Docs in hosted runs ([d64c933](https://github.com/nolotus/bun-nolo/commit/d64c9338ff66dd9d3be4ccf159b8b6df5b6b17a8))

### Bug Fixes

* **ci:** restore alpha release gate coverage ([5764358](https://github.com/nolotus/bun-nolo/commit/576435821fa5c27c33ab5361f46917a33080fa9c))
* **cli:** make MCP tool exposure on-demand, align estimator env, and restore skill contract wording ([d0fe216](https://github.com/nolotus/bun-nolo/commit/d0fe216db85f14ff530e99f861474aa5e479f096))

### Performance Improvements

* **cli:** make structured questions opt-in ([9aca38a](https://github.com/nolotus/bun-nolo/commit/9aca38a15286093f544c16f29ee4f2ac8b51cbad))
* **context:** shorten startAgentRun guidance ([c6c6f64](https://github.com/nolotus/bun-nolo/commit/c6c6f6448237625539cc42584038494cf9c7617a))
* **context:** slim default prompt layers, tool schemas, and align CLI estimator ([5de53b7](https://github.com/nolotus/bun-nolo/commit/5de53b703c0362937a1084bcdd051cc742060c51))


## 0.254.0-alpha.1 (2026-11-24)

### Features

* **agent:** prefer cross-credentialGroup candidates within same priority in tierHints ([7cbeb77](https://github.com/nolotus/bun-nolo/commit/7cbeb77b6ced6bc6cbfee68bc906b9bdd843d4dd))


## 0.253.0-alpha.1 (2026-11-24)

### Features

* **agent:** strengthen tiered caller posture, callerModel wiring, and offload nudge ([6f80dc1](https://github.com/nolotus/bun-nolo/commit/6f80dc1a7138bb5e3fe2a9a0e069bc4b5e55075a))

### Performance Improvements

* **agent:** deduplicate shared credentialGroup quota in compact listAgents ([116fe90](https://github.com/nolotus/bun-nolo/commit/116fe903992072d3213b7ea1a22c3b2c6e1bce5a))
* **tools:** deduplicate orchestration and workspace tool descriptions ([331134d](https://github.com/nolotus/bun-nolo/commit/331134d90857db2d761a4d167cc5306ae8558b8c))


## 0.252.0-alpha.3 (2026-11-24)

### Bug Fixes

* **cli:** tie test-owned authority broker lifetime to launcher exit ([86f69a0](https://github.com/nolotus/bun-nolo/commit/86f69a0bf6209b9d41f17d6b06dfeecc22f47926))


## 0.252.0-alpha.2 (2026-11-23)

### Bug Fixes

* **database:** skip remote replication for server-authoritative token-stats keys ([f8d001e](https://github.com/nolotus/bun-nolo/commit/f8d001e1c3b90c75afe1bccfd656c755e140355e))

### Performance Improvements

* **chat:** cap sidebar auto-load rounds and add progressive render window for large dialog groups ([7a2d2e2](https://github.com/nolotus/bun-nolo/commit/7a2d2e29c80e43124a224d8c52aeee55de65ccba))
* **server:** replace full dialog-* scans in stale sweep and recovery with active run index ([a2a938c](https://github.com/nolotus/bun-nolo/commit/a2a938c606b2c1fd6ebd75634fc404d262f9b9be))


## 0.252.0-alpha.1 (2026-11-23)

### Features

* **agent-form:** rework the edit page and make model discovery honest ([e96f6e8](https://github.com/nolotus/bun-nolo/commit/e96f6e8da9a3c3d552aa3dc8e32912efb9ab7d8b))
* **ai:** 按 AA 2026-11-21 实测重校档位表、按计费口径排价并放宽跨 1 档拦截 ([b8493ad](https://github.com/nolotus/bun-nolo/commit/b8493ad451f0853370294adcf21273c1936d0f9f))
* **ai:** 支持主 Agent 强弱姿态自适应与单模型多实例精简模式 ([bf5fcb3](https://github.com/nolotus/bun-nolo/commit/bf5fcb37f2a71d837880db36bcb2ec3efa5d6369))
* **ai:** 补全模型档位正则、隔离跨通道 quota 并补充 roleHint 与 tierHints ([4212cab](https://github.com/nolotus/bun-nolo/commit/4212cab70d07e69a4a72f1f3e1b71c7a9b058be9))
* **ai:** 补齐 min 档主动拆派触发条件、小改动复核降档引导与子任务 need_escalation 熔断 ([02e9688](https://github.com/nolotus/bun-nolo/commit/02e9688428e3dc5cb611f28b407f912818cb3614))
* **auth:** App 预算预留与实时语音按秒计费 ([04dda8f](https://github.com/nolotus/bun-nolo/commit/04dda8f07dad548153d5528bd09169f8c9ca7c87))
* **cli:** 升级用户消息紧凑中性底色气泡并支持 VTE 滚轮加速与滚动条拖拽 ([37658d4](https://github.com/nolotus/bun-nolo/commit/37658d4d9beb5231757f7dc7b7edddd967c54a86))
* **cli:** 在 RunRecord 中补记可信宿主来源的 callerAgentKey ([666281e](https://github.com/nolotus/bun-nolo/commit/666281e38e4fa4b48edb6eea26e0f54b98b3403d))
* **cli:** 实现 reasoningEffort 随任务难度自动联动与生产 fail-closed 护栏 ([3fdea5f](https://github.com/nolotus/bun-nolo/commit/3fdea5f71b6707cf0fcb15a5d336c09582a880df))
* **cli:** 宿主审批卡改成可选中的交互，覆盖浏览器与 MCP 审批 ([8cdd03d](https://github.com/nolotus/bun-nolo/commit/8cdd03d19b2ee6025fbfe2e39848ed920f70c638))
* **cli:** 新增 24h 快败坏通道标注 healthContext 并补齐 CLI listAgents tierHints 透传 ([f7c5baa](https://github.com/nolotus/bun-nolo/commit/f7c5baaa2aaf1a5f30af3bacae97eb9bbf3ce19d))
* **cli:** 补全 RunRecord 终态观测字段与服务端可信派发 callerAgentKey 归因 ([0845baa](https://github.com/nolotus/bun-nolo/commit/0845baadc382970ed55dcb87fb735386f3cf0f86))
* **database:** 批量换签接口，签名绑定实际命中的文件主键 ([dba911b](https://github.com/nolotus/bun-nolo/commit/dba911bed997761f366889e4848ce3b1265fd34d))
* **database:** 无状态短效签名读取 URL，给带不了 Authorization 的消费方用 ([547e06c](https://github.com/nolotus/bun-nolo/commit/547e06cdbed57d69356dd4aae16d0fcebd5d1030))
* **rn:** 媒体接入公开确认与签名 URL ([01cadaf](https://github.com/nolotus/bun-nolo/commit/01cadaf2fc9e13123dd61bdffcb576e84bc05ea1))
* **scripts:** read-only runtime resource inventory (Phase S0) ([5b9eac2](https://github.com/nolotus/bun-nolo/commit/5b9eac2987e74b3ef886bbc8994a6b15ba531fc2))
* **server:** materialize built-in skill assets into the sandbox workspace ([90c8dd0](https://github.com/nolotus/bun-nolo/commit/90c8dd02009538774c8d94b9a2caeaaead622c24))
* **share:** 公开发布面补 accessPolicy public，切 enforce 的前置 ([b44d3c6](https://github.com/nolotus/bun-nolo/commit/b44d3c64cdffe9dbbcb863e5f9375c58fb6c160a))
* **sidebar:** add space-scoped creation and tidy workspace groups ([634da07](https://github.com/nolotus/bun-nolo/commit/634da078982b9958b26d550d71c0d3303a971299))
* **tui:** animate thinking spinner in terminal window title ([3b0e83b](https://github.com/nolotus/bun-nolo/commit/3b0e83b500f465bceefbfc944a853d5ef0a9bc97))
* **web:** 3D viewer for GLB artifacts in the file preview page ([5d637a2](https://github.com/nolotus/bun-nolo/commit/5d637a2dc36116865f79c15e5b13df1b3e38aeb4))
* **web:** 媒体接入短时签名 URL ([6294262](https://github.com/nolotus/bun-nolo/commit/6294262f18b3179a4e968b7d41032ed356b955d5))

### Bug Fixes

* **agent-create:** derive the subscription footnote from the registry ([b426a94](https://github.com/nolotus/bun-nolo/commit/b426a945b7601b4cedee72abd62d8726f4314108))
* **agent-create:** keep local-only keys off nolo and say what sharing does ([69b321d](https://github.com/nolotus/bun-nolo/commit/69b321d45804eaf9e36143463ee1f23c8903a4ed))
* **agent-create:** tighten the quick-create first screen ([fad96f3](https://github.com/nolotus/bun-nolo/commit/fad96f35b1089d789b4c44586b0ea0587ace1bb0))
* **agent-create:** translate remaining hardcoded copy and split plan keys ([940743d](https://github.com/nolotus/bun-nolo/commit/940743db7555e0351f76f78ba28a402589190c86))
* **agent-form:** unify the thinking control and stop legacy flag overrides ([30c8ad5](https://github.com/nolotus/bun-nolo/commit/30c8ad56dbafff6fe4b9d1429a05743b58a0347f))
* **agent-runtime:** refine confirm boundary and task continuity guidance ([7a0d8e7](https://github.com/nolotus/bun-nolo/commit/7a0d8e7480774b279014957f4b84b5b7f053ccf0))
* **auth:** 登录页 GitHub 按钮补上品牌图标 ([30ed2eb](https://github.com/nolotus/bun-nolo/commit/30ed2ebf8537498f247332cd8be78a505f66d74e))
* **cli:** 补上审批测试的类型缺口，过 typecheckCli 基线门 ([98d5e67](https://github.com/nolotus/bun-nolo/commit/98d5e677d602d776820eaf2fe7d6c147fd9b3aac))
* **codex-oauth:** actually enable the 6.2 developer-prefix layout ([47f0db7](https://github.com/nolotus/bun-nolo/commit/47f0db73983388761180aaa04e6101984499b0eb))
* **codex-oauth:** stop sending the agent prompt twice over the OAuth hop ([233f6f3](https://github.com/nolotus/bun-nolo/commit/233f6f35c80fbd7fda3bfaceb6a04f5ad74248f3))
* **database:** 公开 metadata 字段白名单与匿名公开确认端点 ([1e5fc78](https://github.com/nolotus/bun-nolo/commit/1e5fc78b186fd745c7855d47c2b4f9f8144c0b17))
* **db:** 拒绝通用 HTTP 路径写/改/删 sp: 命名空间，堵住跨 Space 越权 ([d8e9a16](https://github.com/nolotus/bun-nolo/commit/d8e9a1661f2318e8abcf2634833d909d33df6611))
* **i18n:** add ja/de/es copy for the agent-create page ([44561cd](https://github.com/nolotus/bun-nolo/commit/44561cda3f6d7d1735a900dac6542cce1b2a405e))
* **memory:** prepare local dialog before first work memory query ([d3b3fdf](https://github.com/nolotus/bun-nolo/commit/d3b3fdf93210321e5f76b70877a33c255a6b4581))
* **render:** 文件页改接公开确认端点，恢复匿名公开媒体 ([97632aa](https://github.com/nolotus/bun-nolo/commit/97632aa014589a125ae4b9ec34cf614e36e02a29))
* **server:** bind sandbox artifacts to the execution that produced them ([e7916b3](https://github.com/nolotus/bun-nolo/commit/e7916b38ce3ce54289046fed89850e288e52e917))
* **server:** make Space uploads a Space asset and keep bookmarking out of authorization ([eb05fe3](https://github.com/nolotus/bun-nolo/commit/eb05fe3be120b63045d180d8bacafcb393b3feaf))
* **server:** make upload ownership server-authoritative ([2dc70fc](https://github.com/nolotus/bun-nolo/commit/2dc70fcf3c4754afab9459e96ab37cba21adf114))
* **server:** unify file-read authorization across metadata, content, HEAD and replicas ([ffb2889](https://github.com/nolotus/bun-nolo/commit/ffb288935084c3b707561ea7b301e9b44a793e8a))
* **server:** 内联图只接受显式公开且来源可信的文件 ([d87900d](https://github.com/nolotus/bun-nolo/commit/d87900d88b46a4300f00df06cf60c9bc9e77e79d))
* **server:** 模型看图不再绕过文件归属校验，堵住跨用户读取与 URL 外泄 ([8160405](https://github.com/nolotus/bun-nolo/commit/8160405576f3f9bc76b91d452e5cd9601adf119b))
* **thinking:** align Hosted Kimi effort mapping and stop guessing wire values ([97b37df](https://github.com/nolotus/bun-nolo/commit/97b37df215a9532b10814e6a89e0da2720fbcfd6))
* **tui:** preserve drafts during image path copying ([a4391e2](https://github.com/nolotus/bun-nolo/commit/a4391e2bf4d5945967234574444458955a335dcd))
* **tui:** read the canvas from Ptyxis instead of its lying VTE reply ([ed50f58](https://github.com/nolotus/bun-nolo/commit/ed50f58a2932e1db4461fead07aeba9017495393))
* **tui:** stop late rendering after terminal teardown ([fba1d98](https://github.com/nolotus/bun-nolo/commit/fba1d98105ff5f342319b5001a1edb67d8a9ef0a))
* **tui:** treat trusted host canvas brightness as canvas evidence ([df96a36](https://github.com/nolotus/bun-nolo/commit/df96a362ff16fbb6e7ec7eeced1724ec0f9a66e8))
* **types:** parameterise the MCP preset link slot so typecheck:web is green again ([9b61b0b](https://github.com/nolotus/bun-nolo/commit/9b61b0b9b0943f969afa7e8838fd2b85b9030fff))
* **web:** preserve guest loading and restore eager signed-in create menu ([f25c809](https://github.com/nolotus/bun-nolo/commit/f25c80975fdf9482d09859f20be01755d8870e35))
* **web:** restore sidebar workspace scrolling and short-column fallback ([5353081](https://github.com/nolotus/bun-nolo/commit/5353081e41d0e6bd97447b6cc2de2fd234ae440d))

### Performance Improvements

* **auth:** 账本审计改分页批读，默认仍串行，并发修掉共享事务竞争 ([d577c41](https://github.com/nolotus/bun-nolo/commit/d577c41b993f3fff714dd06a62083f51341213c8))
* **codex-oauth:** cache the 6.2 system-prompt prefix from input ([484ba08](https://github.com/nolotus/bun-nolo/commit/484ba08d1306533f9639e816c839b2a06ad50480))


## 0.251.0-alpha.1 (2026-11-20)

### Features

* **sandbox:** persist Space artifacts across hosted runs ([4a56584](https://github.com/nolotus/bun-nolo/commit/4a56584a4d894d23e209ad1055e1eb488d4e8c8c))

### Bug Fixes

* **browser:** make one-time click approval explicit ([87c7d14](https://github.com/nolotus/bun-nolo/commit/87c7d14bfe67ef05d1f30c9ddd94826eb0f2a951))
* **ci:** make SSH egress test guard work on Windows ([9faf15a](https://github.com/nolotus/bun-nolo/commit/9faf15a14b16ffcd31f8a80a7b03a2ee14699b32))
* **cli:** align release gates with authenticated broker and sandbox tools ([8939793](https://github.com/nolotus/bun-nolo/commit/893979388537063f1b68cd59fd027f167dc0f25b))
* **cli:** identify legacy broker upgrade contention ([7677beb](https://github.com/nolotus/bun-nolo/commit/7677beb1279d489051cecb3463bd076158125684))
* **cli:** preserve read-only tool restrictions across source updates ([829e30a](https://github.com/nolotus/bun-nolo/commit/829e30a208526f29d748fd28e977a95de06508f2))
* **cli:** supervise the local authority broker independently ([c733176](https://github.com/nolotus/bun-nolo/commit/c733176b507241a1209c14b6870f5db0e2f82266))
* **web:** advertise scoped MCP support for built-in auto turns ([f84f47e](https://github.com/nolotus/bun-nolo/commit/f84f47e60cd98b4817f785e8724f6a5bb619d686))
* **web:** keep flat sidebar conversations at natural row height ([76383a3](https://github.com/nolotus/bun-nolo/commit/76383a31bba2a1dee2b4da428505a4677fb5be4a))
* **web:** return foreground MCP confirmations to their originating turn ([96116c3](https://github.com/nolotus/bun-nolo/commit/96116c3a0f3708a0bf7e14dbfebb26c2eb609ddc))


## 0.250.0-alpha.1 (2026-11-20)

### Features

* **mcp:** add full Odoo 19 Streamable HTTP MCP gateway, operator demo wiring, and Web tool discovery ([8fb7a2b](https://github.com/nolotus/bun-nolo/commit/8fb7a2b2194658976f53d7a1c42995a9ff04362a))

### Performance Improvements

* **app:** 日夜切换圆扩散改用线性半径，消除瞬间跳变的观感 ([a0b60ea](https://github.com/nolotus/bun-nolo/commit/a0b60ea2422dec6af1bf609bf982c464c8aade80))
* **app:** 日夜切换改为整体淡入，去掉横穿文字的硬边圆扩散 ([3a4f4ea](https://github.com/nolotus/bun-nolo/commit/3a4f4ea607fab266655b9c115a36763b6200ab17))


## 0.249.0-alpha.10 (2026-11-20)

### Bug Fixes

* **agent:** classify Gemini 4 Neon as extreme ([aad650c](https://github.com/nolotus/bun-nolo/commit/aad650c8c43294be4267a03b268b0ffc4ecf80ec))
* **auth:** advertise HTTPS for hosted device authorization ([8b0c3c7](https://github.com/nolotus/bun-nolo/commit/8b0c3c71d14cfc38daf38cdbf3b00e169ebea086))
* **web:** flatten sidebar conversation history ([cbe601b](https://github.com/nolotus/bun-nolo/commit/cbe601b09487480df05a356e9e1be8cf2f86df97))


## 0.249.0-alpha.9 (2026-11-20)

### Bug Fixes

* **web:** routeState 按 unknown 收窄，修 typecheck:ci 失败 ([4684bbd](https://github.com/nolotus/bun-nolo/commit/4684bbda8c191ce2a6ec98d3182ed13752b72cc6))


## 0.249.0-alpha.8 (2026-11-20)

### Performance Improvements

* **web:** 打开即可打字并无缝跳转对话（修三个结构性阻塞） ([df9f34a](https://github.com/nolotus/bun-nolo/commit/df9f34a4f03904733530b8106b6fc29b98e74428))
* **web:** 首屏提前发出 routes 与词典，压平两层请求瀑布 ([de86de2](https://github.com/nolotus/bun-nolo/commit/de86de23f7fffefdccdeab6c5180197e85c913fd))


## 0.249.0-alpha.7 (2026-11-19)

### Performance Improvements

* **web:** 访客首页只加载访客词典，进入应用前补齐整包 ([bb9c9bf](https://github.com/nolotus/bun-nolo/commit/bb9c9bfb8e51eef1f85c2fd239c5debeae915d12))


## 0.249.0-alpha.6 (2026-11-19)

### Performance Improvements

* **web:** 编排演示延迟到进入视口再挂载 ([f123b2b](https://github.com/nolotus/bun-nolo/commit/f123b2b6b4f5eec3a5b804288f2f4a99cb1243ef))


## 0.249.0-alpha.5 (2026-11-19)

### Bug Fixes

* **agent-runtime:** detach 回执带上近场 turnAction 指引 ([64dbe3b](https://github.com/nolotus/bun-nolo/commit/64dbe3be04dd3ee157e81969b338902ad14776ef))

### Performance Improvements

* **web:** 删除访客首页的 ?present=1 演讲翻页模式 ([cb65a31](https://github.com/nolotus/bun-nolo/commit/cb65a317bb71fff73483c6ca2a45df2454f065b9))
* **web:** 登录态首页面板拆成 lazy chunk，访客不再拉内容列表 ([678710e](https://github.com/nolotus/bun-nolo/commit/678710ea68680d704465c5486b8664f32ea9b599))


## 0.249.0-alpha.4 (2026-11-19)

### Performance Improvements

* **web:** 清空访客首页的 react-aria 五条静态边 ([6fc9f96](https://github.com/nolotus/bun-nolo/commit/6fc9f9613706d2f2f0d3a0ea0f862b35f87c6955))


## 0.249.0-alpha.3 (2026-11-19)

### Performance Improvements

* **ai:** 拆出零依赖的 prompt skill 偏好层，entry 减 303KB ([d12b7ec](https://github.com/nolotus/bun-nolo/commit/d12b7ec6646e7a65994d99977dd5743e36d0084b))


## 0.249.0-alpha.2 (2026-11-19)

### Performance Improvements

* **web:** 移除访客也付费的 ChatSidebar 无条件预取 ([26475f5](https://github.com/nolotus/bun-nolo/commit/26475f5ddca12acad8d1e12ba07a325765b34dc1))


## 0.249.0-alpha.1 (2026-11-19)

### Features

* **agent-runtime:** 系统层写入「逐个验证 ≠ 逐个实现」的串行边界 ([6f3ca19](https://github.com/nolotus/bun-nolo/commit/6f3ca190a34a4b744adac0156478faf1d9527559))

### Bug Fixes

* **memory:** clarify when to use work mode and goal requirements ([0abc48f](https://github.com/nolotus/bun-nolo/commit/0abc48f604d3dc4dfd6bbd2a439228fc9df93fc1))


## 0.248.0-alpha.2 (2026-11-19)

### Bug Fixes

* **web:** route foreground turn confirmations to the original server ([aa0a46c](https://github.com/nolotus/bun-nolo/commit/aa0a46c6408be63f00239b80390b5b48896dabde))


## 0.248.0-alpha.1 (2026-11-19)

### Features

* **render:** 游客页左上角品牌入口可点回首页 ([5e54232](https://github.com/nolotus/bun-nolo/commit/5e542324baee7433021d50b7f3a84485cc436ed1))

### Bug Fixes

* **home:** 去掉 landing 的 scroll-snap，滚动不再粘滞 ([dfc04fd](https://github.com/nolotus/bun-nolo/commit/dfc04fde1e7e7acc711803c492d4514ef11d9e38))


## 0.247.0-alpha.2 (2026-11-19)

### Bug Fixes

* **cli:** persist verified source for direct work memory writes ([e2b6c98](https://github.com/nolotus/bun-nolo/commit/e2b6c988759dcb1e55113072ff46ace90e888525))


## 0.247.0-alpha.1 (2026-11-19)

### Features

* **auth:** 新增 GitHub 登录（仅登录，不含绑定/撤销） ([1700c8a](https://github.com/nolotus/bun-nolo/commit/1700c8a77d753387a1dc4954c3c7562f980dbf2d))
* **cli:** clarify TUI tool labels, read_image folding and safe shell gists ([d0ceced](https://github.com/nolotus/bun-nolo/commit/d0cecedd794970ea5da39affae59fe520844f74f))
* **cli:** TUI 显示 agent 产出的图片产物 ([5247e3f](https://github.com/nolotus/bun-nolo/commit/5247e3f18917363cfe9e78226264e0541031ada5))
* **mcp:** add Odoo Alpha demo and self-hosted preset ([6f9c250](https://github.com/nolotus/bun-nolo/commit/6f9c250f1c18d1a17e491b2f2e6d0ff88a9c96f0))
* **mcp:** add self-hosted Odoo connection preset ([bc156e4](https://github.com/nolotus/bun-nolo/commit/bc156e4e01d4eafc62762b12d3c7f2f673ad2e42))
* **mcp:** 新增 Zoho Calendar 预设，并把预设 id 收敛为单一真源 ([9887acc](https://github.com/nolotus/bun-nolo/commit/9887accc430481a0b7fb4c4afe4ce988d96079f1))
* **skills:** add opt-in unslop-ui to the market ([74cbb8e](https://github.com/nolotus/bun-nolo/commit/74cbb8e67dab9eb644973082ce1b97752ba07738))
* **skills:** consolidate overlapping marketplace entries ([6c30e53](https://github.com/nolotus/bun-nolo/commit/6c30e53dd41c176983e67f8a1e9489c1006d9899))

### Bug Fixes

* **ci:** handle CLI typecheck engine exit codes ([0f816e7](https://github.com/nolotus/bun-nolo/commit/0f816e762023e918a33d61060d47d8bb0b2e2652))
* **cli:** open rendered assistant links on Ctrl-click ([736fcd3](https://github.com/nolotus/bun-nolo/commit/736fcd311c83884694073d0328113af700b17bc0))
* **cli:** 子 run 不再被内层 nolo 命令判死 ([39ce561](https://github.com/nolotus/bun-nolo/commit/39ce561c7716ca1e99dbaf459e92ebf2c4ea4e86))
* **cli:** 浏览器授权改用专用确认端口，视觉与文案一并收敛 ([0046afd](https://github.com/nolotus/bun-nolo/commit/0046afdd7241af0e7bb579983febe7250d84e267))
* **runtime:** load workspace AGENTS.md by default within budget ([56ed99b](https://github.com/nolotus/bun-nolo/commit/56ed99bfb7737140c737ff2ca758f365d6f6da2d))
* **tui:** retain links panel during streaming replies ([ad76a7c](https://github.com/nolotus/bun-nolo/commit/ad76a7c0285ad8e8787c556841dbb293a719e0ed))
* **ui:** animate trigger-based popovers and menus from trigger origin ([f1b0ae7](https://github.com/nolotus/bun-nolo/commit/f1b0ae78a5baca01c560dc182d9f00cca0c5e868))

### Performance Improvements

* **typecheck:** 默认引擎切换到 tsrs，tsc 保留兜底 ([735cc94](https://github.com/nolotus/bun-nolo/commit/735cc94682b20088f561f7b94d061fdf61e21873))


## 0.246.0-alpha.1 (2026-11-19)

### Features

* **skills:** add website replication guidance to the catalog ([365eacd](https://github.com/nolotus/bun-nolo/commit/365eacda18522da3904c1553aa74bf4537f7f105))


## 0.245.0-alpha.1 (2026-11-19)

### Features

* **mcp:** 新增 GitHub 官方 MCP Server 预设 ([0ae38c6](https://github.com/nolotus/bun-nolo/commit/0ae38c69f538e9c7b97c2d1903a868067ad373e7))


## 0.244.0-alpha.4 (2026-11-19)

### Bug Fixes

* **chat:** 未完成回复的重试先就地确认一次 ([39bb68e](https://github.com/nolotus/bun-nolo/commit/39bb68e6061b589bc35db946fa57638b200250db))


## 0.244.0-alpha.3 (2026-11-19)

### Bug Fixes

* **chat:** 明确追赶信号绕过补读节流，推断信号仍节流 ([ddc54ea](https://github.com/nolotus/bun-nolo/commit/ddc54ea6a0cf39e96488f4116a757b220dae3fa9))


## 0.244.0-alpha.2 (2026-11-19)

### Bug Fixes

* **chat:** 未完成回复提示去掉边框盒子，改成一行无边框提示 ([b205fe0](https://github.com/nolotus/bun-nolo/commit/b205fe0025839b9ccb1008e6f9018f63b1aed9cf))


## 0.244.0-alpha.1 (2026-11-19)

### Features

* **antigravity:** register verified Gemini Neon effort variants ([bc7edc2](https://github.com/nolotus/bun-nolo/commit/bc7edc205d7930892e519347de603c32f4a44d92))
* **gemini:** add Neon hosting with consistent synchronous billing ([c339738](https://github.com/nolotus/bun-nolo/commit/c33973834942d56e6e6b7c81ac8223e31f7d440a))
* **search:** add opt-in DeepSeek search provider ([460fcd1](https://github.com/nolotus/bun-nolo/commit/460fcd175a111a8ec13f94cd23cf81155230f983))

### Bug Fixes

* **agent:** require task-specific evidence for difficulty escalation ([05a0f8a](https://github.com/nolotus/bun-nolo/commit/05a0f8a34388b355bbfbbbf6cf4113db2efe7975))
* **agent:** verify user outcomes before closing tasks ([b7d75d4](https://github.com/nolotus/bun-nolo/commit/b7d75d438ea9968ae4bca135879cc01ede140025))
* **cli:** compact historical tool calls without recorded results ([c7d50a6](https://github.com/nolotus/bun-nolo/commit/c7d50a6200a3811a8ade2c937e2319613c7b5268))
* **context:** compact interrupted tool batches across CLI and web ([ae3ffa8](https://github.com/nolotus/bun-nolo/commit/ae3ffa836e8d443c2b1eaeff4ad17b9ffaa63a3b))
* **openai:** scope GPT-6.2 Responses prompt layout to official routes ([7398e8d](https://github.com/nolotus/bun-nolo/commit/7398e8da3bf50341221945c7f77d367c551ac9c4))
* **tui:** retry terminal background query after cold mount ([4273be7](https://github.com/nolotus/bun-nolo/commit/4273be7630106ffb7894da1eb352cba1363a2099))


## 0.243.0-alpha.4 (2026-11-19)

### Bug Fixes

* **database:** 同步失败日志带上服务端稳定错误码 ([b213e6c](https://github.com/nolotus/bun-nolo/commit/b213e6c43eb7bbd194826ee2ad013cf7ee1aa118))


## 0.243.0-alpha.3 (2026-11-18)

### Bug Fixes

* **desktop:** /rpc/* 不再落 SPA 壳，桌面不再为内嵌 runtime 打误导性 error ([7a513ac](https://github.com/nolotus/bun-nolo/commit/7a513ac39e55324956b910f9edbd784c2d17752b))


## 0.243.0-alpha.2 (2026-11-18)

### Bug Fixes

* **cli:** 优先读取 Wayland 剪贴板的 UTF-8 文本 ([2cba312](https://github.com/nolotus/bun-nolo/commit/2cba3123d28aa66274def4a225c7583ea8e9665c))
* **desktop:** 4K 下软化活动指示器并给对话页「更多」按钮加毛玻璃底 ([ab8259b](https://github.com/nolotus/bun-nolo/commit/ab8259bf65f732daad3c17935c4e0528fb8cec1e))
* **desktop:** 桌面凭据链读旧文件库并统一删除语义 ([5ed5498](https://github.com/nolotus/bun-nolo/commit/5ed5498bd6984b47024d62961303ff99362dabb6))


## 0.243.0-alpha.1 (2026-11-18)

### Features

* **agent:** /create/agent 平台模型旁新增「查看价格」入口 ([a5f1105](https://github.com/nolotus/bun-nolo/commit/a5f1105937502d1f5228b5b3d74b6550acdaf5ef))
* **ai:** 平台模型目录换代 Kimi K3.1 Pro，五条旧代撤下并透明指向接替者 ([f0f08f7](https://github.com/nolotus/bun-nolo/commit/f0f08f710ac9d35f9fe0f82a5fdc27a455d57f09))

### Bug Fixes

* **app:** 删除前向服务端确认实体不存在再清理残留行 ([51f3825](https://github.com/nolotus/bun-nolo/commit/51f382523a938f3f14d41eb176d8a4637d6656c0))
* **chat:** preserve first-send ownership and report unstarted replies ([6c5e841](https://github.com/nolotus/bun-nolo/commit/6c5e84184d659ca984206bf8ea0dd648c407756a))
* **desktop:** 升级 electrobun 到 2.0.6 ([799963e](https://github.com/nolotus/bun-nolo/commit/799963e4b085d2f3c13f2f2166ed064499a69c10))
* **desktop:** 桌面 turn 请求带上会话 bearer，修复已登录却 AUTH_NO_TOKEN ([6499b4a](https://github.com/nolotus/bun-nolo/commit/6499b4ae6f8b450ca1bfea3671d1bc2be0a60f60))
* **desktop:** 桌面壳按系统 locale 注入界面语言 ([4b4fa8f](https://github.com/nolotus/bun-nolo/commit/4b4fa8f96377cb5d9ca119208ebefdec793d36c7))


## 0.242.0-alpha.1 (2026-11-18)

### Features

* **agent-runtime:** 暴露跨平台全场景一等检索工具 searchFiles ([10b1894](https://github.com/nolotus/bun-nolo/commit/10b189407ce1b4e38149803ff3681013fccfaebf))
* **cli:** TUI 新增 nature 日夜自适应配色并消除大面积着色噪音 ([d1ccb33](https://github.com/nolotus/bun-nolo/commit/d1ccb33a5d319bba1e7310796239e0746714b304))
* **cli:** 升级 Zed 风格对齐 Diff、画布自适应色彩与 98 列阅读行宽 ([d7cf268](https://github.com/nolotus/bun-nolo/commit/d7cf2682211dafda97cf94acd24331b266ed47d9))
* **cli:** 实现 startAgentRun 全业务场景跨平台按需工作区隔离 ([e13bb73](https://github.com/nolotus/bun-nolo/commit/e13bb7338d9e4fc1ee881d1ff76fe17142f12de7))
* **cli:** 新增 nolo browser doctor 端到端诊断与商店首装恢复闭环 ([f75dcc6](https://github.com/nolotus/bun-nolo/commit/f75dcc6b838dd18f06be2851f65aafc1603ba770))
* **cli:** 统一 TUI 顶部任务栏对齐网格与 80ms 顺滑动效 ([f582b75](https://github.com/nolotus/bun-nolo/commit/f582b759c9cc293d9d6877750f13dd6280c60c55))
* **mcp:** close server and web MCP loop with atomic credential storage ([5a87402](https://github.com/nolotus/bun-nolo/commit/5a874026cdde27b1ec7b5097303590b69e7eb69d))
* **sidebar:** refine type filter hierarchy and memoize space refresh ([0ce53e3](https://github.com/nolotus/bun-nolo/commit/0ce53e3e55ad58abce09fc6e6febc27e30e276ae))
* **space:** add read-only db/scan, SpaceStoreReader dual-read, and pure-read membership categories ([05ee7d4](https://github.com/nolotus/bun-nolo/commit/05ee7d417b451213a34d196fe0b0e6efe1fe92d0))

### Bug Fixes

* **chat:** prevent duplicate sidebar highlights across rail shortcuts and space groups ([c7860c6](https://github.com/nolotus/bun-nolo/commit/c7860c624010c538a376b0f51278fcafdd7a58b1))
* **ci:** handle Daytona cold-node boot and prebundle sandbox search kernel ([1fa764f](https://github.com/nolotus/bun-nolo/commit/1fa764fab33629db84ca0ef1c50297cd39fd019f))
* **cli:** clear stale stop latch on new turn and default Enter hint to merge ([5bce55c](https://github.com/nolotus/bun-nolo/commit/5bce55c6b31c4f62d0d43b38e7bd7a4c4f5811b3))
* **cli:** describe the browser doctor commands and declare host writes in the spawn fixture ([195e15e](https://github.com/nolotus/bun-nolo/commit/195e15e458fe5d3ffe0694b74ac0e2e8d939818a))
* **cli:** 恢复 TUI 会话运行期终端日夜底色自动跟随 ([69b86fa](https://github.com/nolotus/bun-nolo/commit/69b86fa8352febf5d4144ad976abd263c76ad406))
* **cli:** 恢复 TUI 默认 terminal 模式对比度并消除 chrome 双重压暗 ([a1b4c68](https://github.com/nolotus/bun-nolo/commit/a1b4c6836260ff25e9bb7535cb4332606a9abf9e)), closes [#6C7086](https://github.com/nolotus/bun-nolo/issues/6C7086) [#7F849C](https://github.com/nolotus/bun-nolo/issues/7F849C)
* **settings:** preserve valid queued intents across unrelated edits ([f141de0](https://github.com/nolotus/bun-nolo/commit/f141de0cbdeb5fb42580f5a596b1c36eab037acd))

### Performance Improvements

* **agent-runtime:** 优化 taskStop 40ms 早停探活消除 2000ms 硬编码死睡 ([c80c41b](https://github.com/nolotus/bun-nolo/commit/c80c41bbe100a8415c165e6bcedd75d75e8ab7dd))
* **cli:** 优化 listAgents 有界读取最近 runs 与并行请求及新鲜额度缓存 ([b5e959b](https://github.com/nolotus/bun-nolo/commit/b5e959b979288fa2c1a81bbd2fe92279ce52c166))
* **cli:** 接通本机独占子任务对话 readDialog 进程内极速直连 ([9cbfb3d](https://github.com/nolotus/bun-nolo/commit/9cbfb3df166b5807b30fd99cfbf5807a1504b45f))
* **web:** 按需懒加载首屏与弹窗重型模块减小入口预载体积 ([5352786](https://github.com/nolotus/bun-nolo/commit/53527861004ffc604f68ca06bb6d0cefad8903a1))


## 0.241.0-alpha.1 (2026-11-18)

### Features

* **agent-runtime:** 单源化顶部平台静态层并贯通自动压缩分段指纹诊断 ([1fe5dbd](https://github.com/nolotus/bun-nolo/commit/1fe5dbd16283cd66629d012527c93a83d40b2abd))
* **agent-runtime:** 新增子任务软预算里程碑收敛提醒且不强杀、保前缀缓存 ([bdf4b11](https://github.com/nolotus/bun-nolo/commit/bdf4b1117b4139794e6df33b948ef0d2735ea050))
* **ai:** 补齐Gemini 4指派档位与Wire映射并接入GPT-6.2 Astra/Sol ([c5a97fd](https://github.com/nolotus/bun-nolo/commit/c5a97fd3e7ddb5690619971f592ac656ba04fefc))
* **chat:** 重构Web侧边栏空间分组对齐样式与无Redux折叠存储 ([db60f0a](https://github.com/nolotus/bun-nolo/commit/db60f0ae18d61f7521a127fc7885b692d95459bc))
* **cli:** Subagent 停靠区左右分栏对齐与流内完成卡瘦身 ([734f4cf](https://github.com/nolotus/bun-nolo/commit/734f4cf24ac6d1612060cbb7e60754af7ff7de36))
* **cli:** 为 /agents 与 /history 选择器支持打字实时筛选并补齐双语标题与切换回执 ([43076e9](https://github.com/nolotus/bun-nolo/commit/43076e93fa008dd024c1455e2a5ebe6e10fe3768))
* **cli:** 为权限确认框支持 y/n 单键秒批并保留默认停取消安全门 ([7b2e509](https://github.com/nolotus/bun-nolo/commit/7b2e509b88f6eb1f6bd6604dcacb90ad565b3d6a))
* **cli:** 为输入框 ! 本机 Shell 直通模式增加琥珀色提示符与状态栏徽章 ([675c1a5](https://github.com/nolotus/bun-nolo/commit/675c1a5ca3b17402f59988518a97b327fd5b699a))
* **cli:** 升级 TUI Markdown 代码块极简标头导轨并支持选区无导轨复制 ([6cff0f3](https://github.com/nolotus/bun-nolo/commit/6cff0f376ca2efa01eb8a0d338bff8d05d089eb8))
* **cli:** 升级 TUI 欢迎页为现代极简品牌抬头并精炼提示文案 ([4f84ea9](https://github.com/nolotus/bun-nolo/commit/4f84ea9a2c12a15f3f8fb3505499177a7245478e))
* **cli:** 升级极简线条输入框、细竖线光标与斜杠命令上下补全菜单 ([cfab269](https://github.com/nolotus/bun-nolo/commit/cfab2693fbb0083be9c1d9ff97aa66ec632b1fc3))
* **cli:** 将 editFile 代码 Diff 改为极简左侧红绿细竖线导轨 ([00cf767](https://github.com/nolotus/bun-nolo/commit/00cf76727dc25c551627711e31dbae1161c02b07))
* **cli:** 工具族图标去彩色 Emoji 化并支持连续只读探查跨轮折叠 ([01eb768](https://github.com/nolotus/bun-nolo/commit/01eb76820e9b0ca2822ab361e0a15db0d47ae7a1))
* **cli:** 打通 TUI 推理模型底部活动行单行实时思考预览 ([fe4469f](https://github.com/nolotus/bun-nolo/commit/fe4469f81675c50dab0b7375f7fb5d55483f03fb))
* **cli:** 拖入或粘贴图片即时挂载附件条并按回车直接发送 ([60a8ea9](https://github.com/nolotus/bun-nolo/commit/60a8ea9c10955adf99715c5eb0aa42d13811d676))
* **cli:** 支持 /agents 直开选择器、未知命令模糊纠错与 /credits 人话摘要 ([5e251d6](https://github.com/nolotus/bun-nolo/commit/5e251d6a4bcf7d24741e06c8c0ab988432d8582a))
* **cli:** 新增状态栏 ctx 爆窗分级预警并降噪干净分支与双语待汇入提示 ([3024422](https://github.com/nolotus/bun-nolo/commit/302442204b5f06bc4b4f9e54e5f8ea0fb95e7813))
* **cli:** 新增输入框上下历史回溯、@文件模糊搜索与按词跳光标 ([43d7753](https://github.com/nolotus/bun-nolo/commit/43d77536d6d529fb0667d84c0e35dea84e54d0be))
* **cli:** 活动行去除中英混杂并改为左边距对齐与尾部紧凑计时 ([69b0abd](https://github.com/nolotus/bun-nolo/commit/69b0abd7cd87b63407a46d19af52ed584719c463))
* **cli:** 清理 TUI 交互日志腔并增强选区复制提示、回底浮标与窗口标题 ([b3400fd](https://github.com/nolotus/bun-nolo/commit/b3400fd192896a06c090c4bc179bf8b3a37a7d08))
* **cli:** 移除用户已发消息全宽底色涂抹并保留竖线高亮锚点 ([c0f27bb](https://github.com/nolotus/bun-nolo/commit/c0f27bb65da75f8034d18b25b7b49bed066314e6))
* **cli:** 统一 TUI 选择与确认弹窗极简细横线边界及双语键位右对齐 ([bd75a8c](https://github.com/nolotus/bun-nolo/commit/bd75a8c21fbd3eb84d2f19ebcdff1757265abaae))
* **cli:** 行内代码提亮为青蓝调并升级 Markdown 超链接为紧凑可点击短链 ([ea09173](https://github.com/nolotus/bun-nolo/commit/ea091735fef89fcd929f560ff6a898ecda90844f))
* **dev:** 接入 bun fmt 增量检查门禁并新增 tsc/tsrs 影子基准探针 ([78bbc13](https://github.com/nolotus/bun-nolo/commit/78bbc131f0d097d20a21e4398e6ee96eee71aac9))
* **memory:** 打通 Memory vNext 全量状态与工作接续列表退休及 Web 管理页 ([7635f2b](https://github.com/nolotus/bun-nolo/commit/7635f2b2f7378d2bb374ef3d8fa8e323e49a0ffc))
* **memory:** 支持显式记忆 topicKey 同事实演进与原子退役 ([962cb6a](https://github.com/nolotus/bun-nolo/commit/962cb6a79bfba5e7b2e437766cd1efa69f69458b))

### Bug Fixes

* **agent-runtime:** 修复 Gemini/Antigravity 缓存 0 命中观测失明并固定请求前缀序 ([032ac5a](https://github.com/nolotus/bun-nolo/commit/032ac5ad528e4a630e17840a29f9f52faea78ffe))
* **agent-runtime:** 拦截孤立右闭合括号残片静默假完成并触发有界自愈 ([225d936](https://github.com/nolotus/bun-nolo/commit/225d936e4d32a1b2ca258b60bbcdf9f7ebb62b13))
* **ai:** 解耦topicKey纯模块并用跨端sha256Hex替换rememberExplicit中的Node crypto ([a57c7d4](https://github.com/nolotus/bun-nolo/commit/a57c7d449e296761b6b29d8b87e5a738d6128cd6))
* **app:** 修复 sharedSse 跨 TCP 分片丢帧 Bug 并补齐休眠唤醒前台追平 ([09dacfa](https://github.com/nolotus/bun-nolo/commit/09dacfa1d2102c08e356c56ea318a7b2cff4c334))
* **cli:** align CLI release gate tests and non-Linux typecheck runner fallback ([56342ca](https://github.com/nolotus/bun-nolo/commit/56342cada04cea339de65c423a71c19f970b6c90))
* **cli:** enforce global test SSH egress guard, opt-in TUI CI probe, and incident doc ([82a00c4](https://github.com/nolotus/bun-nolo/commit/82a00c477d980e8b91fc1e776eb87cf48d1b5f46))
* **cli:** re-compress invalidated summaries and rescue 400 context overflows ([0389ab0](https://github.com/nolotus/bun-nolo/commit/0389ab0237bec831ab027b34d63ea73eb8ddf1a5))
* **cli:** support native platform package names in self-update and block test SSH egress ([f3eaeb5](https://github.com/nolotus/bun-nolo/commit/f3eaeb5fa0782e1b33782f6049c1fb55f997754a))
* **cli:** 修复TUI后台run唤醒遇瞬断时0ms雪崩吞队与对话自停问题 ([d5511be](https://github.com/nolotus/bun-nolo/commit/d5511be1d07026e1ec5a016bcd93a26c9b376936))
* **cli:** 修复忙碌态提交 ! 本机命令误入聊天队列并统一判定真源 ([a0f3f2c](https://github.com/nolotus/bun-nolo/commit/a0f3f2cecb4a9b0565432d1bc526007aa5953129))
* **cli:** 修复远端对话证据同步 http_400 并补齐脱敏错误摘要 ([34b42bb](https://github.com/nolotus/bun-nolo/commit/34b42bb00359e2a354d996435e80fec627517f58))
* **cli:** 修复连接器 Agent 配置缓存驱逐并补齐 toolApiClient 对话归属透传 ([59d2674](https://github.com/nolotus/bun-nolo/commit/59d2674a4681e5ec47a6810bd0bb3219f3da5236))
* **cli:** 清零非测试 TS 诊断并锁死生产文件零错误门禁 ([cf1a77c](https://github.com/nolotus/bun-nolo/commit/cf1a77cb49f4a1d10735a132effe797fc470cbd2))
* **database-engine:** 阻断本地 Authority Broker 跨协议请求走私并产出前端拆包体检报告 ([68ed83e](https://github.com/nolotus/bun-nolo/commit/68ed83e806b3be4488c51f8c8bcd543e52594b12))

### Performance Improvements

* **ai:** 精炼系统提示词去事故叙事并对子任务按需裁剪编排长段 ([3f518ef](https://github.com/nolotus/bun-nolo/commit/3f518efc3c621f6dbaf4873655b213d08a67ff26))
* **billing:** serialize per-user ledger mutations with ordered reentrant locks and safe reconciliation ([f7f5257](https://github.com/nolotus/bun-nolo/commit/f7f52576a9251bfd5f360d0e9eb4ab4858bf8c18))
* **chat:** 为客户端 Redux 历史对话消息桶增加确定性冷桶 LRU 卸载 ([8910947](https://github.com/nolotus/bun-nolo/commit/8910947691d8729ec034d6eabdeea4ec159d6a80))
* **database-engine:** 支持 Broker 单连接多路复用与批量读并附全仓死代码只读审计 ([76cef86](https://github.com/nolotus/bun-nolo/commit/76cef8634dd04f585715795af42ef822414409fd))
* **database-engine:** 根治 Broker 繁忙附着失败并实现双向滚动兼容与全后端 O(limit) 翻页 ([ec085da](https://github.com/nolotus/bun-nolo/commit/ec085dad3546c3336beb60ba8335a274285ad66f))
* **runtime:** 下沉 idleHeapRelease 接入 Server/Desktop 并懒加载文档工具重依赖 ([505a0e3](https://github.com/nolotus/bun-nolo/commit/505a0e3cd0b0346d6d65a41fef0e1dd38ebbf55d))
* **server:** index scheduled automations in memory and enforce ownerAgentKey ownership ([1da0d08](https://github.com/nolotus/bun-nolo/commit/1da0d08229c1ef0d54fa6719df2b8b582353d720))


## 0.240.0-alpha.3 (2026-11-17)

### Bug Fixes

* **cli:** exclude alpha tags from stable release gate base and omit undefined title ([13a3043](https://github.com/nolotus/bun-nolo/commit/13a30431a52864281d7bdc1ec1575c335a35a96a))


## 0.240.0-alpha.2 (2026-11-17)

### Bug Fixes

* **auth:** prevent recursive cluster peer lookup loop and cache misses ([bf4b8d9](https://github.com/nolotus/bun-nolo/commit/bf4b8d96dae6b1e34f844a4032b5074b6196b958))


## 0.240.0-alpha.1 (2026-11-17)

### Features

* **ci:** 给 scripts/ci 与 scripts/ops 补类型门（带基线，只拦新增） ([8a34699](https://github.com/nolotus/bun-nolo/commit/8a34699c35449418039de647bb3f7f49e9238ad9))


## 0.239.0-alpha.1 (2026-11-17)

### Features

* **agent-runtime:** 支持 Antigravity Gemini 4 Carbon 的 wire 折叠与目录条目 ([1bf14ee](https://github.com/nolotus/bun-nolo/commit/1bf14ee4784a6a42ec7fc4bbd6dec18226a6605a))
* **ai:** antigravity 目录补齐 claude-sonnet-4-6，与 5.5 两档并存 ([2273a6d](https://github.com/nolotus/bun-nolo/commit/2273a6d20416ae2982aaf5124e1aab80260b85d2))

### Bug Fixes

* **ai:** 自定义端点 agent 按端点反查通道视觉能力 ([c2dd109](https://github.com/nolotus/bun-nolo/commit/c2dd1092af49c215a001be7d97d37121f8c9e2ed))
* **cli:** TUI 活动行 spinner 帧率对齐前台 80ms ([908a147](https://github.com/nolotus/bun-nolo/commit/908a147a10cfa9cc58092f65c5f5ba3af2d3ce13))
* **cli:** TUI 背景与分割线统一铺满到 cols-1 ([106c10a](https://github.com/nolotus/bun-nolo/commit/106c10a98f68e6148fccb2bdb9cc4754b6875da0))
* **cli:** unify host approval lifetimes and background MCP confirmation ([d12d7c1](https://github.com/nolotus/bun-nolo/commit/d12d7c145e8f6b8fd4f3b41ead5d423fc0bbedac))
* **cli:** 修复自建 agent 状态行上下文窗口解析不出 ([3f83285](https://github.com/nolotus/bun-nolo/commit/3f83285fcf182fbc6376aa6c824819a5ab458579))
* **cli:** 同族连续工具行省略重复族图标 ([139ff8d](https://github.com/nolotus/bun-nolo/commit/139ff8db43fdc5ccbe7dcbd2f4171ccb578580a4))
* **cli:** 探不到终端底色时 TUI 仍有底色 ([bcb315e](https://github.com/nolotus/bun-nolo/commit/bcb315e26da7352cbeda29a040f5f5fee12e48c9))
* **cli:** 状态行去噪并让输入区底色边缘成为边界 ([7750781](https://github.com/nolotus/bun-nolo/commit/77507813e1bb64c89ab72eca1624f505b96d7999))
* **infra:** 基础设施 IP 收敛到单一真源，修紧急接管部署到旧机 ([28f463c](https://github.com/nolotus/bun-nolo/commit/28f463c9aa7a5b7f4185ed708be57670935e3986))


## 0.238.0-alpha.1 (2026-11-17)

### Features

* **cli:** default write dispatches to the host instead of a docker sandbox ([dbd726c](https://github.com/nolotus/bun-nolo/commit/dbd726caa88ce4b16b09d9d848b6488eeb770563))

### Bug Fixes

* **database:** 本地 LevelDB 路径允许覆盖，修测试污染与并发抢锁 ([f4eba4f](https://github.com/nolotus/bun-nolo/commit/f4eba4f4da55b07c1b41da238ddf3f166080882c))
* **tools:** attach skills and agents to the calling dialog, not the open one ([9d80f84](https://github.com/nolotus/bun-nolo/commit/9d80f84614e8db4386572a4cf5627be17f5a847f))
* **tools:** resolve artifact and subtask attribution from the call, not the open dialog ([92c23c1](https://github.com/nolotus/bun-nolo/commit/92c23c1d852b7e47c631fe2f2de76f64746c0b31))
* **tools:** resolve request attribution from the call context, never the open dialog ([6f9b8b2](https://github.com/nolotus/bun-nolo/commit/6f9b8b23379836c4351f1144943a45e609a4a99d))


## 0.237.0-alpha.1 (2026-11-17)

### Features

* **cli:** show one row per tool call with a family icon ([1831021](https://github.com/nolotus/bun-nolo/commit/1831021b80f7cc0bdf391f8e840818871dd580b7))

### Bug Fixes

* **memory:** bind tool attribution to execution context, not the open view ([0fa73f3](https://github.com/nolotus/bun-nolo/commit/0fa73f3fc86fa023e97f73b8b189480cf0bcbdfa))
* **tools:** pin image tool attribution before the request, not after it ([e0e2a4d](https://github.com/nolotus/bun-nolo/commit/e0e2a4db089635bdd184a8ca8d5ef54423ec4bd2))


## 0.236.0-alpha.2 (2026-11-17)

### Bug Fixes

* **memory:** surface work memory write conflicts instead of silent success ([194fa3b](https://github.com/nolotus/bun-nolo/commit/194fa3be4de85be5a864f46b11a123eb4b654bb2))
* **tui:** probe native terminal background once at startup ([9daf23d](https://github.com/nolotus/bun-nolo/commit/9daf23d6a20ee27afe5dee7baa84ccf9ae1c6509))


## 0.236.0-alpha.1 (2026-11-17)

### Features

* **chat:** show persisted TUI subagents in a split agent panel ([1bef040](https://github.com/nolotus/bun-nolo/commit/1bef040ffa8ee41d9f3b7a579b511edc2b14139e))
* **identity:** open Google account security in the browser ([23dfc3d](https://github.com/nolotus/bun-nolo/commit/23dfc3d864da822c8f29928352bb001ccb569f6c))
* **memory:** connect source-backed work context across clients ([619c0c4](https://github.com/nolotus/bun-nolo/commit/619c0c4f6845b1f79666875329814c63c914b026))

### Bug Fixes

* **agent:** grade task difficulty before selecting delegates ([b2b4a45](https://github.com/nolotus/bun-nolo/commit/b2b4a45e1aac5b2c9966f4bf21c2a4a7d1d97494))
* **cli:** scope restart guards to dialog and live host resources ([9f53545](https://github.com/nolotus/bun-nolo/commit/9f53545c6b36a500d1fccf533b4955b75869dbf1))
* **cli:** 活动指示符改为 braille 转圈帧 ([1d9ee8b](https://github.com/nolotus/bun-nolo/commit/1d9ee8b6ef4dffc122f61fdbe022bf2e34acb6e1))
* **release:** map public identity imports at projection boundary ([9936f86](https://github.com/nolotus/bun-nolo/commit/9936f86b97f5379e4863acca500d5dbe57760d4d))
* **tui:** unify top task dock and separate composer draft ([2e3feed](https://github.com/nolotus/bun-nolo/commit/2e3feed28dd8e40f706530cbd16a1bdb937c3f7a))


## 0.235.0-alpha.2 (2026-11-17)

### Bug Fixes

* **cli:** restore unique piped image attachment receipts ([67b2356](https://github.com/nolotus/bun-nolo/commit/67b23563029d14cc387bffbc640ee132628a4091))


## 0.235.0-alpha.1 (2026-11-17)

### Features

* **cli:** pin adaptive background task list to terminal top ([9e88073](https://github.com/nolotus/bun-nolo/commit/9e88073bef375bcbce3cd2578c8b3537cdea697d))
* **database:** add scoped local broker conditional writes ([90f9253](https://github.com/nolotus/bun-nolo/commit/90f9253b8e22ad82c00dd4e15042e36475b49bc8))
* **mcp:** add local Zoho Mail OAuth and guarded MCP execution ([879c818](https://github.com/nolotus/bun-nolo/commit/879c818946c753afe2a1d964c86c9a045d59ee39))
* **secrets:** add explicit-save private credential input in TUI ([7acf65a](https://github.com/nolotus/bun-nolo/commit/7acf65ae2012492f352d564e5809ed435c7f14ad))
* **secrets:** present credential requests inline in their conversation ([9fa8bde](https://github.com/nolotus/bun-nolo/commit/9fa8bde189a6198dae3d7e3b4ffce6586edfd11d))
* **skills:** add MiHome guidance and strengthen Android phone workflow ([37cdbf7](https://github.com/nolotus/bun-nolo/commit/37cdbf73f2b5a025dd02928bc13dbd4d1aafa2f5))

### Bug Fixes

* **agent:** keep speed samples outside candidate fragment integrity ([67050b6](https://github.com/nolotus/bun-nolo/commit/67050b6ccab6f9f40885bb925926021b583a9f18))
* **auth:** isolate concurrent Google transaction cookies ([c5c48cc](https://github.com/nolotus/bun-nolo/commit/c5c48cc92695bf7e1b8f0c453eec990dce57d898))
* **auth:** scope Google session requests to browser authority ([dccf32a](https://github.com/nolotus/bun-nolo/commit/dccf32a668efc6e4094884cb86712627d52777ba))
* **cli:** normalize stored tool results before manual compaction ([f3af18e](https://github.com/nolotus/bun-nolo/commit/f3af18eaec0410d1ca80b410592aef4c774d78f3))
* **cli:** preserve stored message identity in compaction ([136721e](https://github.com/nolotus/bun-nolo/commit/136721eef63c3b2fa318d8ddaf5e6c2645f740ed))
* **mcp:** accept explicitly approved Zoho Mail creation scope ([0741db8](https://github.com/nolotus/bun-nolo/commit/0741db80565ccb7084f191c34b626612f8b13cc7))
* **mcp:** validate schemas only for explicitly allowed tools ([cf90d27](https://github.com/nolotus/bun-nolo/commit/cf90d275041af665f5e5733499f8fe5d202f5038))
* **memory:** accept empty archive cursor for first-page queries ([e3af19f](https://github.com/nolotus/bun-nolo/commit/e3af19f9c040083debd1ec4c30ddbbc8440c14d3))
* **prompt:** preserve skill identity across sources and avoid duplicate provider prompts ([430cc94](https://github.com/nolotus/bun-nolo/commit/430cc9403b8c655135c8408f19328435faf6818c))
* **secrets:** resume credential requests only after successful storage ([60f78fa](https://github.com/nolotus/bun-nolo/commit/60f78faa4f3bb9b3fca60bdd728a90c5c630e397))
* **settings:** remove retired fields on normal owner settings saves ([efb64e0](https://github.com/nolotus/bun-nolo/commit/efb64e0797b6c1b9d8e1ae8b78248ac9c92a757d))
* **tui:** keep background task summary visible beside composer ([ae73fc9](https://github.com/nolotus/bun-nolo/commit/ae73fc9935b26a272d9447dbfecbd64d422613ca))
* **tui:** restore adaptive context usage and capacity display ([bdcfa5d](https://github.com/nolotus/bun-nolo/commit/bdcfa5dafc25b5e42005967117a74d6907ad99dc))
* **ui:** keep text button icons subordinate to labels ([123a58a](https://github.com/nolotus/bun-nolo/commit/123a58a614b3901f7c1d7bea95e174e62c654d3a))


## 0.234.0-alpha.1 (2026-11-16)

### Features

* **memory:** retire fixed preferences and user global prompt ([ba08c51](https://github.com/nolotus/bun-nolo/commit/ba08c512997f874c4370a8d4b1c7e31a1c9a5f3d))
* **plugins:** add opt-in music and calendar navigation and retire project entry points ([8833ef0](https://github.com/nolotus/bun-nolo/commit/8833ef0bf82073f097ac962f652b7dd376682f1a))

### Bug Fixes

* **cli:** preserve durable context across manual compact forks ([123d71c](https://github.com/nolotus/bun-nolo/commit/123d71c1673c7179e148bcf169e500bb5b9bc3d3))
* **settings:** rename personalization settings to memory ([a3fc202](https://github.com/nolotus/bun-nolo/commit/a3fc202b0a6ecb66d05e31991adb65310344a4a5))


## 0.233.0-alpha.3 (2026-11-16)

### Bug Fixes

* **chat:** annotate sidebar section occurrence type ([67186b8](https://github.com/nolotus/bun-nolo/commit/67186b81560f531714122458ba1d0fa0f066c67c))
* **chat:** keep repeated sidebar date sections uniquely keyed ([042f8b0](https://github.com/nolotus/bun-nolo/commit/042f8b0ff6c9ec6a2a2996e16760dd3041ae3da5))


## 0.233.0-alpha.2 (2026-11-16)

### Bug Fixes

* **agent:** accept empty fragment placeholders in normal discovery ([200358e](https://github.com/nolotus/bun-nolo/commit/200358e3179c8c73f81b13c5efe9f1507540b962))
* **auth:** preserve authority availability errors across authentication ([769ce1d](https://github.com/nolotus/bun-nolo/commit/769ce1d08316b106fb99b8ccc15d5cab186ca779))
* **chat:** default sidebar to all with account-scoped filters ([5151a52](https://github.com/nolotus/bun-nolo/commit/5151a5207171b675acd4cbfd511e54c933bb19b3))
* **chat:** keep web reading stable after sending messages ([b24061c](https://github.com/nolotus/bun-nolo/commit/b24061c6449928f905dd41d530a0dd2b31b1ba95))
* **chat:** simplify choice panel borders while retaining focus ([c8026fd](https://github.com/nolotus/bun-nolo/commit/c8026fd84c52399c40e87ad031ba1741b02a283e))
* **runtime:** expose a single path for model file reads ([9f87239](https://github.com/nolotus/bun-nolo/commit/9f87239f4de780c3b0c4aabef740093f38c4070b))


## 0.233.0-alpha.1 (2026-11-16)

### Features

* **auth:** add Google web login with tab-bound completion ([6c45425](https://github.com/nolotus/bun-nolo/commit/6c4542505987efcc3ed151ee3c01d6efbcaf79ff))

### Bug Fixes

* **agent:** require real acceptance without blocking test deployment ([d650cdf](https://github.com/nolotus/bun-nolo/commit/d650cdf67afbfa633d8323d383f0fa3cc98eb88b))


## 0.232.0-alpha.1 (2026-11-16)

### Features

* **auth:** support encrypted systemd Google credentials ([c954f7a](https://github.com/nolotus/bun-nolo/commit/c954f7af68993b935aa8e3c009c3cdbad2372be7))


## 0.231.0-alpha.1 (2026-11-16)

### Features

* **auth:** add same-origin Google login and explicit account binding ([45f8e13](https://github.com/nolotus/bun-nolo/commit/45f8e13c4cdb9b729e996f69dc448ec9ab523004))


## 0.230.0-alpha.1 (2026-11-16)

### Features

* **auth:** define Google login and external account activation contracts ([c7cbbfd](https://github.com/nolotus/bun-nolo/commit/c7cbbfd0203593dc3ded83e639fa4f1ff7ace6d4))
* **context:** project work-attributed summaries without splitting tool groups ([8439906](https://github.com/nolotus/bun-nolo/commit/8439906ba6315354a056b6d90b7b0c82f35d67ea))

### Bug Fixes

* **memory:** preserve write provenance without transferring evidence trust ([8af4092](https://github.com/nolotus/bun-nolo/commit/8af409214dfa9611233f852f56ed4a13c5822a79))

### Reverts

* **runtime:** remove speculative work continuity and summary attribution ([d1fa6b7](https://github.com/nolotus/bun-nolo/commit/d1fa6b75152883e62416c5301c140f1f166e050f))


## 0.229.0-alpha.1 (2026-11-16)

### Features

* **runtime:** define evidence-bound work continuity contracts ([da3775a](https://github.com/nolotus/bun-nolo/commit/da3775a91b39a6f9d228bd64d51cd3df8e0ad7ce))


## 0.228.0-alpha.2 (2026-11-16)

### Bug Fixes

* **agent-runtime:** balance planning scrutiny and investment checkpoints ([4ab5cda](https://github.com/nolotus/bun-nolo/commit/4ab5cda902c3d5493e7aaa18f343e63286850740))
* **agent:** preserve complete discovery evidence with safe fragment recovery ([d8b4ced](https://github.com/nolotus/bun-nolo/commit/d8b4ced9763afd407c7f76b22b6c359b4676d6d0))
* **agent:** scope model family preference to frontend design ([2ca14d8](https://github.com/nolotus/bun-nolo/commit/2ca14d8766540efe06ef71aa968bbe4136f07245))
* **agy:** route Argon to available reasoning variants ([9b0d0e0](https://github.com/nolotus/bun-nolo/commit/9b0d0e06eb4c2be54cc8a7200492170c09d469ef))
* **instabox:** handle changing free runtime limits during recovery ([899885e](https://github.com/nolotus/bun-nolo/commit/899885e27d1f9760c6db6ffbc68995b028bab718))
* **memory:** preserve recall provenance and archive query options ([7b58b2e](https://github.com/nolotus/bun-nolo/commit/7b58b2e8fbf22d93737701495a0155076a69d78f))
* **runtime:** preserve complete instruction reads across execution hosts ([e798721](https://github.com/nolotus/bun-nolo/commit/e798721d53e1bd2190bc4a8c45020f444c055baf))


## 0.228.0-alpha.1 (2026-11-15)

### Features

* **agent:** choose cost-effective reasoning defaults by model ([c60c56e](https://github.com/nolotus/bun-nolo/commit/c60c56ec1365f0503ae9bc4f3930e6ba34016008))
* **agent:** hand off local images to child runs ([451ebd9](https://github.com/nolotus/bun-nolo/commit/451ebd9bed5438fdea4970f6869da12e930e1572))
* **chat:** present RN tool activities with persistent expansion choices ([5cb0be2](https://github.com/nolotus/bun-nolo/commit/5cb0be2d7ca62769a03729dfcf6c22b67fcd7214))
* **chat:** unify readable tool activity states and safe summaries ([9bea867](https://github.com/nolotus/bun-nolo/commit/9bea86715a1214a386f8f1d2cc4ebaf3284d69f3))
* **cli:** improve TUI readability and activity feedback ([2048cd2](https://github.com/nolotus/bun-nolo/commit/2048cd247f9113feda003e9a6159242339bbcca6))
* **cli:** integrate idle restart with current TUI commands ([14f3bbf](https://github.com/nolotus/bun-nolo/commit/14f3bbf0fe54d40bda32bbc773b02b21be774aee))
* **cli:** merge reviewed TUI restart integration ([a7c6f3b](https://github.com/nolotus/bun-nolo/commit/a7c6f3b7886e1ec0b66bb4ef99dd9bae7e803e8c))
* **cli:** present grouped tool activities with visible exceptions ([2aaca1f](https://github.com/nolotus/bun-nolo/commit/2aaca1f5fa0fa3cc6c3b5130495d07cc338b6fa5))
* **cli:** restart idle TUI while preserving dialog identity ([5314899](https://github.com/nolotus/bun-nolo/commit/5314899928049d9345f5137caba49affff3c5297))
* **cli:** show terminal task state and opt-in attention bell ([746e106](https://github.com/nolotus/bun-nolo/commit/746e1067e2a4fbeeeab05495920b84e310211341))
* **core:** align tool activity summaries and TUI visual hierarchy ([d91f283](https://github.com/nolotus/bun-nolo/commit/d91f283246b6fd0ad2b74d1a78fad701c2d1c12e))
* **core:** share tool activity action and object summaries ([038afab](https://github.com/nolotus/bun-nolo/commit/038afabe014c58a11f434c5b5d644974018e299a))
* **memory:** allow explicit archive queries in pure mode ([5893cee](https://github.com/nolotus/bun-nolo/commit/5893cee75f32ef21c0370f31830c10c9dc88fad8))
* **memory:** bound deep recall and adaptive context inputs ([85db450](https://github.com/nolotus/bun-nolo/commit/85db4504f46e9274bd795e111be597f9f43b44c8))
* **memory:** capture completed-turn evidence natively ([6e82324](https://github.com/nolotus/bun-nolo/commit/6e823246109ad22840d388114c202b71167ab6a8))
* **memory:** capture persisted CLI completed turns ([e1db133](https://github.com/nolotus/bun-nolo/commit/e1db133fd69a43a38ee2ea76301be952213b2699))
* **memory:** integrate bounded deep recall ([a5f85cc](https://github.com/nolotus/bun-nolo/commit/a5f85cc6642d0117ecd163e1c22e913d3f6d3005))
* **memory:** integrate completed-turn capture adapters ([e0980b7](https://github.com/nolotus/bun-nolo/commit/e0980b7eb3537c6e576f97e12147f7d1caf1994e))
* **memory:** integrate final injection attribution metrics ([c7a7ac4](https://github.com/nolotus/bun-nolo/commit/c7a7ac4792973d7aebf6fbef41f5a88e8cb5565f))
* **memory:** integrate native capture core ([18f66fe](https://github.com/nolotus/bun-nolo/commit/18f66fee34e491ba131627a529b1dcef0a2c5c14))
* **memory:** integrate persisted client capture sources ([814559a](https://github.com/nolotus/bun-nolo/commit/814559a699fcd468e5d0121aca02bfe28a035592))
* **memory:** observe final injected memory line attribution ([bc88225](https://github.com/nolotus/bun-nolo/commit/bc882258ce264334ddc7b3b58dc71aa227a0fbd4))
* **memory:** send persisted user message identity from clients ([60a3ef7](https://github.com/nolotus/bun-nolo/commit/60a3ef735fbd44c0a4c5a7483c6057c36c1819e1))
* **memory:** wire native completed-turn capture with protocol compatibility ([968b3d5](https://github.com/nolotus/bun-nolo/commit/968b3d53c8c348d5b6bb03bbadd34b60b7b969bd))

### Bug Fixes

* **agent:** apply mobile-first response guidance across all entries ([bb25660](https://github.com/nolotus/bun-nolo/commit/bb25660e12d39d2cb45deaa983dea60fe3bb8c9e))
* **agent:** clarify decision impacts and prefer simpler solutions ([4cc502e](https://github.com/nolotus/bun-nolo/commit/4cc502e8b17c23b579682c13ec6f2db4a00d2c2a))
* **agent:** integrate continuation and completion semantics ([34903af](https://github.com/nolotus/bun-nolo/commit/34903af875dc24de78f9d79e287034ba77f8ef67))
* **agent:** preserve continuation evidence and clarify completion semantics ([60530b7](https://github.com/nolotus/bun-nolo/commit/60530b72ca52182ceb6b85ca6cdf8b4f742f42c3))
* **agent:** recommend DeepSeek Flash for aggregated subscriptions ([453631f](https://github.com/nolotus/bun-nolo/commit/453631f7f2ae09dc2e42524adc4966b8d98ee8e9))
* **ai:** guard skill diagnostics in browser runtimes ([93f0970](https://github.com/nolotus/bun-nolo/commit/93f0970c098656c2339491c07b77c1c3420f5933))
* **ai:** isolate Antigravity model quota pools and cooldowns ([daa6419](https://github.com/nolotus/bun-nolo/commit/daa6419c677f5f83952a639b8dbce9e796ae77b7))
* **ai:** pass CLI arguments without shell interpolation ([cc32ad8](https://github.com/nolotus/bun-nolo/commit/cc32ad86e8424fa8fd23d32caaecf9a857693428))
* **ai:** separate favorite and owned badges in listAgents card ([89cef44](https://github.com/nolotus/bun-nolo/commit/89cef4425b03b4bf81edf188d7966dc9eda56b13))
* **chat:** synchronize sidebar width and scoped category updates ([4e7936c](https://github.com/nolotus/bun-nolo/commit/4e7936c2812038f15bd2a64c4b6b4dfb7007001a))
* **cli:** allow compatible runtime content changes during dispatch ([6a8f0cc](https://github.com/nolotus/bun-nolo/commit/6a8f0ccf13a4e56e4f20d25c4c1e8cb0e8743d91))
* **cli:** decode CSI-u shift-enter as multiline input ([8b8ff89](https://github.com/nolotus/bun-nolo/commit/8b8ff890822893399c97f607de8ac604bda6cb00))
* **cli:** preserve accepted batch authority during evidence resync ([cfee47b](https://github.com/nolotus/bun-nolo/commit/cfee47b40b10a372f7d3de4288425d5fa5b49251))
* **cli:** preserve complete machine-readable dialog exports ([a192e00](https://github.com/nolotus/bun-nolo/commit/a192e00e68c1a030f3ff91aefc92679604622ea4))
* **cli:** preserve dialog history order across sync and compaction ([b3c75be](https://github.com/nolotus/bun-nolo/commit/b3c75bed33d2fd1602b0acd0ead8b3a6f62bec7e))
* **cli:** redact credential flags and clipped quoted values ([df0d16b](https://github.com/nolotus/bun-nolo/commit/df0d16bc2e9e7f8950770ba9174f24fc9e12759d))
* **cli:** remove persistent busy input shortcut hint ([18e2a8b](https://github.com/nolotus/bun-nolo/commit/18e2a8b2b07dec0e0dac72638a94395b3cec50ca))
* **cli:** route memory_capture telemetry to diagLog instead of stdout ([c703012](https://github.com/nolotus/bun-nolo/commit/c703012b3798217bfb2a388eb96d0c410bf06790))
* **cli:** widen wheel acceleration window for sustained reports ([5264871](https://github.com/nolotus/bun-nolo/commit/52648717e3fb0674d704c27951d5c74649bd2cc0))
* **cli:** 将更新安装到独立版本目录并保留旧运行时 ([f4722f7](https://github.com/nolotus/bun-nolo/commit/f4722f75f2bcfac5d15d2807b342c1ec90401c7e))
* **cli:** 明确子任务启动终态并校验运行时身份 ([3ed448f](https://github.com/nolotus/bun-nolo/commit/3ed448f65b51cdb730fbec8b49ea9b18efc2f892))
* **cli:** 集成固定运行时入口与不可变版本更新 ([3eb882a](https://github.com/nolotus/bun-nolo/commit/3eb882a640c575a266704f0ff0d1e9e205d62907))
* **database:** keep startup diagnostics out of SSR error and JSON streams ([0a3a236](https://github.com/nolotus/bun-nolo/commit/0a3a2368ce6fa5ef924cd0f952d12623042cfa5a))
* **database:** reject incomplete app payload replacements ([8c372f5](https://github.com/nolotus/bun-nolo/commit/8c372f5e05c7c47eb37a82817482a5fbc5486421))
* **memory:** align capture guidance with explicit write semantics ([79002ba](https://github.com/nolotus/bun-nolo/commit/79002ba9b6da7458927b8985ddfd014bee46a990))
* **memory:** integrate explicit vnext memory writes ([f437d7b](https://github.com/nolotus/bun-nolo/commit/f437d7bf40776b2bd97e72536ac97435350df7ea))
* **memory:** persist explicit memories through vnext native writes ([6ea778a](https://github.com/nolotus/bun-nolo/commit/6ea778ab6c7c7560a6d55459b5080c52a3ab33cd))
* **memory:** retry failed completed-turn capture ([9eb1abf](https://github.com/nolotus/bun-nolo/commit/9eb1abf4e4fd324d0747630e67c5e9dab899ad66))
* **prompt:** aggregate completion details and pass line ranges in review briefs ([ef7735e](https://github.com/nolotus/bun-nolo/commit/ef7735ee8dfeacbb8845d2681d441863a3e6ecdb))
* **runtime:** align readFile delivery windows with provider budgets ([73c56c0](https://github.com/nolotus/bun-nolo/commit/73c56c01965e419be968210f0165888db2eb3518))
* **tui:** allow scrolling transcript while ask_user dialog is open ([d25ff91](https://github.com/nolotus/bun-nolo/commit/d25ff914f926aac111c5cd5e1597b898c7521670))
* **tui:** prevent orphan list bullets and wrap CJK/paths cleanly ([4962afd](https://github.com/nolotus/bun-nolo/commit/4962afd6c1a0e2bba68cf64977ee0657b0837e94))
* **tui:** split quoted image path preceded by prose without space ([647c453](https://github.com/nolotus/bun-nolo/commit/647c453d2053ba61f13d2e3b34e05f09b2a1a670))
* **vision:** discover Antigravity image capability at runtime ([1794900](https://github.com/nolotus/bun-nolo/commit/17949006e90c977f54efe1077cf3b3e176b73f20))
* **web:** await table delete dispatch before unwrapping result ([b4ad640](https://github.com/nolotus/bun-nolo/commit/b4ad64054bfc1b145e38f73eeda0192d4d08bf98))

### Performance Improvements

* **chat:** reuse unchanged historical tool group projections ([b5ce6c2](https://github.com/nolotus/bun-nolo/commit/b5ce6c2cfa545593b8b915542436397fbd3afe5d))
* **tui:** discover run records without blocking the event loop ([41ed0db](https://github.com/nolotus/bun-nolo/commit/41ed0db88f3bdd4a472297da0286ad7ddb14b2e4))


## 0.227.0-alpha.1 (2026-11-15)

### ⚠ BREAKING CHANGES

* **cli:** 移除 typed review、auto-review 续跑状态机与 host task 基础设施
* **cli:** 合并「移除 typed review 与 host task 基础设施」到本地 alpha

### Features

* **agent-runtime:** 统一平台规划执行与请教规则 ([67373b9](https://github.com/nolotus/bun-nolo/commit/67373b91a87bd07410aef866dcb21fc0641652c5))
* **agent:** 为真实候选列表提供高智能规划推荐 ([bb24f0d](https://github.com/nolotus/bun-nolo/commit/bb24f0d5800125aeb0eb0648c233364a8585f75d))
* **cli:** 优化 TUI 工具记录排版与图片附件交互 ([98c0eb9](https://github.com/nolotus/bun-nolo/commit/98c0eb90245ca4f60f8f8ee69a8b7f9c945ac7dd))

### Bug Fixes

* **agent:** 缺失调用者身份时保持规划档位未知 ([d6ae2f2](https://github.com/nolotus/bun-nolo/commit/d6ae2f221c342ccc96fefbbf411f62e5d42f834d))
* **memory:** 串行协调正式mutation并统一benchmark写入 ([2468936](https://github.com/nolotus/bun-nolo/commit/24689363824c2a99e41acdfe7329f5b3ac9bd4ba))
* **memory:** 补齐安全运行分支结果观测 ([e3dee64](https://github.com/nolotus/bun-nolo/commit/e3dee6446dedbd09e4600b0ebfcee7d5594a8bcd))

### Code Refactoring

* **cli:** 合并「移除 typed review 与 host task 基础设施」到本地 alpha ([96cd5d3](https://github.com/nolotus/bun-nolo/commit/96cd5d3eb328766d8a90aae1c1b42fcdef0e5083))
* **cli:** 移除 typed review、auto-review 续跑状态机与 host task 基础设施 ([7e98f97](https://github.com/nolotus/bun-nolo/commit/7e98f9739b1f0086fb707363206b897979b0901d))


## 0.226.0-alpha.2 (2026-11-15)

### Bug Fixes

* **cli:** skill 诊断默认关闭，避免 JSON 盖住 TUI 输入行 ([0643eaa](https://github.com/nolotus/bun-nolo/commit/0643eaa26579b4ed13a172a029d10a3bdb8f9e80))
* **cli:** 合并「skill 诊断默认关闭」到本地 alpha ([5f12cf0](https://github.com/nolotus/bun-nolo/commit/5f12cf03124c3ec39150f3e75c040b8140ed5c24))


## 0.226.0-alpha.1 (2026-11-15)

### Features

* **cli:** TUI Run 行改用可读摘要替代整条命令 ([0668df0](https://github.com/nolotus/bun-nolo/commit/0668df0acfb84652f47db1eaa6f6e5a497baed3f))
* **cli:** 合并「TUI Run 行可读摘要」到本地 alpha ([25fefc1](https://github.com/nolotus/bun-nolo/commit/25fefc1ea3ed59c5ed65bcfce1ec0ba090382aa9))

### Bug Fixes

* **cli:** 删除 child-run 完成通知的 acceptance 门 ([6cf027e](https://github.com/nolotus/bun-nolo/commit/6cf027e32a2b29d037d1125f7fee4d0211ce8ff3))
* **cli:** 合并「删除 child-run acceptance 门」到本地 alpha ([85d10b7](https://github.com/nolotus/bun-nolo/commit/85d10b7107a07390215a806329049707a6d5599e))
* **downloads:** manifest 读真源 R2，切断主站磁盘陈旧副本的回环 ([44147cd](https://github.com/nolotus/bun-nolo/commit/44147cda223c8f6331df33925a926a6094fca865))


## 0.225.0-alpha.1 (2026-11-14)

### Features

* **models:** 其余 3 个 GPT 文本模型切 OpenAI 官方直连 ([bc27d55](https://github.com/nolotus/bun-nolo/commit/bc27d5589ec6329649121ac90fa707a6add86569))

### Bug Fixes

* **memory:** rare 词带宽加绝对上限，止住随语料线性缩放 ([5537e7a](https://github.com/nolotus/bun-nolo/commit/5537e7af3c1429ece692efee42125d5c925cac4b))


## 0.224.0-alpha.2 (2026-11-14)

### Bug Fixes

* **memory:** 把 resident 守卫收敛到全部四条合成路径 ([6bc645d](https://github.com/nolotus/bun-nolo/commit/6bc645d2940a17f1048c5fa1b2a2c0832dd12628))


## 0.224.0-alpha.1 (2026-11-14)

### Features

* **image:** GPT Image 2.5 → 2.6 换代（含已发布 agent 统一） ([97549ed](https://github.com/nolotus/bun-nolo/commit/97549ed9954d6661b69b28f2a176df4197d7ae47))
* **models:** gpt-6.1-sol 切 OpenAI 官方直连，下掉 5.6 冗余条目 ([3a425dc](https://github.com/nolotus/bun-nolo/commit/3a425dcdc8e0c4c20fed676d2b56518279a6b6ac))
* **models:** 接入 Claude Fable 5.2（换代降价） ([c6cb658](https://github.com/nolotus/bun-nolo/commit/c6cb658751b1bee47c78bb1f65c889ab8b066e4c))
* **models:** 接入 Gemini 4 Hydrogen 与 4 Carbon（Google 官方） ([b17cbcc](https://github.com/nolotus/bun-nolo/commit/b17cbcc3b3292ae21468b7ef41fee34a1d00a8f5))

### Bug Fixes

* **billing:** OpenAI 官方直连也必须走 canonical 4 桶计费 ([c2413bd](https://github.com/nolotus/bun-nolo/commit/c2413bdf9d42ea6943003ee0e2160e850972149f))
* **memory:** pure 读取模式下记忆写入完全停止 ([45dfe31](https://github.com/nolotus/bun-nolo/commit/45dfe3159f98cf08ac9b5b934164590bc3c27003))
* **memory:** pure 路径的 resident 判定补上 ownerType 与长度约束 ([1ce3901](https://github.com/nolotus/bun-nolo/commit/1ce3901824b6b5035169f5e0682a5d96f79e1930))


## 0.223.0-alpha.1 (2026-11-14)

### Features

* **app:** 域名与可见性入口迁到 app 页面，AppCard 去管理化 ([ce29645](https://github.com/nolotus/bun-nolo/commit/ce296457db686973004dcc2e21349b3e006d9ef6))


## 0.222.0-alpha.2 (2026-11-14)

### Bug Fixes

* **release:** stop the credentials glob from eating real source files ([8f04b53](https://github.com/nolotus/bun-nolo/commit/8f04b53e8a97bdd115e93f7233db1a412de21a58))


## 0.222.0-alpha.1 (2026-11-14)

### Features

* **agent:** 打扰强度由默认档 + 记忆偏好共同决定 ([cd56712](https://github.com/nolotus/bun-nolo/commit/cd56712658f2788dd35b12c525ecec403609081d))


## 0.221.0-alpha.1 (2026-11-14)

### Features

* **agent:** 把 attention 分级接进共享工作原则 ([f6fccdd](https://github.com/nolotus/bun-nolo/commit/f6fccdd58d66d28a79a26d2e96b104ef589a1f6b))
* **chat:** 凭据缺失时桌面端弹窗重填并自动重试一次 ([8ffb67d](https://github.com/nolotus/bun-nolo/commit/8ffb67d48619e661dbf56967221bac34ef099471))

### Bug Fixes

* **agent-runtime:** 凭据提示不再把用户引向 CLI，且不谎报弹窗状态 ([a700455](https://github.com/nolotus/bun-nolo/commit/a700455b77e99d61702600d4353cee2b37bc570c))


## 0.220.0-alpha.1 (2026-11-14)

### Features

* **cli:** secret get 默认脱敏，--reveal 仅在交互式终端可用 ([065a158](https://github.com/nolotus/bun-nolo/commit/065a1582dadb262e65d0792c805b81c39cd4c632))
* **server:** OpenDesign 接入实时模型发现 ([2cb7d74](https://github.com/nolotus/bun-nolo/commit/2cb7d7407ae16f25fc0969468b23c63efe762f7a))

### Bug Fixes

* **ai:** 复位时刻解析补上单数 reset_at ([c289f50](https://github.com/nolotus/bun-nolo/commit/c289f50c9a017b6b0851acd9870c27fe52dc5c10))
* **cli:** 对 Antigravity 的 Google 429 从严不重试 ([3bb871f](https://github.com/nolotus/bun-nolo/commit/3bb871f2e80547d34ff80083554fad3b2dc16a31))


## 0.219.0-alpha.3 (2026-11-14)

### Bug Fixes

* **agy:** 非流式改用 json 输出；收敛重复的 CLI 结果契约 ([f8db8cf](https://github.com/nolotus/bun-nolo/commit/f8db8cf90eb9c5a690317d8d58434a1eab7ce946))


## 0.219.0-alpha.2 (2026-11-14)

### Bug Fixes

* **cli:** 对 Antigravity 的 Google 429 从严不重试 ([cbe33f9](https://github.com/nolotus/bun-nolo/commit/cbe33f92f06c9126a981fa3ff62938de787ff8f0))


## 0.219.0-alpha.1 (2026-11-14)

### Features

* **cli:** secret --prompt 在非 TTY 下自动降级到图形输入框 ([a6a7729](https://github.com/nolotus/bun-nolo/commit/a6a7729b6093ceaa661ac584d009b521a0c3d8b2))


## 0.218.0-alpha.2 (2026-11-14)

### Bug Fixes

* **agy:** 传 --effort 并解析真实 usage ([818a57d](https://github.com/nolotus/bun-nolo/commit/818a57dd271571191536511a506ad6c73af7d961))


## 0.218.0-alpha.1 (2026-11-14)

### Features

* **ai:** 官方限制提示接入订阅入口与 i18n ([2ae00e3](https://github.com/nolotus/bun-nolo/commit/2ae00e3503dfab8f0fc6bbf96cb95512d0731724))
* **ai:** 订阅 OAuth 通道标注官方禁用提示 ([a53dc29](https://github.com/nolotus/bun-nolo/commit/a53dc296fb719884014a246c18c5666bc350eb57))

### Bug Fixes

* **agent-runtime:** 稳定 antigravity 会话标识 ([9483c22](https://github.com/nolotus/bun-nolo/commit/9483c22d152cd3baba75d7af464c4fc1ce97e83d))


## 0.217.0-alpha.1 (2026-11-14)

### Features

* **app:** 详情页与完整编辑器合并为单一路由组件 ([afff302](https://github.com/nolotus/bun-nolo/commit/afff302d47f39f68ff6675fcc9117fd368ee35b9))
* **space:** 空间首页显示四格空间导航 ([9934e7c](https://github.com/nolotus/bun-nolo/commit/9934e7c96b52210e1909833e539187f3ab7f56fd))

### Bug Fixes

* **space:** 全部内容页移除快速对话输入框 ([1e3684d](https://github.com/nolotus/bun-nolo/commit/1e3684d8dd32a65dead8c9c54c223b5da610c0e9))


## 0.216.0-alpha.1 (2026-11-14)

### Features

* **agent-runtime:** 系统提示词补「表达通俗」准则 ([c0c855e](https://github.com/nolotus/bun-nolo/commit/c0c855ec30a6390f6a9f300899c2b792b0dc3cca))
* **app:** 详情页与编辑器重做，分享收敛为单一实现 ([0b437cd](https://github.com/nolotus/bun-nolo/commit/0b437cdb789b5b2a7e4f9d1cf71e2ec9176b1b0f))
* **cli:** /update 补齐 i18n，支持 status/force 并在已最新时跳过安装 ([5d7c745](https://github.com/nolotus/bun-nolo/commit/5d7c7452f4143b8df28fd436e19a7ad1d5adccf0))
* **explore:** 增加「应用」分类与公开应用落地页 ([73f923c](https://github.com/nolotus/bun-nolo/commit/73f923ccc499f49178040ead0f8d7822de2f66fc))
* **sidebar:** 空间分组侧边栏收敛新建分类入口、新增空间外作用域与行级键盘 ([6ac84a2](https://github.com/nolotus/bun-nolo/commit/6ac84a23d0100dd29e8053add624105b3cd477c7))

### Bug Fixes

* **app:** legacy 载荷缺 ownerUserId 时仍重建同步记录 ([269d831](https://github.com/nolotus/bun-nolo/commit/269d831a036964338e988c3a295e5c23b8510236))
* **cli:** auto-resolve agentName and eliminate subagent fallback for legacy records ([0b9f538](https://github.com/nolotus/bun-nolo/commit/0b9f5382c2a0ae2b9ffc5b0246818f18bbf20373))
* **cli:** 补 dialog notify 的命令描述，修 i18n 覆盖门 ([6637399](https://github.com/nolotus/bun-nolo/commit/6637399e109ab987db8ae2fa5ca30137f3a43041))
* **server:** 应用分享归属校验、可见性门禁与失败页收敛 ([0eed633](https://github.com/nolotus/bun-nolo/commit/0eed633e69796fea18678b7f2b586fbcdb1e5097))
* **sidebar:** 类型筛选在内容页跳转后回落为全部 ([39e5ddf](https://github.com/nolotus/bun-nolo/commit/39e5ddfda5e84eba73da51bca9070e531a6bc808))


## 0.215.1-alpha.2 (2026-11-14)

### Bug Fixes

* **context:** 压缩摘要请求去掉逐条占位骨架，长会话不再永久 no-budget ([408e9f1](https://github.com/nolotus/bun-nolo/commit/408e9f17ffa6796840ad050f6f718108bb6def35))


## 0.215.1-alpha.1 (2026-11-13)

### Bug Fixes

* **cli:** 后台 run 终态通知串到非派发对话，且切回原对话后不再丢投 ([e720e02](https://github.com/nolotus/bun-nolo/commit/e720e02701a8a4789753a3ecd527e04bc2f7b246))


## 0.215.0 (2026-11-13)

### Features

* **agent-runtime:** Web 最小只读沙箱（路由未挂载） ([1021ad3](https://github.com/nolotus/bun-nolo/commit/1021ad37ed2d0ae2350f4d95d9a5739b1c2fe601))
* **cli:** 跨对话成果通知 — append 以 dialogKey 投递 + 回执去重 ([9b61c1b](https://github.com/nolotus/bun-nolo/commit/9b61c1b65678b4a55beea1fe28be9329f76f0685))
* **data-sources:** add WeChat article search data source and settings page ([0ad01b4](https://github.com/nolotus/bun-nolo/commit/0ad01b491178bb27ac41cd52212e0f1829cf8d8d)), closes [form#seccodeForm](https://github.com/nolotus/form/issues/seccodeForm) [#noresult_part1_container](https://github.com/nolotus/bun-nolo/issues/noresult_part1_container)
* **memory:** CLI 记忆改为「客户端 + 远程」 ([80a360d](https://github.com/nolotus/bun-nolo/commit/80a360dc5eb95a017503f551ca8b8bc73168e0ee))

### Bug Fixes

* **ai:** treat lowercase underscores as separators, and bound minimax m2 by token ([1085c54](https://github.com/nolotus/bun-nolo/commit/1085c54fecc23852e2dfe79268e0d9f7c902cd5b))
* **memory:** localRecall 短查询召不回 + df=0 误判稀有词 ([819d70e](https://github.com/nolotus/bun-nolo/commit/819d70e2b987485d31283edf27fdb36d8bce3448))
* **memory:** 本地记忆退休与服务端删除对齐（tags AND + 零命中不退休） ([f32b8f8](https://github.com/nolotus/bun-nolo/commit/f32b8f87469fe4ed23ffee8c5e0260a59f76aa0b))
* **projection:** 把越界的 auth 模块搬到公开侧，恢复开源投影同步 ([4754d96](https://github.com/nolotus/bun-nolo/commit/4754d96fc2c3c7ffe2a42a335f9702fa1c0657a8))


## 0.214.0 (2026-11-12)

### Features

* **agent-runtime:** add bounded version-aware delegation receipts ([a06aee1](https://github.com/nolotus/bun-nolo/commit/a06aee19a10cd8176e5c2d1b47d17b1f35150dc6))
* **agent-runtime:** stream-spill oversized tool outputs and unify projected request budget ([61dc316](https://github.com/nolotus/bun-nolo/commit/61dc31686e6ca982123bf53291d5f4b5822abb38))
* **agent-runtime:** 多步任务开工时先声明终点与不做的事 ([3b56481](https://github.com/nolotus/bun-nolo/commit/3b5648111be6f3f561770131e0ce967a3fa65de6))
* **agent-runtime:** 失败原因须落到机制与定位证据 ([9222021](https://github.com/nolotus/bun-nolo/commit/922202150d6a44fccf9030f4c6acd4aff972c055))
* **agent-runtime:** 改动可见界面时交付须附实际渲染截图 ([4f37743](https://github.com/nolotus/bun-nolo/commit/4f377430f10f5498dd5504d7c56a3c7c61011bce))
* **agent:** add advisory dispatch selection and context facts ([89e3720](https://github.com/nolotus/bun-nolo/commit/89e372071be8017a88e65a590baa324ac2f50bab))
* **agent:** select by domain complexity and observed dispatch speed ([2fe523a](https://github.com/nolotus/bun-nolo/commit/2fe523ac3c6fc9457fc013d7fe2a3547ce15f136))
* **ai:** auto-review 收尾把清理写成流程内步骤 ([2e60d85](https://github.com/nolotus/bun-nolo/commit/2e60d854776e925027518dcd026c12a98891f480))
* **ai:** Kimi/MiniMax 收敛到 fireworks 通道并带上目录价 ([2fea93c](https://github.com/nolotus/bun-nolo/commit/2fea93c0d15d1963ae42cafc3cfc3bde76e793ab))
* **ai:** secret-request 工具与 TUI 掩码输入面板 ([ec23888](https://github.com/nolotus/bun-nolo/commit/ec238885354aa1e157cdb0fc91187b864901f18a))
* **ai:** unify platform-first summary routing and cancellation ([2ca9521](https://github.com/nolotus/bun-nolo/commit/2ca95212d6921c133e2155958c0635e6f9d368df))
* **app:** present apps as a preview-first gallery ([c3bd551](https://github.com/nolotus/bun-nolo/commit/c3bd551222ddb859cef7ee2294e7a9d96a8e56ba))
* **auth:** 建对话归属登记表（写入侧，暂不做任何校验） ([9b6cdb1](https://github.com/nolotus/bun-nolo/commit/9b6cdb150ef2adc16dab56190b69c09c789c9f96))
* **auto-review:** bind account authorization and review decisions to task evidence ([423468f](https://github.com/nolotus/bun-nolo/commit/423468fa07a2f36a3a379ee8d5defedd002ec9f8))
* **auto-review:** continue admitted local tasks through review and integration ([07b9a9c](https://github.com/nolotus/bun-nolo/commit/07b9a9cf7a3a50ae493474ecb4e088b7892fd4ad))
* **chat:** add settings toggles for new-file diff and tree output ([ae789e9](https://github.com/nolotus/bun-nolo/commit/ae789e9e65160ce50787f6d8608f774490146702))
* **chat:** agent 切换列表区分来源层并标注平台积分计费 ([cd20d41](https://github.com/nolotus/bun-nolo/commit/cd20d41cde6cb1d1557273c59039f59ecee70194))
* **chat:** persist queued user messages and admit ordered turn batches ([887e7e5](https://github.com/nolotus/bun-nolo/commit/887e7e52b4cbd00aaf9e46cf135d550eaf35f4f2))
* **chat:** restore agent-first dialog hierarchy and relation navigation ([fea8c52](https://github.com/nolotus/bun-nolo/commit/fea8c52577383d92ad1b77928f63e6f9b993ff0c))
* **ci:** resume deployment observation by job and candidate ([5378c8e](https://github.com/nolotus/bun-nolo/commit/5378c8eeb110e004fcab2560879df14e5d6ace13))
* **cli:** fence local writer claims and recover ungranted launches ([0720921](https://github.com/nolotus/bun-nolo/commit/072092113df021f5594ef17460bc0a91c6eb5866))
* **context:** make workflow guidance optional and trim resident instructions ([4f2cf42](https://github.com/nolotus/bun-nolo/commit/4f2cf429530f369e57f6a682b3f445ad06a7dd41))
* **desktop:** 桌面 action gate 通道与凭据输入面板 ([5095cbd](https://github.com/nolotus/bun-nolo/commit/5095cbd02726d3183f01813fc8a9d4ac950ba9bd))
* **dispatch:** require reasons for cross-tier agent selection ([9b7268d](https://github.com/nolotus/bun-nolo/commit/9b7268d4b7a78cc06fe6f1366271f22ef6a988bb))
* **dispatch:** surface previous run evidence on continue ([f61d904](https://github.com/nolotus/bun-nolo/commit/f61d9043a9a529303b6c1d4ce418b195a15e2321))
* **growth:** report registration countries and language preferences ([14d3f3f](https://github.com/nolotus/bun-nolo/commit/14d3f3fdb0d8b127162d0c4799cda42a7273e670))
* **i18n:** support German and Spanish web workflows ([197d32d](https://github.com/nolotus/bun-nolo/commit/197d32d5d5c5f6e714af7d81474b5b65ea7ccda6))
* **ollama-cloud:** default the preset to the Responses line ([5a21d34](https://github.com/nolotus/bun-nolo/commit/5a21d342b7290d95ddf06e57dbb82c75573cbeec))
* **ollama-cloud:** refresh preset models to live upstream ids ([8dd59fc](https://github.com/nolotus/bun-nolo/commit/8dd59fcec2f7174c61eacac0701d807e286b4444))
* **ollama-cloud:** resolve subscription key from deployment env for hosted runs ([6367e2f](https://github.com/nolotus/bun-nolo/commit/6367e2fe457def9bcd0b50145a504b17a85c2f43))
* **runtime:** audit selected summary and actual request provenance ([bb3f451](https://github.com/nolotus/bun-nolo/commit/bb3f451468ac433043fc116b584928806f8c3c1d))
* **seo:** 未匹配路径返回真 404，私有与对象 key 页 noindex，补齐 terms/privacy 与 sitemap ([7909a63](https://github.com/nolotus/bun-nolo/commit/7909a63d51f6f434a407451371c9fe628785cbca))
* **server:** web chat 的凭据请求面板通道 ([8e1bcbf](https://github.com/nolotus/bun-nolo/commit/8e1bcbf7bdf9ae1269fa2c4d1b35e73e49ed4c62))
* **server:** 平台计费 fail-closed 闸门与路由熔断 ([c3d7072](https://github.com/nolotus/bun-nolo/commit/c3d7072a8a794a07a80250d3f381c7b05489eaa8))
* **sidebar:** organize work content into space workspaces ([a95f382](https://github.com/nolotus/bun-nolo/commit/a95f38298abf6af0091463987840449da1d22ec5))
* **skills:** 新增 stock-quotes 平台推荐 skill ([d738132](https://github.com/nolotus/bun-nolo/commit/d7381320fbe11f05078df7637240b6f7989c9f4a))
* **space:** add device-local workspace folder per space ([0927e4e](https://github.com/nolotus/bun-nolo/commit/0927e4e79b5de17cae9827291e9a65bee642f146))
* **space:** simplify sidebar actions and move content browser ([45492ca](https://github.com/nolotus/bun-nolo/commit/45492ca9cc1ec3ac7cd877803e4955ab2ebc94be))
* **tui:** select learn review by signed-in user identity ([218c484](https://github.com/nolotus/bun-nolo/commit/218c484b54d087a7a96f15a3092061e10162ab44))
* **ui:** Rail 导航顺序改为 主页→探索→收藏 并给动作区分组 ([b6571b7](https://github.com/nolotus/bun-nolo/commit/b6571b7ebbf0c84eee20647b36eaac2d2577a537))

### Bug Fixes

* **agent-runtime:** align browser consent verdict types ([f7c9959](https://github.com/nolotus/bun-nolo/commit/f7c995947e10bd8f62fe647ad0e599011df01d2b))
* **agent-runtime:** align shell output retrieval guidance with lifecycle ([0b76b74](https://github.com/nolotus/bun-nolo/commit/0b76b742593b6bc7d1eb431350277c832b41a55d))
* **agent-runtime:** count summary truncation newline in byte budget ([a7cd979](https://github.com/nolotus/bun-nolo/commit/a7cd9793b4786c71180926c6a583f026ef113e00))
* **agent-runtime:** disclose missing budget wrap-up conclusions ([c5663a4](https://github.com/nolotus/bun-nolo/commit/c5663a42f0c80b4326c52d3ffbb60fc2711cc3b2))
* **agent-runtime:** enforce worktree isolation across prompt assembly ([96aa8de](https://github.com/nolotus/bun-nolo/commit/96aa8de8aa53ffe68fb7fa2a72ca18431aec095a))
* **agent-runtime:** readFile 非法 lines 参数的提示前置到内容首行 ([f2768df](https://github.com/nolotus/bun-nolo/commit/f2768df0b7842aea48028ce153b7f1a8c00546d9))
* **agent-runtime:** rescue history-budget refusals with forced compaction ([bd6e4e9](https://github.com/nolotus/bun-nolo/commit/bd6e4e9f502bd7872d36b0e1c89f141a62de837e))
* **agent-runtime:** taskLogs 空页给出反轮询提示 ([6705dcd](https://github.com/nolotus/bun-nolo/commit/6705dcd8e6ae70497052f6b9ecc3b84dcf295baf))
* **agent-runtime:** 小预算截断不再返回原文静默前缀 ([9892b41](https://github.com/nolotus/bun-nolo/commit/9892b4193eaaeb7fe328bef6fb720aed5b9d9313))
* **agent-runtime:** 溢出提示改为按范围读，并修正提示字符数 ([a599870](https://github.com/nolotus/bun-nolo/commit/a599870c5dbcf4bf3c97d93d46e086934143ed3a))
* **agent-runtime:** 非命令类工具解包凭据需一次宿主确认 ([0decb27](https://github.com/nolotus/bun-nolo/commit/0decb27a7017897004d305b1eec078f8aa62aaec))
* **agent:** clarify evidence-led asynchronous ownership ([800d6fd](https://github.com/nolotus/bun-nolo/commit/800d6fdb461bab5015146b7b20cd3723f31b86c1))
* **agent:** classify authentication and balance failures before retry ([b665ac3](https://github.com/nolotus/bun-nolo/commit/b665ac31c2e9f25dea7bf83e25f1c291bc55cc9b))
* **agent:** explain dispatch tiers and distinguish fresh run context ([65f721a](https://github.com/nolotus/bun-nolo/commit/65f721add1a0cbd19423b358fc32cb6ee92f1e9e))
* **agent:** reserve web dispatch before asynchronous creation ([c059a56](https://github.com/nolotus/bun-nolo/commit/c059a56beb61751c9cd4bfb77569eaecfd4f6a43))
* **agent:** stop duplicating subagent start receipts already shown in the fixed run area ([ee144f0](https://github.com/nolotus/bun-nolo/commit/ee144f0737413f714a97e32f0b98147850e2a310))
* **agent:** 普通 review 不再以 typed review / 任务启动为前置 ([b4fa8a8](https://github.com/nolotus/bun-nolo/commit/b4fa8a85d461f02de6fd3038eb08ea6d2e428c73))
* **ai:** reconcile scoped auto-review commit authorization ([6e7d1f9](https://github.com/nolotus/bun-nolo/commit/6e7d1f98b048ff00ca4e3602a4eb88c24f1634e5))
* **ai:** replace artificial task caps with recursive decomposition ([4a2fa7b](https://github.com/nolotus/bun-nolo/commit/4a2fa7b83759765b74fda82eaba0c8411480e23d))
* **ai:** resolve space-separated display names in context window lookup ([0cf7735](https://github.com/nolotus/bun-nolo/commit/0cf77355922fd46eca807ac1610f9f540e8b693d))
* **ai:** secretRequestTool 去掉 node:crypto 静态依赖（web bundle 门） ([7a19fdc](https://github.com/nolotus/bun-nolo/commit/7a19fdcdebde3cf4e1fb79c757b61d4cc98c19dd))
* **ai:** stop matching the "ollama" provider name as a llama model ([9143a06](https://github.com/nolotus/bun-nolo/commit/9143a0666d53efe41576325781adc7acac819047))
* **app:** preserve deployment origins and discover hosted app details ([45117a0](https://github.com/nolotus/bun-nolo/commit/45117a05ea3abf0946a940e4b9cbd189887987aa))
* **auth:** atomically persist signup account and IP quota ([3117844](https://github.com/nolotus/bun-nolo/commit/311784472e87a5c60793120f8d0d00c5650b4be4))
* **auth:** check token rotation capability before session revocation ([e2448f9](https://github.com/nolotus/bun-nolo/commit/e2448f985ea86cf94e1623393c378d3423a13321))
* **auth:** dialog 消息 key 属主解析改为结构识别 ([3750727](https://github.com/nolotus/bun-nolo/commit/3750727108769b6c25ed54386917f7855cca1730))
* **auth:** isolate session revocation proofs from login tokens ([fe17a5e](https://github.com/nolotus/bun-nolo/commit/fe17a5e0d3ae9b0e09ca7bbc0fe0394daa1a54dc))
* **auth:** RequireSignedIn 改读 AccountSessionCore，修复门禁在 local/测试下完全失效 ([3c3f718](https://github.com/nolotus/bun-nolo/commit/3c3f7189da2cf91855112256cb808a95ce357190))
* **auto-review:** surface conditional account authorization in local prompts ([462bee8](https://github.com/nolotus/bun-nolo/commit/462bee8c8652684c999bcf7c7ff454cdab494444))
* **browser:** route approval through conversation without browser popups ([91ff23c](https://github.com/nolotus/bun-nolo/commit/91ff23cc5eb96c2bcb082d17005ed0acb472dd24))
* **chat:** arbitrate synced user batches through authority receipts ([c2ebfdf](https://github.com/nolotus/bun-nolo/commit/c2ebfdfc9cfa1316712bc1c13d976c1800df0d83))
* **chat:** bound message image previews without cropping ([494529a](https://github.com/nolotus/bun-nolo/commit/494529a2001e6372292770ab70ef65b804800624))
* **chat:** handle missing attachment jobs and type task expiry evidence ([0aa9c73](https://github.com/nolotus/bun-nolo/commit/0aa9c73f45db6c831fea7c13ca5e8cb5e162e6ec))
* **chat:** narrow shared dialog row pin and origin fields ([dcb6157](https://github.com/nolotus/bun-nolo/commit/dcb61578341ff85f568ba984a46872022a9f000a))
* **chat:** open new dialog after deleting current conversation ([b3e7aa4](https://github.com/nolotus/bun-nolo/commit/b3e7aa484ed3e376cccafc14ce33f84ae69c31ad))
* **chat:** preserve category management in unified space navigation ([e0ddef8](https://github.com/nolotus/bun-nolo/commit/e0ddef8c379c0e812cd8877a9d00908758577f73))
* **chat:** restore flat space item actions and pinned ordering ([b0caeb7](https://github.com/nolotus/bun-nolo/commit/b0caeb7afc2dee1e0a5229fd4e3d887800cf32aa))
* **chat:** suppress stopped-turn recovery and resolve text references ([857c25c](https://github.com/nolotus/bun-nolo/commit/857c25c56221b68707108035b2cac5433de2aabb))
* **chat:** unify background completion notices across clients ([d6b071c](https://github.com/nolotus/bun-nolo/commit/d6b071c6a54bb739f3c259d9db23b097a07ecc89))
* **chat:** use cursor progress to finish sidebar dialog paging ([9ca39de](https://github.com/nolotus/bun-nolo/commit/9ca39de241aea31e276ab63a6ae955a9cddc755d))
* **chat:** 上下文面板按通道解析窗口（透传 apiKeyRef） ([c29aa4f](https://github.com/nolotus/bun-nolo/commit/c29aa4fbfdc93edb9acd75d48304d27e7a91294f))
* **ci:** query the active control host by default ([d3b83b3](https://github.com/nolotus/bun-nolo/commit/d3b83b366270cce16bb976613cbd0dc31e27e35f))
* **cli:** allow independent writers in the same directory ([3d615f8](https://github.com/nolotus/bun-nolo/commit/3d615f8090ed424ce96fab2028fa059d8f783c76))
* **cli:** ask_user 面板支持滚轮回看，并收紧窄屏布局 ([8e37389](https://github.com/nolotus/bun-nolo/commit/8e37389bf02974f57b9297e72fd3ed9b78059d88))
* **cli:** bind executable task admission to host authority ([aacff4c](https://github.com/nolotus/bun-nolo/commit/aacff4c6009d782f3e3ad9854d85bffa73d667a4))
* **cli:** classify continuation history integrity failures accurately ([be0883a](https://github.com/nolotus/bun-nolo/commit/be0883a136c80c351ab9fa3ebd842a86a666477f))
* **cli:** compact background wake notices when resuming dialogs ([3978cf3](https://github.com/nolotus/bun-nolo/commit/3978cf3c97506265075410fdc68f11145595855d))
* **cli:** compact legacy CI status before SSH transport ([be8183a](https://github.com/nolotus/bun-nolo/commit/be8183af64598a805add0e9612e9ab96a90f2ab3))
* **cli:** consume queued messages together at safe model boundaries ([8aadae9](https://github.com/nolotus/bun-nolo/commit/8aadae9144fdbdc5e9873ac69eecc38a95a600ab))
* **cli:** consume queued messages together at safe model boundaries ([d8bc6a2](https://github.com/nolotus/bun-nolo/commit/d8bc6a2c38cc9c8bd6bf2ba6556e0e142b3b0e10))
* **cli:** deferred identity 断言去掉「测试进程启动 <5 分钟」的隐含假设 ([c7bd609](https://github.com/nolotus/bun-nolo/commit/c7bd609d8727db7af0769e0140fb4fa4465ebbba))
* **cli:** drain owned dialog sync before command exit ([60148d7](https://github.com/nolotus/bun-nolo/commit/60148d79bc7c5dae5cb414f04cbc72e306a7aa03))
* **cli:** keep review verdict evaluation inside publishable package ([ab5faa6](https://github.com/nolotus/bun-nolo/commit/ab5faa6742306fd2be49b2cf70b89ad2f4124202))
* **cli:** keep unresolved credential identity unknown ([131f548](https://github.com/nolotus/bun-nolo/commit/131f54848140658d037324a628c318306405b333))
* **cli:** make queued batch identity and completion explicit ([76e26c4](https://github.com/nolotus/bun-nolo/commit/76e26c4e860fcac26697dab022b7c460faf2b16a))
* **cli:** preserve dialog continuity and authoritative tokens on coverage refusal ([610c636](https://github.com/nolotus/bun-nolo/commit/610c636efc108b7588acdeb2fd8b4a7e1309113e))
* **cli:** preserve sharp native dependencies in published bundles ([d089203](https://github.com/nolotus/bun-nolo/commit/d0892038501f05523aa00c9260f16d7cd39dbc2d))
* **cli:** preserve terminal result shape for audit-only usage ([10b8072](https://github.com/nolotus/bun-nolo/commit/10b8072312abc88e976cb7586662fdf53bb5c381))
* **cli:** prioritize reusable low-risk improvements in developer learn ([3f4f168](https://github.com/nolotus/bun-nolo/commit/3f4f1683f244fc73c7d6c5ecfaf1919cd8bb71c5))
* **cli:** publish complete run reports before terminal settlement ([7ceab10](https://github.com/nolotus/bun-nolo/commit/7ceab107be0764f5a0f503fcb025551210064810))
* **cli:** remove forced task admission from ordinary conversations ([44aa6dc](https://github.com/nolotus/bun-nolo/commit/44aa6dc1d8428a1ec73b2be7e7b1741916070d3f))
* **cli:** shorten context refusal hints to one readable line ([6768940](https://github.com/nolotus/bun-nolo/commit/6768940529ef46a3dfb11d36508b4ce4c9293df3))
* **cli:** show elapsed time for the current activity phase ([e3efaf3](https://github.com/nolotus/bun-nolo/commit/e3efaf366280367764e30d0779ebb48506202b77))
* **cli:** show elapsed time for the current activity phase ([74bfc9e](https://github.com/nolotus/bun-nolo/commit/74bfc9e6931ef0a961cc59fb3a269e1a278bf481))
* **cli:** stop blaming credentials for queue-receipt and sync failures ([3ce8a42](https://github.com/nolotus/bun-nolo/commit/3ce8a427ed941335298a26657ba0dad2cc8d7d26))
* **cli:** TUI 工具调用组折叠为单行摘要 ([9151bc5](https://github.com/nolotus/bun-nolo/commit/9151bc5ff65e2f2677c72d1559b15cff1250c117))
* **cli:** validate scoped task workspace before provider execution ([bc10077](https://github.com/nolotus/bun-nolo/commit/bc100772ff1780bc5d420126c89176dd4cc8de87))
* **cli:** 同步标记只在远端赢下 LWW 时才写，避免假收敛 ([5dc5169](https://github.com/nolotus/bun-nolo/commit/5dc51693226f835dc9184d7e44ec9426dca37b88))
* **cli:** 收藏时间戳用本机真值，删掉读不存在字段的死代码 ([785d4cd](https://github.com/nolotus/bun-nolo/commit/785d4cdbf544b2260b4e85cf53cdda1c966880df))
* **cli:** 放宽账号 settings 同步的单次读预算到 3000ms ([fc9ffa4](https://github.com/nolotus/bun-nolo/commit/fc9ffa46181cc9a0a4278780320af84ba98e76a8))
* **cli:** 本地 settings 副本按同步标记刷新，不再永久压制服务器真值 ([e00f2d9](https://github.com/nolotus/bun-nolo/commit/e00f2d91561721c99bdf9c4c4156f68e538ee977))
* **cli:** 消掉 cli 包全部 typecheck 错误（-8） ([feda527](https://github.com/nolotus/bun-nolo/commit/feda527f83ce7c84aadec39616457203b4a03f62))
* **cli:** 用 🤖 取代 listAgents 标题里的类型词 ([49a9a87](https://github.com/nolotus/bun-nolo/commit/49a9a875669ffd22f289738780804dfdc86447b0))
* **compaction:** defer automatic summaries and bound recent history ([b107992](https://github.com/nolotus/bun-nolo/commit/b107992027f967e96cd48b372079b1cb2cfdafac))
* **compaction:** rescue oversized summary input instead of permanent no-budget ([02c5132](https://github.com/nolotus/bun-nolo/commit/02c51325555c3b49a5b8a088d9110baa9e341029))
* **compaction:** unify summary deadlines and preserve failure causes ([c630a23](https://github.com/nolotus/bun-nolo/commit/c630a23b760575e4587ac0cbeba04fdc510f0414))
* **context:** avoid full dispatch guidance for explicit prohibitions ([90acacd](https://github.com/nolotus/bun-nolo/commit/90acacd30f2ec55c9ae1392cb992b44fb8f95f48))
* **context:** explain pre-send context refusals per reason ([b149e3d](https://github.com/nolotus/bun-nolo/commit/b149e3d2fffd78ed923d08b9526b2b068fe94f53))
* **context:** preserve optional summary usage without invalid RawUsage ([07d69e5](https://github.com/nolotus/bun-nolo/commit/07d69e5087063de1e0ed911c0c18a61a0f81e33a))
* **context:** retain later-sentence commands in AGENTS index ([4f2ead4](https://github.com/nolotus/bun-nolo/commit/4f2ead49fbbd112672dbfb37da8abde7954a9ed3))
* **context:** retry summary requests while the channel is busy ([e56bf57](https://github.com/nolotus/bun-nolo/commit/e56bf57588d90de03f8fc0cd7062111fb0b8b398))
* **context:** unify summary truncation checks and safe diagnostics ([5e8b793](https://github.com/nolotus/bun-nolo/commit/5e8b79304c1110b45f0557a23ed57aefd9e0f44e))
* **database:** authorize space membership and existing space writes ([892e990](https://github.com/nolotus/bun-nolo/commit/892e990da71a9271847f6bd71e8870b7af1a73d1))
* **database:** distinguish locked mutation inputs and restore fixture state ([77dc738](https://github.com/nolotus/bun-nolo/commit/77dc738fd760aafc63ea06e0a0930c1cd1c581fa))
* **database:** protect page drafts and preserve full-record cache baselines ([dd681ab](https://github.com/nolotus/bun-nolo/commit/dd681ab9c01a8fa864428a2032b5ab3b4dc5b1d6))
* **database:** type protected mutation boundaries and guard atomic writes ([86f6d03](https://github.com/nolotus/bun-nolo/commit/86f6d0382c1ddbba59920872416a3e924d2c935b))
* **deps:** 显式声明 postcss 与 nanoid，修复 Instabox 找不到依赖 ([8ac222c](https://github.com/nolotus/bun-nolo/commit/8ac222cfe834a8759e544660aa1ba0d129c1f599))
* **desktop:** complete browser account authorization without restart ([4aef775](https://github.com/nolotus/bun-nolo/commit/4aef775d293c2d5693a9c1910fcd5fcfd6d40883))
* **desktop:** merge rail notifications into avatar and retain update progress ([8264424](https://github.com/nolotus/bun-nolo/commit/82644246e8e351f799969e834ebcebcc43f85f5e))
* **desktop:** probe native folder picker capabilities safely ([ae4f712](https://github.com/nolotus/bun-nolo/commit/ae4f712b68315e0bfac7734b9de835007fe9fbac))
* **desktop:** remove content header history controls ([5a94be4](https://github.com/nolotus/bun-nolo/commit/5a94be40cc4fa1a018cd1d20f720cb4628ef28e7))
* **desktop:** 账号 settings 读取按 TTL 收敛到服务器 ([1b7d923](https://github.com/nolotus/bun-nolo/commit/1b7d92306c76829a9460642b975388ba55c08c9d))
* **dialog:** share UUID and ULID identity parsing across read and summary paths ([4a12053](https://github.com/nolotus/bun-nolo/commit/4a12053bd208ea719c8d1baa1f0f67c435ca009b))
* **i18n:** localize DB-IP attribution in CJK growth reports ([76678ac](https://github.com/nolotus/bun-nolo/commit/76678acdee3132f42d0e5009d99d45bfe546e58b))
* **openai:** narrow streamed response objects and usage snapshots ([0b6fa4a](https://github.com/nolotus/bun-nolo/commit/0b6fa4a1f98372b6a8462e13ffaa4bebf227416a))
* **quick-chat:** 输入框高度改由 field-sizing 自量 + wrapper 过渡 ([ebcd8de](https://github.com/nolotus/bun-nolo/commit/ebcd8defb1189688a9c7ee1ac6aa0c1f79154e02))
* **render:** contentKeyType 识别 app- 前缀，App 页暂不出重复动作入口 ([a5eff6f](https://github.com/nolotus/bun-nolo/commit/a5eff6f1f796e242bce1267346cd497974d4f259))
* **review:** derive machine decisions from structured findings ([645425a](https://github.com/nolotus/bun-nolo/commit/645425ad07df6b6a23a56980f2efc6f1c9ecc355))
* **runtime:** admit current requests through one compaction boundary ([cc4e547](https://github.com/nolotus/bun-nolo/commit/cc4e547813218ee02df0c6ee71b6e73b9398238f))
* **runtime:** avoid replaying failed automatic summaries ([2c0f34c](https://github.com/nolotus/bun-nolo/commit/2c0f34c39115e5259ddba06b0e4f3773f2467cc3))
* **runtime:** block requests that silently discard context history ([a440989](https://github.com/nolotus/bun-nolo/commit/a4409895b7657ae07fd8add0a3cdf2f82040391a))
* **runtime:** compact OpenDesign history by input item budget ([6be5609](https://github.com/nolotus/bun-nolo/commit/6be5609c584be550220710bca37769036a011bee))
* **runtime:** intercept leaked tool protocol in responses text ([6fc43eb](https://github.com/nolotus/bun-nolo/commit/6fc43eb32be4bab9fbba0fe798eb607265adffe6))
* **runtime:** intercept leaked tool protocol in responses text ([3be51c6](https://github.com/nolotus/bun-nolo/commit/3be51c6e71cf3f355905d60fb22346f9675b5bbf))
* **runtime:** isolate summaries without bypassing configured fallback ([2128827](https://github.com/nolotus/bun-nolo/commit/2128827dff5992a09433c5b419acdbd1cfb3add7))
* **runtime:** preserve subagent final replies before terminal settlement ([76a363e](https://github.com/nolotus/bun-nolo/commit/76a363e222cd02c98ce422de5b4085e7680e6c4e))
* **runtime:** remove subtask tool-count and wall-clock cutoffs ([90a28ce](https://github.com/nolotus/bun-nolo/commit/90a28ce7d654e72a10f6503c66fdfc4f62ddb512))
* **runtime:** report initial summary provenance and align safety contracts ([8751ce4](https://github.com/nolotus/bun-nolo/commit/8751ce40f599c84e2d80ffe6fa6e3c2f3b0eb4f4))
* **runtime:** safely batch read tools and cancel abandoned siblings ([3ca2916](https://github.com/nolotus/bun-nolo/commit/3ca29168fd86ae79279a2fe593d588eb4c69f458))
* **runtime:** verify credential execution process-group teardown ([8a951f7](https://github.com/nolotus/bun-nolo/commit/8a951f7a85cb5e98b7a31b780ad28bd8a13b6501))
* **search:** preserve exclusions when falling back from ripgrep ([8ede584](https://github.com/nolotus/bun-nolo/commit/8ede58457d39041320781951d1842ebd1f5e7168))
* **server:** owner-required 准入不再强制 origin 设备在线 ([5cb32c2](https://github.com/nolotus/bun-nolo/commit/5cb32c21c2a31a43a99da2d6d4156ff7ca953774))
* **skills:** 非法 agent skill 档位不再被静默丢弃 ([5fc6dd5](https://github.com/nolotus/bun-nolo/commit/5fc6dd5fbe05c57ca8663765ab49088d50c76f64))
* **space:** synchronize moves and separate sidebar ownership permissions ([b9b6c86](https://github.com/nolotus/bun-nolo/commit/b9b6c866e8d72538f720164148fbc3b50a8cdd9c))
* **token:** 平台计费目标算不出价时回落到 agent 身份 ([af9591b](https://github.com/nolotus/bun-nolo/commit/af9591b167cc3e5e6808584f8849b09a04421a9c))
* **tui:** EA=A 宽度改按 Unicode EA 表判定，wide 终端退化为 ascii 框线 ([7973cd8](https://github.com/nolotus/bun-nolo/commit/7973cd823efce02d9c558fd58a992f8e80f3727d)), closes [microsoft/terminal#19864](https://github.com/microsoft/terminal/issues/19864)
* **tui:** preserve dialog queue identity and reliable completion wakes ([34f1925](https://github.com/nolotus/bun-nolo/commit/34f1925876f7393d9f13ecf377560fb09b5bab29))
* **tui:** preserve reserved dialog identity on fresh turns ([3191540](https://github.com/nolotus/bun-nolo/commit/3191540273aa9e6209fe24f1620c781995ad2bd9))
* **tui:** preserve terminal events using actual adapter save receipts ([542b791](https://github.com/nolotus/bun-nolo/commit/542b7915dfd78e412afc56a01d0c42b05ba8b2fd))
* **tui:** show queued user injections in conversation history ([5a0497c](https://github.com/nolotus/bun-nolo/commit/5a0497c4bb071975b132a58cbf1cc3f0231fc2dd))
* **tui:** stop active turns without queuing stop commands ([69420e4](https://github.com/nolotus/bun-nolo/commit/69420e42946ac8e68015ea9ff696d8bcb36ccdfc))
* **tui:** use robot markers for agent run identities ([e23e972](https://github.com/nolotus/bun-nolo/commit/e23e9728e2be66664871db30d7309aeff0c6558a))
* **tui:** 审批卡宽度统一走共享 displayWidth，emoji 不再撑破边框 ([b9e3049](https://github.com/nolotus/bun-nolo/commit/b9e3049dbd85d416294491b903b902d52efef5b2))
* **tui:** 确认弹窗命令截断统一走共享 displayWidth ([cd13b89](https://github.com/nolotus/bun-nolo/commit/cd13b893034d560a2758f0db390e592b30e013c6))
* **typecheck:** bound resource admission and retain workload locks ([b9422a6](https://github.com/nolotus/bun-nolo/commit/b9422a680ce4446ddbe5ba7d2cef9b35c886e840))
* **types:** Agent.updatedAt 改为 number | string，去掉测试里的撒谎 cast ([6463436](https://github.com/nolotus/bun-nolo/commit/64634367d8f57a2646c588087472fa4d19255286))
* **types:** align dialog ownership and desktop session capabilities ([2d571be](https://github.com/nolotus/bun-nolo/commit/2d571be11d1f309f4ebf08d8b0d80b4588958f48))
* **types:** 修最后 5 条 agent-runtime 类型错（17 → 12） ([2834835](https://github.com/nolotus/bun-nolo/commit/2834835b03e0ff400dab1f15a9afadeeee1e272d))
* **types:** 修掉 88 条 typecheck 错误中的 9 条根因 ([c27b841](https://github.com/nolotus/bun-nolo/commit/c27b84174a97d118fdc9997ddfe9fdd22a30d316))
* **types:** 消掉 agent-runtime 测试文件的 38 条 typecheck 错误 ([6387faf](https://github.com/nolotus/bun-nolo/commit/6387fafaa4002689032548a3722e2b183873338d))
* **types:** 消掉 ai / chat 包全部 typecheck 错误（-53） ([7870759](https://github.com/nolotus/bun-nolo/commit/7870759620043d8ff852e5cba3ea8784f546c27d))
* **ui:** 侧边栏开关动画改顺滑曲线并修好 reduced-motion 失效 ([7142862](https://github.com/nolotus/bun-nolo/commit/7142862aa265361bff3a0d7a7b58e9a144fd1fed))
* **web:** resolve missing symbols and duplicate button title ([38176c3](https://github.com/nolotus/bun-nolo/commit/38176c33fb974b9d32cea5b006b3fbf50d88a80c))

### Performance Improvements

* **runtime:** compact machine observations in run result reads ([876e5c0](https://github.com/nolotus/bun-nolo/commit/876e5c04f4e54568c85a5adf7647a5fd699a3a37))


## 0.213.0 (2026-11-04)

### Features

* **agent-runtime:** 仓库 AGENTS.md 改为按需加载以降低首轮上下文 ([3e34769](https://github.com/nolotus/bun-nolo/commit/3e34769b005481b10d5c738844fdce28dcf1d19d))
* **agent-runtime:** 精简回复行为准则并让已授权工作持续推进 ([c23b03e](https://github.com/nolotus/bun-nolo/commit/c23b03e4c2edd37abfd2904f5ceb73c007687f20))
* **ai:** Codex OAuth 窗口改按凭证读上游目录，静态 pin 降级为兜底 ([1f6e6d9](https://github.com/nolotus/bun-nolo/commit/1f6e6d93ff4250a50646b0ef46fed51d7201d3d5))
* **cli:** nolo usage rebuild，从明细重建日聚合统计 ([fbf9b73](https://github.com/nolotus/bun-nolo/commit/fbf9b734d98263e90b6eca89618bba84b9f10ce2))
* **cli:** 新增 nolo usage，并修复日统计丢失缓存与 agent 维度 ([813c4d3](https://github.com/nolotus/bun-nolo/commit/813c4d39a84b64d609d6ff46689b9e214108c5dd))
* **credential:** 支持粘贴凭据直接建 agent 并接入系统安全存储 ([7212371](https://github.com/nolotus/bun-nolo/commit/72123714379e079fb8aadfde2185768a660ae9f2))
* **music:** 本地音乐源与多源抽象接线 ([47247e2](https://github.com/nolotus/bun-nolo/commit/47247e22be47d9f430a066a2b43eaa175f990832))
* **release:** alpha版本与二进制发布前执行变更测试门 ([ed2a0fc](https://github.com/nolotus/bun-nolo/commit/ed2a0fce3d23dc48c444be5da31594278134bca5))
* **runtime:** allow callers to forbid Instabox deletion ([e07a898](https://github.com/nolotus/bun-nolo/commit/e07a898d491769a8dbfaaa0d0b23a2c96ebbd6af))
* **runtime:** integrate confirmed stop with forbidden deletion ([deee46d](https://github.com/nolotus/bun-nolo/commit/deee46d6a0602cdc9722e49c9f48fef2b608f379))
* **runtime:** persist Instabox create intent and restore stop-only leases ([9dda66f](https://github.com/nolotus/bun-nolo/commit/9dda66f3c37a8ae31fbb14562a10a103e37fa531))
* **runtime:** upload lease-bound files using verified Instabox grants ([a843916](https://github.com/nolotus/bun-nolo/commit/a84391623b7b995b530283336e219547480da99d))
* **web:** 侧边栏 Agent 行按未读对话点亮红点 ([aa39550](https://github.com/nolotus/bun-nolo/commit/aa39550f66a25ddd89a824f1b3f2ec794da8940f))

### Bug Fixes

* **agent-availability:** pre-push 门拦下的三处回归（写放大 / 提示词预算 / 旧契约） ([274be42](https://github.com/nolotus/bun-nolo/commit/274be423f6f3c2c78a1848d8dab1f4b27fb0591f))
* **agent-availability:** 额度冷却不再否决派发，降级为参考信息 ([66b73dd](https://github.com/nolotus/bun-nolo/commit/66b73dd8e387d6e011b27200f3625f96cb0f9520))
* **agent-runtime:** allow bounded tool-free budget wrap-up ([7425fd0](https://github.com/nolotus/bun-nolo/commit/7425fd064227f8ed67a02c3ff10864d98ed0dae9))
* **agent-runtime:** preserve optional skill selectors in Responses ([1afab1a](https://github.com/nolotus/bun-nolo/commit/1afab1a601719ba3b1c660f7333abd62f4969412))
* **agent-runtime:** 恢复请教模式顾问档的既有文案契约 ([0fd27dd](https://github.com/nolotus/bun-nolo/commit/0fd27dde87898b3f92fe18a3d013c50817a53eca))
* **agent-runtime:** 降级后的工具轮在 Responses 线上重新带回 reasoning 占位 ([8d9be71](https://github.com/nolotus/bun-nolo/commit/8d9be71b59d5ef03e9093605470a7df01638f3cc))
* **agents:** 默认发现公开候选并限制匿名访问 ([8098262](https://github.com/nolotus/bun-nolo/commit/80982621409d0a4a657e74045861607e79413569))
* **ai:** honor auto-review authorization and recommend the skill ([c3fb164](https://github.com/nolotus/bun-nolo/commit/c3fb1640b3372fee4f40276f96bf744cb0f74442))
* **billing:** 审计复核交易缺失，消掉跨扫描误报 ([18afda3](https://github.com/nolotus/bun-nolo/commit/18afda3c08ab2b0b66242d21e9ef250f437265a2))
* **chat:** 简化侧栏时间列表并隔离本人历史分页来源 ([40c00b8](https://github.com/nolotus/bun-nolo/commit/40c00b808d7b233f9bfb3b682380f824c61ec9c5))
* **ci:** bound deployment status failures with a dedicated SSH budget ([c1bb080](https://github.com/nolotus/bun-nolo/commit/c1bb080f921c25a49a205911d5a8c8c891436aa1))
* **ci:** prepare Chromium with bounded fail-closed build admission ([325c9f0](https://github.com/nolotus/bun-nolo/commit/325c9f0beceb2a0f216fdb7f2c41865523aa793e))
* **ci:** query deployment status over shared SSH transport ([25aef80](https://github.com/nolotus/bun-nolo/commit/25aef8006fb4063a04629b57c4b2861fc4ed7e1a))
* **cli:** CLI 状态栏按 Codex OAuth 通道 pin 显示 gpt 家族窗口 ([fcac595](https://github.com/nolotus/bun-nolo/commit/fcac5959f3ba60cff7b29f2bc3983a9dab52bafb))
* **cli:** compact agent cards and show loaded skill names ([b21c4cd](https://github.com/nolotus/bun-nolo/commit/b21c4cde6d48c690d42e01bcbadf84a2f7a12324))
* **cli:** complete command descriptions and align agent start assertions ([ddddc0a](https://github.com/nolotus/bun-nolo/commit/ddddc0ae6cf720c37a2e1b7b648b1d9cbd520013))
* **cli:** preserve summary operation stage in timeout diagnostics ([68bcdcf](https://github.com/nolotus/bun-nolo/commit/68bcdcfed600cccf84a3b3aeb8ef21250e0ff2ab))
* **cli:** read completion results without redundant status queries ([f2a65c3](https://github.com/nolotus/bun-nolo/commit/f2a65c3d9b4f313efe7d4ac717d48071b0117333))
* **cli:** recover missing account skill settings ([2c5763e](https://github.com/nolotus/bun-nolo/commit/2c5763ee1606b444de87bf0ee0576fa45233b6b3))
* **cli:** restore explicitly recreated agents across tombstones ([39237e2](https://github.com/nolotus/bun-nolo/commit/39237e29d0d4d7ca882e469ab339b44852662b5e))
* **cli:** show coordination messages and host origin ([0fc6823](https://github.com/nolotus/bun-nolo/commit/0fc6823809839d3aba253f2b93bb578e7490b216))
* **cli:** 按任务因果深度限制后台完成自动续跑 ([64883ae](https://github.com/nolotus/bun-nolo/commit/64883aeb86a49694a1107ec594dbfbded25b61ec))
* **codex:** forward explicit low reasoning effort for summary calls ([a03932f](https://github.com/nolotus/bun-nolo/commit/a03932f20dc213454545c2c05eda7a00fb9971a4))
* **context:** bound full-range compaction and preserve critical history ([ae02009](https://github.com/nolotus/bun-nolo/commit/ae0200903e8cab6603547c6c862e89bcbd62baba))
* **credential:** 恢复既有可用性：读旧写新、会话内存回退、按来源收窄严格路径 ([a416603](https://github.com/nolotus/bun-nolo/commit/a416603bf2e96171c40919f176c84de8f7c3237c))
* **database:** 为共享对话历史增加有界自动恢复 ([4696e92](https://github.com/nolotus/bun-nolo/commit/4696e924ec825694012dc8589649432050d97bab))
* **dispatch:** 修复速度快照过期后不刷新且不完整样本被丢弃 ([9c4ff8f](https://github.com/nolotus/bun-nolo/commit/9c4ff8fe6e52b0d3c179216cd47a250e53e27a6d))
* **downloads:** 隔离 CLI 渠道并收紧流式代理边界 ([1db57e7](https://github.com/nolotus/bun-nolo/commit/1db57e780949414cc15f8dbed71dbc4ca41dbacb))
* **explore:** reuse shared modal for skill details ([f776bfe](https://github.com/nolotus/bun-nolo/commit/f776bfe67535772c11dc4c12806419ce237dbd87))
* **release:** 对齐 alpha 组件版本到已发布基线 ([15c5d30](https://github.com/nolotus/bun-nolo/commit/15c5d30917449705f1fe711277eb776939ba6dc1))
* **runtime:** enforce child budgets and preserve background command deadlines ([e8cc011](https://github.com/nolotus/bun-nolo/commit/e8cc0117476e6ee55e7b45bd25d5b78cd4fd6ee3))
* **runtime:** forward lifecycle stop confirmation settings to Docker backend ([8999980](https://github.com/nolotus/bun-nolo/commit/89999802e6fe31a8728eda37e6fd4c0b52a9f4aa))
* **runtime:** normalize Cursor permission decisions and release test types ([a300ed5](https://github.com/nolotus/bun-nolo/commit/a300ed54a2ee78a929aba69150fe01580d71e08c))
* **summary:** 摘要调用改用 tool-free provider 解析 ([b9bb45f](https://github.com/nolotus/bun-nolo/commit/b9bb45f58a44eb0686c6431b8deb2a9ad9e1f193))
* **tui:** keep background activity visible and wire task controls ([82c49d1](https://github.com/nolotus/bun-nolo/commit/82c49d16dabc44471c64d17a7e60716cc99b5b6a))
* **web:** netease 加解密模块加浏览器 stub，web bundle 恢复可构建 ([f3745da](https://github.com/nolotus/bun-nolo/commit/f3745da2959ce0087d30359819bdd79e033174ec))


## 0.212.0-alpha.1 (2026-11-03)

### Features

* **agent-runtime:** 仓库 AGENTS.md 改为按需加载以降低首轮上下文 ([3e34769](https://github.com/nolotus/bun-nolo/commit/3e34769b005481b10d5c738844fdce28dcf1d19d))
* **agent-runtime:** 精简回复行为准则并让已授权工作持续推进 ([c23b03e](https://github.com/nolotus/bun-nolo/commit/c23b03e4c2edd37abfd2904f5ceb73c007687f20))
* **cli:** nolo usage rebuild，从明细重建日聚合统计 ([fbf9b73](https://github.com/nolotus/bun-nolo/commit/fbf9b734d98263e90b6eca89618bba84b9f10ce2))
* **cli:** 新增 nolo usage，并修复日统计丢失缓存与 agent 维度 ([813c4d3](https://github.com/nolotus/bun-nolo/commit/813c4d39a84b64d609d6ff46689b9e214108c5dd))
* **credential:** 支持粘贴凭据直接建 agent 并接入系统安全存储 ([7212371](https://github.com/nolotus/bun-nolo/commit/72123714379e079fb8aadfde2185768a660ae9f2))
* **music:** 本地音乐源与多源抽象接线 ([47247e2](https://github.com/nolotus/bun-nolo/commit/47247e22be47d9f430a066a2b43eaa175f990832))
* **web:** 侧边栏 Agent 行按未读对话点亮红点 ([aa39550](https://github.com/nolotus/bun-nolo/commit/aa39550f66a25ddd89a824f1b3f2ec794da8940f))

### Bug Fixes

* **agent-runtime:** 恢复请教模式顾问档的既有文案契约 ([0fd27dd](https://github.com/nolotus/bun-nolo/commit/0fd27dde87898b3f92fe18a3d013c50817a53eca))
* **agent-runtime:** 降级后的工具轮在 Responses 线上重新带回 reasoning 占位 ([8d9be71](https://github.com/nolotus/bun-nolo/commit/8d9be71b59d5ef03e9093605470a7df01638f3cc))
* **billing:** 审计复核交易缺失，消掉跨扫描误报 ([18afda3](https://github.com/nolotus/bun-nolo/commit/18afda3c08ab2b0b66242d21e9ef250f437265a2))
* **credential:** 恢复既有可用性：读旧写新、会话内存回退、按来源收窄严格路径 ([a416603](https://github.com/nolotus/bun-nolo/commit/a416603bf2e96171c40919f176c84de8f7c3237c))
* **dispatch:** 修复速度快照过期后不刷新且不完整样本被丢弃 ([9c4ff8f](https://github.com/nolotus/bun-nolo/commit/9c4ff8fe6e52b0d3c179216cd47a250e53e27a6d))
* **downloads:** 隔离 CLI 渠道并收紧流式代理边界 ([1db57e7](https://github.com/nolotus/bun-nolo/commit/1db57e780949414cc15f8dbed71dbc4ca41dbacb))
* **release:** 对齐 alpha 组件版本到已发布基线 ([15c5d30](https://github.com/nolotus/bun-nolo/commit/15c5d30917449705f1fe711277eb776939ba6dc1))
* **web:** netease 加解密模块加浏览器 stub，web bundle 恢复可构建 ([f3745da](https://github.com/nolotus/bun-nolo/commit/f3745da2959ce0087d30359819bdd79e033174ec))


## 0.210.0-alpha.2 (2026-11-03)

### Bug Fixes

* **web:** netease 加解密模块加浏览器 stub，web bundle 恢复可构建 ([becb440](https://github.com/nolotus/bun-nolo/commit/becb440cdb90ee171ef9b85e73566de54489bd6b))


## 0.210.0-alpha.1 (2026-11-03)

### Features

* **desktop:** scope project-side creation to the active project and add optional project instructions ([fab1624](https://github.com/nolotus/bun-nolo/commit/fab16241f4b69dbf10631ed5243d6516e50d0d1d))
* **desktop:** 重构项目主页排版为极简流式布局与切视图默认选定 ([d229513](https://github.com/nolotus/bun-nolo/commit/d229513c288a04afc236dbaa30204cf7f299955a))

### Bug Fixes

* **desktop:** 修复项目作用域与上下文注入的四处缺陷（[#209](https://github.com/nolotus/bun-nolo/issues/209) 复审） ([a94c9a7](https://github.com/nolotus/bun-nolo/commit/a94c9a7820f6f99ce20da78ddf81518a58442dae))


## 0.209.0-alpha.1 (2026-11-03)

### Features

* **agent:** 新增「先验证，再下结论」系统固定块 ([d09af0d](https://github.com/nolotus/bun-nolo/commit/d09af0d23bf6736c6c0046a1b0435fa3e4f8c789))

### Bug Fixes

* **quota:** 四端额度显示收敛到同一窗口集合（剔过期 + 按模型族） ([2d3a0dc](https://github.com/nolotus/bun-nolo/commit/2d3a0dcbc6b2ba2647cfddb065e3f12741ddeafb))


## 0.208.0 (2026-11-03)

### Features

* **agent:** 创建表单信息层级、凭据状态显性化与高级项折叠 ([d3ae190](https://github.com/nolotus/bun-nolo/commit/d3ae190f49582959acaae635f38cd6fbacaa66de))


## 0.207.0 (2026-11-03)

### Features

* **agent:** provider 排序按实际使用率、停用 gemini 新建入口、默认值收敛 ([3578749](https://github.com/nolotus/bun-nolo/commit/3578749ef157fc95cc2246a0786ddf61ce8662ea))
* **agent:** 派发选人规则升级为系统固定块（可用性重扫 / 速度口径 / 长任务避坑） ([09a961f](https://github.com/nolotus/bun-nolo/commit/09a961f669ea9d9218ddaf49da24c38ab35c444d))
* **app:** 桌面端创建 agent 改用「同步状态 + 立即同步」，去掉云同步开关 ([03e2b65](https://github.com/nolotus/bun-nolo/commit/03e2b655d6aaa1d9c9ee8c37886f03e2b5a0373c))
* **database:** introduce leveldb ownership lock and corruption self-healing ([76e4c33](https://github.com/nolotus/bun-nolo/commit/76e4c33f184f9c0c3f88033b7e167b29691067a0))
* **music:** 桌面端自研网易云客户端与侧栏播放条 ([c872a98](https://github.com/nolotus/bun-nolo/commit/c872a987bd23bff2d1a0a598cc5b6e4cc94fc821))
* **tui:** /auth 全流程交互（状态面板 + 选择器 + 授权 + 同步询问） ([a1a97c9](https://github.com/nolotus/bun-nolo/commit/a1a97c9b37837b9df1b2f7c4736f170abe5bbf05))

### Bug Fixes

* **agent-availability:** 额度探测对齐推理 host，过期窗口不再当当前余量 ([311c105](https://github.com/nolotus/bun-nolo/commit/311c105de4dd1d24c4cc72f9d43466138b923e4b))
* **agent:** 移除 aa 速度数据，速度排序只认本用户实测 ([4d9dff2](https://github.com/nolotus/bun-nolo/commit/4d9dff2e953aa251575243acb5dc8d461f99339c))


## 0.206.1 (2026-11-03)

### Bug Fixes

* **agent-availability:** 冷却解除按模型族与周期窗口判定额度 ([07352d9](https://github.com/nolotus/bun-nolo/commit/07352d9f178f4787b6c7f07a25736ffb95bd083e))
* **agent-runtime:** 补齐搜索路径的 windowsHide，修 Windows 后台 run 闪窗 ([a0195ed](https://github.com/nolotus/bun-nolo/commit/a0195ed6f5495ef26d91a97c93376cf2e6498853))
* **cli:** hide Windows console windows for background-run child processes ([56dedbd](https://github.com/nolotus/bun-nolo/commit/56dedbd26ad92e8b17188d4e0c5d7bbb05154ae5))


## 0.206.0 (2026-11-03)

### Features

* **agent-run:** run HTML artifact tools on the server-owned web plane ([9f8f186](https://github.com/nolotus/bun-nolo/commit/9f8f186a0e244989fb1bd1219b65b52cb9306717))
* **agent:** durable non-final run evidence and agent discovery summaries ([fa7d671](https://github.com/nolotus/bun-nolo/commit/fa7d67104a252e23ce6a2fb5817c507bcadd82c0))
* **chat:** support cross-device continuation across TUI, desktop and RN ([a54f16a](https://github.com/nolotus/bun-nolo/commit/a54f16a0c90acab6a95783749b2375a21f942d2e))
* **cli:** TUI 停靠区能看到别的会话对本对话的续跑 ([88b7696](https://github.com/nolotus/bun-nolo/commit/88b7696ca824d34406c95959397185a3d4a6218b))
* **cli:** 后台 run 在 TUI 里显示最近用过的工具名 ([b721b0d](https://github.com/nolotus/bun-nolo/commit/b721b0da775d19d38f1c2fba6e3fb14c0449e1cd))
* **oauth:** Claude Code 版本自愈、grant 30 天前瞻、身份回填与请求侧分层 ([f08c260](https://github.com/nolotus/bun-nolo/commit/f08c260c1ca6af74d36e2c4b8470e1fca300be0e))
* **observability:** record prompt cache usage in run results ([7d14c9f](https://github.com/nolotus/bun-nolo/commit/7d14c9fd85d02eb79daca396a2175d3804635d57))
* **skills:** add android-adb methodology skill ([869de62](https://github.com/nolotus/bun-nolo/commit/869de62427009e891647f798b6f1b3d1dbfc0e3b))
* **workbench:** persist and reopen single-file HTML artifacts ([33099b3](https://github.com/nolotus/bun-nolo/commit/33099b3fec56ba35b0ea16170907ff19bb4de6e6))

### Bug Fixes

* **agent-runtime:** resolve the Windows Store PowerShell alias before using it ([ebd22c9](https://github.com/nolotus/bun-nolo/commit/ebd22c91e088b14d18a72813f98f80195174ec2c))
* **agent-runtime:** resolve Windows Store PowerShell executable targets ([7fbe376](https://github.com/nolotus/bun-nolo/commit/7fbe3763f8eda640c4067203b72316ae6edd3a7a))
* **agent-runtime:** responses wire 透传单次 max_tokens 与 reasoning_effort ([94dc22e](https://github.com/nolotus/bun-nolo/commit/94dc22e93449142ee2282dfe7daa69f4bdb87544))
* **agent-runtime:** 别名被顶掉时不再把整次调用拦死 ([17cdd20](https://github.com/nolotus/bun-nolo/commit/17cdd2017a9de30bc5d9606b40822575580a353e))
* **ai:** surface public agent catalog failures instead of an empty success ([53f6b5d](https://github.com/nolotus/bun-nolo/commit/53f6b5db2266f669cd78bd8181363a14e68a8426))
* **chat-proxy:** Responses 上游对 chat 形状客户端补反向流适配 ([034d4a4](https://github.com/nolotus/bun-nolo/commit/034d4a4b55ef8eecd80b7ea86b889d8e403d6744))
* **cli:** agent create --verify 按端点声明的 native wire 探活 ([c48832f](https://github.com/nolotus/bun-nolo/commit/c48832f27dee7469c55d0ddb43aea0df7893ca82))
* **cli:** CI 状态取数直连 CI 宿主 ([dba20e4](https://github.com/nolotus/bun-nolo/commit/dba20e46ef36fdcfc1e8fe8dc86bb75c3809a063))
* **cli:** custom 端点以 /responses 结尾时本地也走 Responses wire ([7326b63](https://github.com/nolotus/bun-nolo/commit/7326b63fbe4c6b87af621decd56c9d51c711eefb))
* **cli:** owner OAuth 流透传完整性证据，健康流不再被误判截断 ([8120513](https://github.com/nolotus/bun-nolo/commit/8120513c45c8bdc5c3cecc879a31c402e2b802dd))
* **cli:** rework local history origin marking ([7f1b57d](https://github.com/nolotus/bun-nolo/commit/7f1b57d730a51468cbd5c9489705f3b03f2a17b5))
* **cli:** 修正发布包 level 依赖的过时断言 ([4568bea](https://github.com/nolotus/bun-nolo/commit/4568bea97d639298721ac45a05e8686051ac5ece))
* **cli:** 新建子对话不再污染历史完整性标记，续跑可恢复 ([e1d8655](https://github.com/nolotus/bun-nolo/commit/e1d86558e4dd62a209563d6ba478d26c4c082445))
* **cli:** 流式出字算作进展，长生成不再被判 stalled ([24fe8cf](https://github.com/nolotus/bun-nolo/commit/24fe8cfcae401b86394849bf32e8260b732ab69b))
* **cli:** 用共享的 PowerShell 选择做进程身份探测 ([84cb521](https://github.com/nolotus/bun-nolo/commit/84cb52101731312378dc2b210d8bf3ffb03d89a0))
* **explore:** 窄视口分类入口移到顶部横条，卡片按自身宽度排版 ([0fcaa08](https://github.com/nolotus/bun-nolo/commit/0fcaa08df47eb08da8976c000d28c1f3a0c228c5))
* **release:** 把 alpha 版本号对齐到本线最高可达 tag ([9212736](https://github.com/nolotus/bun-nolo/commit/9212736d92b9c511ce4961c727d4e5ff07f38e14))
* **runtime:** enforce instabox dispatch contract ([892bbee](https://github.com/nolotus/bun-nolo/commit/892bbee404fd17234f51d4a236cb3f2bd17800b3))
* **workbench:** keep StyleX styles out of component modules ([2454076](https://github.com/nolotus/bun-nolo/commit/2454076aa5ce59b4ef875e0fe4f42967de4f9439))

### Performance Improvements

* **chat:** yield event loop every 32 items during long dialog message iteration ([257efde](https://github.com/nolotus/bun-nolo/commit/257efdef213d5abd6088d6dfb67244c6457d7523))
* **chat:** 思考区代码块改纯文本渲染，降低渲染负载 ([9da089d](https://github.com/nolotus/bun-nolo/commit/9da089de400cf5b04b75e1d76cf18ebaeb88597b))


## 0.205.0-alpha.1 (2026-11-03)

### Features

* **chat:** support cross-device continuation across TUI, desktop and RN ([a54f16a](https://github.com/nolotus/bun-nolo/commit/a54f16a0c90acab6a95783749b2375a21f942d2e))
* **oauth:** Claude Code 版本自愈、grant 30 天前瞻、身份回填与请求侧分层 ([f08c260](https://github.com/nolotus/bun-nolo/commit/f08c260c1ca6af74d36e2c4b8470e1fca300be0e))

### Bug Fixes

* **agent-runtime:** responses wire 透传单次 max_tokens 与 reasoning_effort ([94dc22e](https://github.com/nolotus/bun-nolo/commit/94dc22e93449142ee2282dfe7daa69f4bdb87544))


## 0.204.0-alpha.3 (2026-11-03)

### Bug Fixes

* **chat-proxy:** Responses 上游对 chat 形状客户端补反向流适配 ([034d4a4](https://github.com/nolotus/bun-nolo/commit/034d4a4b55ef8eecd80b7ea86b889d8e403d6744))


## 0.204.0-alpha.2 (2026-11-03)

### Bug Fixes

* **cli:** 新建子对话不再污染历史完整性标记，续跑可恢复 ([e1d8655](https://github.com/nolotus/bun-nolo/commit/e1d86558e4dd62a209563d6ba478d26c4c082445))


## 0.204.0-alpha.1 (2026-11-02)

### Features

* **agent-run:** run HTML artifact tools on the server-owned web plane ([9f8f186](https://github.com/nolotus/bun-nolo/commit/9f8f186a0e244989fb1bd1219b65b52cb9306717))

### Bug Fixes

* **cli:** custom 端点以 /responses 结尾时本地也走 Responses wire ([7326b63](https://github.com/nolotus/bun-nolo/commit/7326b63fbe4c6b87af621decd56c9d51c711eefb))


## 0.203.0-alpha.1 (2026-11-02)

### Features

* **workbench:** persist and reopen single-file HTML artifacts ([33099b3](https://github.com/nolotus/bun-nolo/commit/33099b3fec56ba35b0ea16170907ff19bb4de6e6))

### Bug Fixes

* **cli:** agent create --verify 按端点声明的 native wire 探活 ([c48832f](https://github.com/nolotus/bun-nolo/commit/c48832f27dee7469c55d0ddb43aea0df7893ca82))
* **cli:** owner OAuth 流透传完整性证据，健康流不再被误判截断 ([8120513](https://github.com/nolotus/bun-nolo/commit/8120513c45c8bdc5c3cecc879a31c402e2b802dd))
* **workbench:** keep StyleX styles out of component modules ([2454076](https://github.com/nolotus/bun-nolo/commit/2454076aa5ce59b4ef875e0fe4f42967de4f9439))

### Performance Improvements

* **chat:** 思考区代码块改纯文本渲染，降低渲染负载 ([9da089d](https://github.com/nolotus/bun-nolo/commit/9da089de400cf5b04b75e1d76cf18ebaeb88597b))


## 0.202.0-alpha.3 (2026-11-02)

### Bug Fixes

* **cli:** 修正发布包 level 依赖的过时断言 ([4568bea](https://github.com/nolotus/bun-nolo/commit/4568bea97d639298721ac45a05e8686051ac5ece))


## 0.202.0-alpha.2 (2026-11-02)

### Bug Fixes

* **agent-runtime:** 别名被顶掉时不再把整次调用拦死 ([17cdd20](https://github.com/nolotus/bun-nolo/commit/17cdd2017a9de30bc5d9606b40822575580a353e))


## 0.202.0-alpha.1 (2026-11-02)

### Features

* **agent:** durable non-final run evidence and agent discovery summaries ([fa7d671](https://github.com/nolotus/bun-nolo/commit/fa7d67104a252e23ce6a2fb5817c507bcadd82c0))
* **ai:** GPT 模型按家族收敛到最新代 + 上架 6.1 Terra + 补 ultra 档 ([fb312ef](https://github.com/nolotus/bun-nolo/commit/fb312ef7161d9d6fe0bd71026dfc5844ad1c7049))
* **ai:** register LongCat provider preset and model options ([6bef4dd](https://github.com/nolotus/bun-nolo/commit/6bef4ddc9ad3be07be84ee67a38993bfa6116994))
* **chat:** skill slash 快捷指令在首轮模型调用前精确加载 ([e1f4cc4](https://github.com/nolotus/bun-nolo/commit/e1f4cc4363fbf3a9680180e5cbb50354e2023a18))
* **chat:** 右栏改为多槽位，「运行中进程」搬到独立槽位并与宿主对账 ([60ae948](https://github.com/nolotus/bun-nolo/commit/60ae948cd8b2c47d918e8734079e3c4d8a6b6e07))
* **chat:** 工作列表去掉「加载更多对话」，改为底部哨兵自动续页 ([460face](https://github.com/nolotus/bun-nolo/commit/460face29b07ec90a2275ddff9abdce462a6007f))
* **cli:** support --active flag for browser connector and refine self-diagnosis guidelines ([1352c87](https://github.com/nolotus/bun-nolo/commit/1352c874f329230593782717ff738b0fdb11269b))
* **cli:** TUI 停靠区能看到别的会话对本对话的续跑 ([88b7696](https://github.com/nolotus/bun-nolo/commit/88b7696ca824d34406c95959397185a3d4a6218b))
* **cli:** 后台 run 在 TUI 里显示最近用过的工具名 ([b721b0d](https://github.com/nolotus/bun-nolo/commit/b721b0da775d19d38f1c2fba6e3fb14c0449e1cd))
* **cli:** 支持安全终端无回显交互输入 (--prompt) 与流式输入 (--stdin) ([7780afc](https://github.com/nolotus/bun-nolo/commit/7780afcf9a8ca1a4a5aa982356f3e8eafe41be32))
* **nolo-ci:** merge the alpha remote executor into alpha ([d2f0d61](https://github.com/nolotus/bun-nolo/commit/d2f0d61a46c32b157178144cc5802523ae6d0361))
* **nolo-ci:** run alpha-deploy on the alpha host through a locked supervisor ([48ed2da](https://github.com/nolotus/bun-nolo/commit/48ed2da1460b35ac6f72e35d9ba85240b870e457))
* **observability:** record prompt cache usage in run results ([7d14c9f](https://github.com/nolotus/bun-nolo/commit/7d14c9fd85d02eb79daca396a2175d3804635d57))
* **skills:** add android-adb methodology skill ([869de62](https://github.com/nolotus/bun-nolo/commit/869de62427009e891647f798b6f1b3d1dbfc0e3b))

### Bug Fixes

* **agent-runtime:** always emit items for Gemini array declarations ([cf392e9](https://github.com/nolotus/bun-nolo/commit/cf392e92d51303c822cb597f6b1b3cd6ca8f103f))
* **agent-runtime:** clarify execShell taskWait contract in terminal wake environments ([2b9beed](https://github.com/nolotus/bun-nolo/commit/2b9beedef023ab667a7345cdb8d7dba0bb3641e1))
* **agent-runtime:** resolve the Windows Store PowerShell alias before using it ([ebd22c9](https://github.com/nolotus/bun-nolo/commit/ebd22c91e088b14d18a72813f98f80195174ec2c))
* **agent-runtime:** resolve Windows Store PowerShell executable targets ([7fbe376](https://github.com/nolotus/bun-nolo/commit/7fbe3763f8eda640c4067203b72316ae6edd3a7a))
* **agent-runtime:** stop Gemini union sanitizer from narrowing legal values ([67564f3](https://github.com/nolotus/bun-nolo/commit/67564f326a6cbcbc8b57160901ffd4d6596d26f5))
* **agent-runtime:** tell editFile callers the count to retry with ([a28de50](https://github.com/nolotus/bun-nolo/commit/a28de5052b42f9e4e7d0dfdbbacd2774b87e65ba))
* **ai:** clarify runtimeKey local rejection for read-only dispatch ([5a54d62](https://github.com/nolotus/bun-nolo/commit/5a54d62e538bc03527469cc6b6cb65d0136399ff))
* **ai:** surface public agent catalog failures instead of an empty success ([53f6b5d](https://github.com/nolotus/bun-nolo/commit/53f6b5db2266f669cd78bd8181363a14e68a8426))
* **app:** chip 行间距回到 4px 栅格，满足 uiPolishStandard ([e03f68e](https://github.com/nolotus/bun-nolo/commit/e03f68eed2a395756b21ada22e0741c6b4cc4a67))
* **build:** readX 桥接工具保持惰性加载，避免污染浏览器图 ([1269614](https://github.com/nolotus/bun-nolo/commit/1269614e82e98f0ae53df1951ce665557230b574))
* **bundle:** 静态化绕过打包器的动态模块加载 ([79aba77](https://github.com/nolotus/bun-nolo/commit/79aba77cca52016c03b8988d08367f61f3c0932a))
* **chat:** /skill@ 在 Web 回退路径改为单轮生效 ([89fb2d3](https://github.com/nolotus/bun-nolo/commit/89fb2d3b1147f1b29f3c306fb6caf67634f7f187))
* **chat:** bypass catalog pricing checks for agents with customProviderUrl ([34d22b2](https://github.com/nolotus/bun-nolo/commit/34d22b2f8d2bb0883b6055d40abe978515b204c2))
* **chat:** 停止进程后立即收起右栏槽位 ([a289b99](https://github.com/nolotus/bun-nolo/commit/a289b99fa32a9b6417e23adc1c2c45995d19fcf7))
* **cli:** add breathing lines between heterogeneous tool rows ([5180afe](https://github.com/nolotus/bun-nolo/commit/5180afe46a48b2a9c6ceb9c4e9af7a241134e94e))
* **cli:** allow remote settings sync in local runtime adapter ([853ad68](https://github.com/nolotus/bun-nolo/commit/853ad68bdce8d294b92ae8f7e4b3a5f3c14aced3))
* **cli:** CI 状态取数直连 CI 宿主 ([dba20e4](https://github.com/nolotus/bun-nolo/commit/dba20e46ef36fdcfc1e8fe8dc86bb75c3809a063))
* **cli:** launch bundled child runs through CLI entrypoint ([d6e5808](https://github.com/nolotus/bun-nolo/commit/d6e58087cc695b74e82fd58ed1d603b2a1677305))
* **cli:** rework local history origin marking ([7f1b57d](https://github.com/nolotus/bun-nolo/commit/7f1b57d730a51468cbd5c9489705f3b03f2a17b5))
* **cli:** 流式出字算作进展，长生成不再被判 stalled ([24fe8cf](https://github.com/nolotus/bun-nolo/commit/24fe8cfcae401b86394849bf32e8260b732ab69b))
* **cli:** 用共享的 PowerShell 选择做进程身份探测 ([84cb521](https://github.com/nolotus/bun-nolo/commit/84cb52101731312378dc2b210d8bf3ffb03d89a0))
* **explore:** 窄视口分类入口移到顶部横条，卡片按自身宽度排版 ([0fcaa08](https://github.com/nolotus/bun-nolo/commit/0fcaa08df47eb08da8976c000d28c1f3a0c228c5))
* **nolo-ci:** merge the pinned supervisor path into alpha ([436e4f4](https://github.com/nolotus/bun-nolo/commit/436e4f434d185b5f3f3686ccf456ec91e1ba319b))
* **nolo-ci:** merge the supervisor deploy-env fix into alpha ([0c4b524](https://github.com/nolotus/bun-nolo/commit/0c4b524d548b3a0d2c1e0b9887f4fe0c2349aef4))
* **release:** 把 alpha 版本号对齐到本线最高可达 tag ([9212736](https://github.com/nolotus/bun-nolo/commit/9212736d92b9c511ce4961c727d4e5ff07f38e14))
* **runtime:** enforce instabox dispatch contract ([892bbee](https://github.com/nolotus/bun-nolo/commit/892bbee404fd17234f51d4a236cb3f2bd17800b3))
* **runtime:** keep authorized work moving past round reminders ([37bfa9d](https://github.com/nolotus/bun-nolo/commit/37bfa9de7fae54053a3d44366b5d3966a6e5c6ae))
* **runtime:** stop platform stream reads at done boundary ([70a9761](https://github.com/nolotus/bun-nolo/commit/70a97611a979de89e3275086e6fe7e9260d3de09))
* **sidebar:** 折叠按钮改为品牌 logo、chip 与输入框同轴、页脚账号列对齐 ([65f6b8a](https://github.com/nolotus/bun-nolo/commit/65f6b8ac7b53817e899bd519716ef46258417409))

### Performance Improvements

* **chat:** yield event loop every 32 items during long dialog message iteration ([257efde](https://github.com/nolotus/bun-nolo/commit/257efdef213d5abd6088d6dfb67244c6457d7523))


## 0.190.0 (2026-10-30)

### Features

* **chat:** let quick chat pick a remote machine as its runtime ([a80dd95](https://github.com/nolotus/bun-nolo/commit/a80dd95aead6749704481909d6982abe52a933bf))
* **navigation:** add rail create-app templates and smooth sidebar toggle ([376c02e](https://github.com/nolotus/bun-nolo/commit/376c02e5beadd587e2be4e1c05edbbcf5e0c8cce))
* **navigation:** temporarily hide unready runtime picker and new app menu ([08cbc38](https://github.com/nolotus/bun-nolo/commit/08cbc38b5a2abed6de1da8e01e938b79634df73f))

### Bug Fixes

* **agent:** qualify completion claims with scoped evidence ([c947c8a](https://github.com/nolotus/bun-nolo/commit/c947c8a930bbc67e5146b66a7fb39ade8f63def0))
* **chat:** only write runtimeBinding when machine is explicitly chosen ([208df08](https://github.com/nolotus/bun-nolo/commit/208df089d3a8405c3bd967e6aa107bde13829c2a))
* **chat:** preserve client response wire across upstream fallback ([db1c1aa](https://github.com/nolotus/bun-nolo/commit/db1c1aab7dc59266c4394193e901376d4dcaabeb))
* **cli:** copy provider fields completely and establish anti-slop guidelines ([d3e0e6a](https://github.com/nolotus/bun-nolo/commit/d3e0e6ae2457afd70508b8a9995abf4601e9ce3b))
* **llm:** prefer official DeepSeek for default Flash routing ([95c8690](https://github.com/nolotus/bun-nolo/commit/95c8690af0aaccf1a9c7f8d7d64905b4a7f0457f))
* **navigation:** commit sidebar width even when animation frames are suspended ([0d30196](https://github.com/nolotus/bun-nolo/commit/0d301963ab6d0a29e7b05c74b59ea45049e81913))
* **navigation:** drop the surf template from the create menu ([5d6c0be](https://github.com/nolotus/bun-nolo/commit/5d6c0be728fab8c8e67c7426bfc8e0bf879dcf89))
* **navigation:** simplify rail account menu ([3676141](https://github.com/nolotus/bun-nolo/commit/367614194ec190da32723207a1c31fe84d516f51))
* **navigation:** simplify rail active state to icon surface ([f2661ba](https://github.com/nolotus/bun-nolo/commit/f2661ba6e9f0f5ef2ee30b0453b88afa001d6ae4))
* **navigation:** simplify rail creation menu spacing ([0ded656](https://github.com/nolotus/bun-nolo/commit/0ded656afd7b180d402fe48f523eb598ca7f5acf))
* **routing:** isolate background page location from settings overlay ([90a3805](https://github.com/nolotus/bun-nolo/commit/90a38057270acf1c2198e61f72fa7c0d7565ef87))


## 0.189.0 (2026-10-30)

### Features

* **cli:** 审批待决时额外输出一行可 grep 的 approvalId ([565a31a](https://github.com/nolotus/bun-nolo/commit/565a31a1ff7971d5ba1ef1318dfa94d04180ab40))

### Bug Fixes

* **navigation:** 收窄 rail 并简化收藏文案 ([20fedbd](https://github.com/nolotus/bun-nolo/commit/20fedbd90deeea1f10c2fea2378ff990234dcfff))


## 0.188.0 (2026-10-29)

### Features

* **agent-runtime:** 并行提示词扩到每一批工具调用 ([db35592](https://github.com/nolotus/bun-nolo/commit/db35592425cab68cc7eb21ff8d9893aa981ab805))
* **cli:** TUI 里 0 工具的 run 也能看出还活不活着 ([f4c81e5](https://github.com/nolotus/bun-nolo/commit/f4c81e54c1f7b97fa7490a4dfedad52f029e28c4))
* **cli:** 合并 agent 收藏/取消收藏命令 ([8abfea1](https://github.com/nolotus/bun-nolo/commit/8abfea1e2fe4f229b3547844e2707e35eadfe90f))
* **cli:** 合并 TUI run 心跳 ([0886c09](https://github.com/nolotus/bun-nolo/commit/0886c09e4286f995f1292b18a2ddced24d4baa84))
* **cli:** 补 agent 收藏/取消收藏命令 ([33c6a82](https://github.com/nolotus/bun-nolo/commit/33c6a82cb5c50eee71363798cea7b21d331acb09))
* **explore:** 展示内置 Skill 目录与搜索预览 ([b8b6a5b](https://github.com/nolotus/bun-nolo/commit/b8b6a5bff18c5e17ef1d13d56226b741967ea65e))
* **favorite:** 合并收藏显示摘要 ([d1a8fd2](https://github.com/nolotus/bun-nolo/commit/d1a8fd21f67ca00289f0dc3c807e1e2ec55dbe1d))
* **favorite:** 收藏时携带显示摘要，侧边栏不再只显示类型标签 ([319703e](https://github.com/nolotus/bun-nolo/commit/319703e9bbd1cce8051a8f0de7b0fe711d988629))
* **navigation:** 为主 rail 增加常驻标签并优化间距 ([1de523a](https://github.com/nolotus/bun-nolo/commit/1de523afa4e4f5ae65787071ba1f2ec340699662))
* **space:** 加成员改为服务端原子命令（一次提交两处状态） ([ba4fc1c](https://github.com/nolotus/bun-nolo/commit/ba4fc1c46ef34d893809f6850aaec73475d77e8f))

### Bug Fixes

* **agent-runtime:** execShell 溢出落盘不再泄漏到 /tmp，失败路径不丢唯一副本 ([5b7c20c](https://github.com/nolotus/bun-nolo/commit/5b7c20c1c888057735e54abf52f97ecd3f1dcd4f))
* **cli:** dialog usage 支持本地回退，subagent 的 token 终于查得到 ([801ddf3](https://github.com/nolotus/bun-nolo/commit/801ddf31931147ab73fc919669929798de6265af))
* **cli:** 合并 dialog usage 本地回退 ([3baebf3](https://github.com/nolotus/bun-nolo/commit/3baebf35026be3361d0a510eff752231d14010c6))
* **render:** agent 头像回退成名字首字 + 稳定配色，不再清一色机器人 ([604da29](https://github.com/nolotus/bun-nolo/commit/604da293054de086cead780381fe39634f7e2ca7)), closes [#fff](https://github.com/nolotus/bun-nolo/issues/fff)
* **render:** 合并 agent 头像首字回退 ([cbf96da](https://github.com/nolotus/bun-nolo/commit/cbf96da45652e154da39a767b6c9bae4ca4e3cf5))
* **space:** 恢复空间正文的本地优先读，修复冷启动直链卡「加载中」 ([d01dd57](https://github.com/nolotus/bun-nolo/commit/d01dd577eca10a49c6eeeb2616d3662fa975cf0b))
* **space:** 懒加载超时收敛为可见错误，修复空间页永久「加载中」 ([d107803](https://github.com/nolotus/bun-nolo/commit/d10780373fe6e369fbf80277de77902797c2ea69))
* **space:** 清理 changeSpace 的超时定时器 ([3444a44](https://github.com/nolotus/bun-nolo/commit/3444a44f0347882eea8cbc8da2ff559a2cb8a806))
* **space:** 账号空间列表只信服务端，切换空间不再阻塞在本地库 ([cc25eb3](https://github.com/nolotus/bun-nolo/commit/cc25eb3b867956ad6394255c92092c321816ff9a))

### Performance Improvements

* **cli:** 合并 token 二级索引（68× 提速） ([1e83f59](https://github.com/nolotus/bun-nolo/commit/1e83f5926817294c31d616e0409c0363bdd1983f))
* **cli:** 按 dialogId 查用量加二级索引，68× 提速 ([6b963b3](https://github.com/nolotus/bun-nolo/commit/6b963b3275165018c2379d6668c0fc044f3ddd05))


## 0.187.0 (2026-10-29)

### Features

* **agent-runtime:** 6 个执行档位定义与逐档断言 ([d091317](https://github.com/nolotus/bun-nolo/commit/d0913178813dbb841d53e12bd5e9fef3154a792e))
* **agent-runtime:** execShell 接 bwrap 沙盒（fail-closed + 遮蔽 + 同形探测） ([d585e38](https://github.com/nolotus/bun-nolo/commit/d585e3899b127d167d780404ac217203d5b4606a))
* **agent-runtime:** 工作区文件工具 realpath 边界（防符号链接逃逸） ([81e42d9](https://github.com/nolotus/bun-nolo/commit/81e42d9d097ba96aeeba7c9e0f06c80fa8a5038c))
* **agent-runtime:** 执行端点契约 + 能力标注 ([bd4176a](https://github.com/nolotus/bun-nolo/commit/bd4176ac1483d459f1fb7ef7f968a232daf8eb95))
* **agent-runtime:** 观测事件队列增加字节上限（默认 2MB） ([c66ecaa](https://github.com/nolotus/bun-nolo/commit/c66ecaa761081a78be349376545babd69e2ff880))
* **agent-runtime:** 隔离硬约束——executionPolicy + 来源可信度 ([030bc35](https://github.com/nolotus/bun-nolo/commit/030bc355fb0fd67609e274bfa9604043707d19f7))
* **exec-policy:** 把沙盒策略接进真实执行入口，拒绝出口不再泄露宿主路径 ([474d99f](https://github.com/nolotus/bun-nolo/commit/474d99f08933657c28f1d9b77954e227b1e27f4a))
* **skills:** 统一技能目录契约 + 可注入来源适配器 ([00e6554](https://github.com/nolotus/bun-nolo/commit/00e6554bd5558fa2b2b5246d494629e3facca21b))
* **skills:** 统一技能目录契约 + 可注入来源适配器 ([2562f9c](https://github.com/nolotus/bun-nolo/commit/2562f9ceb4c6a22766fe87e1e91c53bf9022a8e4))

### Bug Fixes

* **agent-runtime:** 工具输出控制序列清洗（终端注入防护） ([1e2b90a](https://github.com/nolotus/bun-nolo/commit/1e2b90a7ffad5b12475c2b3e7435816c8d24c3c2))
* **chat:** 缺失详情的收藏项用类型图标与标签，不再像空壳 ([52fa5c3](https://github.com/nolotus/bun-nolo/commit/52fa5c3f074fc1c0bedd1f885531bdf3550d4364))
* **cli:** macOS 无沙盒后端不再静默；instabox 归入容器隔离分支 ([24d6e06](https://github.com/nolotus/bun-nolo/commit/24d6e061509cd9c325f8a87f8bf520527b9893e9))
* **quota:** 让位合并保留 resetAt、补写保留并发 plan、修正 import 顺序 ([5a78aa8](https://github.com/nolotus/bun-nolo/commit/5a78aa84e8beb440d3f704e2c72efb31ee0b5ba2))


## 0.186.0 (2026-10-28)

### Features

* **agent-runtime:** Gemini 原生通道注入工具图片 ([4ee3c55](https://github.com/nolotus/bun-nolo/commit/4ee3c55610d165b03a8aeff98e50e41b4818a0b9))
* **agent-runtime:** OpenAI Chat Completions 通道注入工具图片（B1） ([4ed5d49](https://github.com/nolotus/bun-nolo/commit/4ed5d49125f29765c5c2e0e56c0854e6941a3f02))
* **agent-runtime:** read_image 一次多张（≤4）+ 摘要统一为结构化 formatter ([74bb152](https://github.com/nolotus/bun-nolo/commit/74bb1525bc9985889a61020d126eb2f57e8e8d84))
* **agent-runtime:** Responses/codex 通道注入工具图片（原生 output 数组） ([24fb17a](https://github.com/nolotus/bun-nolo/commit/24fb17adf50b7c4bf61243ac3cc184aacc7ad94c))
* **agent-runtime:** Responses/codex 通道注入工具图片（原生 output 数组） ([0684318](https://github.com/nolotus/bun-nolo/commit/06843180c43c0e2d65573225d963034afab417f5))
* **agent-runtime:** 宿主窗口捕获（xdg-desktop-portal）→ 图片（**需显式声明**） ([54c82dc](https://github.com/nolotus/bun-nolo/commit/54c82dc4a6697e482567d80ab0c85471feab2e67))
* **agent-runtime:** 工具结果可携带图片（切片1：Anthropic 通道 + read_image + 护栏） ([dd6d6a6](https://github.com/nolotus/bun-nolo/commit/dd6d6a6b9b45f9724f23f27ff23cc62f1609e038))
* **agent-runtime:** 页面无头渲染 → 图片（替代用户工作区脚本） ([821e619](https://github.com/nolotus/bun-nolo/commit/821e6192e8c7a30c9fd53afed73748b64081a663))
* **browser-connector:** ask the user before irreversible actions ([3588386](https://github.com/nolotus/bun-nolo/commit/35883864b1b4a05088a083a7a10cd4ade47fdeda))
* **browser-connector:** set native select values with readback verification ([a2e5a0a](https://github.com/nolotus/bun-nolo/commit/a2e5a0a89073a1b9cc361c87a5117247bef0edf6))
* **browser-connector:** show the target site in the approval window ([11ac07c](https://github.com/nolotus/bun-nolo/commit/11ac07c8551cca9f985e18fc3bd05b94c9e085d6))
* **browser-connector:** 标签页执行脚本（eval）与对话内审批 ([28b96c2](https://github.com/nolotus/bun-nolo/commit/28b96c296e1bafaaed61a55ccf5ca66990716e6f))
* **capabilities:** 每通道每请求图片上限 + 超限截断补投 ([bf3e586](https://github.com/nolotus/bun-nolo/commit/bf3e5868ca457e83f0fb82e4c99a391ef141fda6))
* **cli:** help 本地化收尾 + 修英文提示写成中文 + 加固 i18n 守卫 ([1daaa07](https://github.com/nolotus/bun-nolo/commit/1daaa07c329e06ad51cbf2bf3c9993ff62571c2c))
* **cli:** 修英文词条残留中文，抽离高频命令报错到 i18n ([edc95e0](https://github.com/nolotus/bun-nolo/commit/edc95e0332621fec12596356ec1c8ec5e83c003e))
* **cli:** 补齐全部子命令的中文描述并加覆盖率门 ([d3775d7](https://github.com/nolotus/bun-nolo/commit/d3775d7a42f287f7876be55aa1ec07c320525e3a))
* **cli:** 输出统一接入 i18n（zh/en），词条拆域 + 修 update 只读缺口 ([5abaf44](https://github.com/nolotus/bun-nolo/commit/5abaf44a5bb2439206ceb13139be6a48c6a26b2b))
* **llm:** deepseek-flash 默认改走 LithosAI，失效回落官方 ([7bc15cd](https://github.com/nolotus/bun-nolo/commit/7bc15cd21727182c01d108eb2a0fab1206147465))
* **token:** usage records 支持按 dialogId 查询 + 补跨用户隔离 ([06220e0](https://github.com/nolotus/bun-nolo/commit/06220e07679cb8857e0e1813f4d22a364640203e))
* **token:** 非流式调用记录 canonical timing + CLI 查对话速度 ([679c48b](https://github.com/nolotus/bun-nolo/commit/679c48ba515118a20826ec1079a9a29bb2175fbd))

### Bug Fixes

* **agent-runtime:** read_image 宽容合并 path/paths，schema 去掉参数级组合子 ([df8a578](https://github.com/nolotus/bun-nolo/commit/df8a57872b3b189c2cc5346ac34002b620930e58))
* **agent-runtime:** 去掉 toolImages/openAiToolImages 的 node:crypto（web bundle 可达） ([f432f19](https://github.com/nolotus/bun-nolo/commit/f432f190d3eb0af4bcf17921970d5fc2b2bc48dc))
* **agent-runtime:** 渲染器缺参 fail fast，不再静默等到超时 ([a86691e](https://github.com/nolotus/bun-nolo/commit/a86691ee2052ef105c5306128102cffc16f9276f))
* **agent-runtime:** 让 agent 声明的 hasVision 真正到达运行时 + 图片归属标签 ([82c1fe4](https://github.com/nolotus/bun-nolo/commit/82c1fe4a8d413c8039053fbdbfddb32ed878ed62))
* **agent-runtime:** 评测语料 FLAG 与文件名解耦（防答案泄露） ([24880df](https://github.com/nolotus/bun-nolo/commit/24880dfc071676334a3dded8b686815dc6fca78a))
* **agent-runtime:** 超预算图片只记已投递，未投递可续取且不破坏前缀 ([7b4e8e9](https://github.com/nolotus/bun-nolo/commit/7b4e8e9c7564ce5d63a7804a67333d79d2c7be0c))
* **browser-connector:** carry approvalId through select, align merged state ([70a2978](https://github.com/nolotus/bun-nolo/commit/70a29787c680c931f5affae3cf96e8671f862253))
* **capabilities:** antigravity 每请求上限 3→4（原值源自单次观测，已证伪） ([ce24515](https://github.com/nolotus/bun-nolo/commit/ce245156cbcf451bb8bf172979bd3b78b86325f3))
* **capabilities:** 撤销 antigravity 路由禁图（实测可用，此前结论基于旧代码） ([32ed1f3](https://github.com/nolotus/bun-nolo/commit/32ed1f33bead23ad5560bab41c255fde0b5eaded))
* **chat:** 侧边栏补回收藏分区，收藏项不再从列表消失 ([de67868](https://github.com/nolotus/bun-nolo/commit/de6786890e47bafb6f19bb80ac42208ab5879ac2))
* **chat:** 收藏分区与最近列表左对齐 ([ed5ad07](https://github.com/nolotus/bun-nolo/commit/ed5ad07ff6338a5a5cab1a5ba9e13bab97bf2ef9))
* **chat:** 窗口外收藏改用类型标签，不再显示「未命名」 ([ee4867e](https://github.com/nolotus/bun-nolo/commit/ee4867e2ee3fb300de78e8c0636861bcc618ef0a))
* **cli:** make the machine connector single-instance and observable ([4ecebd0](https://github.com/nolotus/bun-nolo/commit/4ecebd03a6688e880f0a09cc6c9ccd673731b065))
* **cli:** 补 eval 的命令描述，覆盖率门改读定义源 ([10c077c](https://github.com/nolotus/bun-nolo/commit/10c077ca1940a39e8df93223d2b88879de74d439))
* **connector:** 截图摘要统一为 [screenshot WxH NKB → path]，归属标签可提取路径 ([f9245df](https://github.com/nolotus/bun-nolo/commit/f9245df9d85aaaad20376b9f01f57cf033241974))
* **quota:** 订阅窗口合并改为最新读数为准，修正面板与官方显示不一致 ([6ff93f5](https://github.com/nolotus/bun-nolo/commit/6ff93f564f2b7e04f29a852fa879a58a7443e333))
* **tools:** read_image 真正进入请求面，并按后端可执行能力过滤 ([3287ad4](https://github.com/nolotus/bun-nolo/commit/3287ad46ad7e3682bf9a083ae8d124d97fea5545))


## 0.185.0-alpha.4 (2026-10-28)

### Bug Fixes

* **chat:** 窗口外收藏改用类型标签，不再显示「未命名」 ([ee4867e](https://github.com/nolotus/bun-nolo/commit/ee4867e2ee3fb300de78e8c0636861bcc618ef0a))


## 0.185.0-alpha.3 (2026-10-28)

### Bug Fixes

* **quota:** 订阅窗口合并改为最新读数为准，修正面板与官方显示不一致 ([6ff93f5](https://github.com/nolotus/bun-nolo/commit/6ff93f564f2b7e04f29a852fa879a58a7443e333))


## 0.185.0-alpha.2 (2026-10-28)

### Bug Fixes

* **chat:** 收藏分区与最近列表左对齐 ([ed5ad07](https://github.com/nolotus/bun-nolo/commit/ed5ad07ff6338a5a5cab1a5ba9e13bab97bf2ef9))
* **cli:** 补 eval 的命令描述，覆盖率门改读定义源 ([10c077c](https://github.com/nolotus/bun-nolo/commit/10c077ca1940a39e8df93223d2b88879de74d439))


## 0.185.0-alpha.1 (2026-10-28)

### Features

* **browser-connector:** 标签页执行脚本（eval）与对话内审批 ([28b96c2](https://github.com/nolotus/bun-nolo/commit/28b96c296e1bafaaed61a55ccf5ca66990716e6f))
* **cli:** 补齐全部子命令的中文描述并加覆盖率门 ([d3775d7](https://github.com/nolotus/bun-nolo/commit/d3775d7a42f287f7876be55aa1ec07c320525e3a))

### Bug Fixes

* **chat:** 侧边栏补回收藏分区，收藏项不再从列表消失 ([de67868](https://github.com/nolotus/bun-nolo/commit/de6786890e47bafb6f19bb80ac42208ab5879ac2))


## 0.184.0-alpha.1 (2026-10-28)

### Features

* **cli:** 修英文词条残留中文，抽离高频命令报错到 i18n ([edc95e0](https://github.com/nolotus/bun-nolo/commit/edc95e0332621fec12596356ec1c8ec5e83c003e))


## 0.183.0-alpha.1 (2026-10-27)

### Features

* **token:** usage records 支持按 dialogId 查询 + 补跨用户隔离 ([06220e0](https://github.com/nolotus/bun-nolo/commit/06220e07679cb8857e0e1813f4d22a364640203e))
* **token:** 非流式调用记录 canonical timing + CLI 查对话速度 ([679c48b](https://github.com/nolotus/bun-nolo/commit/679c48ba515118a20826ec1079a9a29bb2175fbd))


## 0.182.0-alpha.1 (2026-10-27)

### Features

* **browser-connector:** show the target site in the approval window ([11ac07c](https://github.com/nolotus/bun-nolo/commit/11ac07c8551cca9f985e18fc3bd05b94c9e085d6))


## 0.181.0-alpha.1 (2026-10-27)

### Features

* **cli:** help 本地化收尾 + 修英文提示写成中文 + 加固 i18n 守卫 ([1daaa07](https://github.com/nolotus/bun-nolo/commit/1daaa07c329e06ad51cbf2bf3c9993ff62571c2c))
* **cli:** 输出统一接入 i18n（zh/en），词条拆域 + 修 update 只读缺口 ([5abaf44](https://github.com/nolotus/bun-nolo/commit/5abaf44a5bb2439206ceb13139be6a48c6a26b2b))


## 0.180.0-alpha.2 (2026-10-27)

### Bug Fixes

* **cli:** make the machine connector single-instance and observable ([4ecebd0](https://github.com/nolotus/bun-nolo/commit/4ecebd03a6688e880f0a09cc6c9ccd673731b065))


## 0.180.0-alpha.1 (2026-10-27)

### Features

* **browser-connector:** ask the user before irreversible actions ([3588386](https://github.com/nolotus/bun-nolo/commit/35883864b1b4a05088a083a7a10cd4ade47fdeda))
* **browser-connector:** set native select values with readback verification ([a2e5a0a](https://github.com/nolotus/bun-nolo/commit/a2e5a0a89073a1b9cc361c87a5117247bef0edf6))

### Bug Fixes

* **browser-connector:** carry approvalId through select, align merged state ([70a2978](https://github.com/nolotus/bun-nolo/commit/70a29787c680c931f5affae3cf96e8671f862253))


## 0.179.0-alpha.1 (2026-10-27)

### Features

* **cli:** 更新可感知——文案修正 + 完成通知 + 版本变化提示 ([7fb82c8](https://github.com/nolotus/bun-nolo/commit/7fb82c8e12493ec289e3e66802d4ee1b98908136))

### Bug Fixes

* **cli:** Windows 自更新不再阻塞启动，删除等待进程与状态机 ([d20a762](https://github.com/nolotus/bun-nolo/commit/d20a762ebdddb8e099c0bc274d94e2f4e62e012b))


## 0.178.0-alpha.2 (2026-10-27)

### Bug Fixes

* **capabilities:** antigravity 每请求上限 3→4（原值源自单次观测，已证伪） ([ce24515](https://github.com/nolotus/bun-nolo/commit/ce245156cbcf451bb8bf172979bd3b78b86325f3))


## 0.178.0-alpha.1 (2026-10-27)

### Features

* **capabilities:** 每通道每请求图片上限 + 超限截断补投 ([bf3e586](https://github.com/nolotus/bun-nolo/commit/bf3e5868ca457e83f0fb82e4c99a391ef141fda6))


## 0.177.0-alpha.3 (2026-10-27)

### Bug Fixes

* **agent-runtime:** 渲染器缺参 fail fast，不再静默等到超时 ([a86691e](https://github.com/nolotus/bun-nolo/commit/a86691ee2052ef105c5306128102cffc16f9276f))


## 0.177.0-alpha.2 (2026-10-27)

### Bug Fixes

* **capabilities:** 撤销 antigravity 路由禁图（实测可用，此前结论基于旧代码） ([32ed1f3](https://github.com/nolotus/bun-nolo/commit/32ed1f33bead23ad5560bab41c255fde0b5eaded))


## 0.177.0-alpha.1 (2026-10-27)

### Features

* **agent-runtime:** read_image 一次多张（≤4）+ 摘要统一为结构化 formatter ([74bb152](https://github.com/nolotus/bun-nolo/commit/74bb1525bc9985889a61020d126eb2f57e8e8d84))

### Bug Fixes

* **agent-runtime:** read_image 宽容合并 path/paths，schema 去掉参数级组合子 ([df8a578](https://github.com/nolotus/bun-nolo/commit/df8a57872b3b189c2cc5346ac34002b620930e58))


## 0.176.0-alpha.1 (2026-10-27)

### Features

* **agent-runtime:** Responses/codex 通道注入工具图片（原生 output 数组） ([24fb17a](https://github.com/nolotus/bun-nolo/commit/24fb17adf50b7c4bf61243ac3cc184aacc7ad94c))
* **agent-runtime:** Responses/codex 通道注入工具图片（原生 output 数组） ([0684318](https://github.com/nolotus/bun-nolo/commit/06843180c43c0e2d65573225d963034afab417f5))


## 0.175.0-alpha.1 (2026-10-27)

### Features

* **agent-runtime:** 宿主窗口捕获（xdg-desktop-portal）→ 图片（**需显式声明**） ([54c82dc](https://github.com/nolotus/bun-nolo/commit/54c82dc4a6697e482567d80ab0c85471feab2e67))


## 0.174.0-alpha.1 (2026-10-27)

### Features

* **agent-runtime:** 页面无头渲染 → 图片（替代用户工作区脚本） ([821e619](https://github.com/nolotus/bun-nolo/commit/821e6192e8c7a30c9fd53afed73748b64081a663))


## 0.173.0-alpha.3 (2026-10-27)

### Bug Fixes

* **agent-runtime:** 评测语料 FLAG 与文件名解耦（防答案泄露） ([24880df](https://github.com/nolotus/bun-nolo/commit/24880dfc071676334a3dded8b686815dc6fca78a))


## 0.173.0-alpha.2 (2026-10-27)

### Bug Fixes

* **agent-runtime:** 超预算图片只记已投递，未投递可续取且不破坏前缀 ([7b4e8e9](https://github.com/nolotus/bun-nolo/commit/7b4e8e9c7564ce5d63a7804a67333d79d2c7be0c))


## 0.173.0-alpha.1 (2026-10-27)

### Features

* **agent-runtime:** Gemini 原生通道注入工具图片 ([4ee3c55](https://github.com/nolotus/bun-nolo/commit/4ee3c55610d165b03a8aeff98e50e41b4818a0b9))


## 0.172.0-alpha.3 (2026-10-27)

### Bug Fixes

* **connector:** 截图摘要统一为 [screenshot WxH NKB → path]，归属标签可提取路径 ([f9245df](https://github.com/nolotus/bun-nolo/commit/f9245df9d85aaaad20376b9f01f57cf033241974))


## 0.172.0-alpha.2 (2026-10-27)

### Bug Fixes

* **agent-runtime:** 让 agent 声明的 hasVision 真正到达运行时 + 图片归属标签 ([82c1fe4](https://github.com/nolotus/bun-nolo/commit/82c1fe4a8d413c8039053fbdbfddb32ed878ed62))


## 0.172.0-alpha.1 (2026-10-27)

### Features

* **agent-runtime:** OpenAI Chat Completions 通道注入工具图片（B1） ([4ed5d49](https://github.com/nolotus/bun-nolo/commit/4ed5d49125f29765c5c2e0e56c0854e6941a3f02))

### Bug Fixes

* **agent-runtime:** 去掉 toolImages/openAiToolImages 的 node:crypto（web bundle 可达） ([f432f19](https://github.com/nolotus/bun-nolo/commit/f432f190d3eb0af4bcf17921970d5fc2b2bc48dc))


## 0.171.0-alpha.1 (2026-10-27)

### Features

* **agent-runtime:** 工具结果可携带图片（切片1：Anthropic 通道 + read_image + 护栏） ([dd6d6a6](https://github.com/nolotus/bun-nolo/commit/dd6d6a6b9b45f9724f23f27ff23cc62f1609e038))

### Bug Fixes

* **tools:** read_image 真正进入请求面，并按后端可执行能力过滤 ([3287ad4](https://github.com/nolotus/bun-nolo/commit/3287ad46ad7e3682bf9a083ae8d124d97fea5545))


## 0.170.0-alpha.1 (2026-10-27)

### Features

* **llm:** deepseek-flash 默认改走 LithosAI，失效回落官方 ([7bc15cd](https://github.com/nolotus/bun-nolo/commit/7bc15cd21727182c01d108eb2a0fab1206147465))


## 0.169.0-alpha.2 (2026-10-26)

### Bug Fixes

* **cli:** 终止身份容差按基准来源分级（自报 2s / spawn 30s） ([fd148ea](https://github.com/nolotus/bun-nolo/commit/fd148eab6f62f6f99c68b74d2940847e003f4bb7))
* **cli:** 身份基准改子进程自报，Windows 子 run 不再被身份探测卡死 ([3e31ddf](https://github.com/nolotus/bun-nolo/commit/3e31ddfa407564e15c7a79558f0b2b6d12fe299d))


## 0.169.0-alpha.1 (2026-10-26)

### Features

* **ai:** make commit review gate configurable under auto-review ([7bfeed3](https://github.com/nolotus/bun-nolo/commit/7bfeed33ef5d54539ca05592c930ba99a035b649))

### Bug Fixes

* **cli:** resolve windows process start time and child entrypoint ([ae7771d](https://github.com/nolotus/bun-nolo/commit/ae7771d86ad3620e0debd80c79a60def81ec58a3))


## 0.168.0-alpha.2 (2026-10-26)

### Bug Fixes

* **core:** 允许 HTTP_PORT=0（OS 分配临时端口），修 48631ef0d 引入的回归 ([9c6a90c](https://github.com/nolotus/bun-nolo/commit/9c6a90c14e715b0c5b49017816ad16bf46d62333))
* **server:** HTTP_PORT 缺失时 fail-closed，不再静默退到 80 ([48631ef](https://github.com/nolotus/bun-nolo/commit/48631ef0d541582e9c633ba2051c8bc1b36c8301))


## 0.168.0-alpha.1 (2026-10-26)

### Features

* **ai:** Explore 创作者目录与作者名快照 ([3e8d2a5](https://github.com/nolotus/bun-nolo/commit/3e8d2a5d8b690993d69f416cf1f3ab6f6bc85cb1))

### Bug Fixes

* **ai:** 插件配置页不再把空间共享连接当成个人已连接 ([cd7be41](https://github.com/nolotus/bun-nolo/commit/cd7be41633c3ee9ac3b6faeea0bca2a5ebc8d9a0))


## 0.167.0-alpha.1 (2026-10-26)

### Features

* **cloud-plugins:** serve connections by grant, drop the organization scope ([e6a7a6f](https://github.com/nolotus/bun-nolo/commit/e6a7a6ff8f8bf92e51717e5c5dee2d8fb1c7942b))
* **plugins:** make data-source tools opt-in per user, off by default ([6df08fb](https://github.com/nolotus/bun-nolo/commit/6df08fb1ebbfff61304ccbcd5703c95569aee304))


## 0.166.0-alpha.1 (2026-10-26)

### Features

* **email:** 邮件偏好独立设置页 + 用户可设余额提醒门槛 + 删除静默 ([a8d5404](https://github.com/nolotus/bun-nolo/commit/a8d5404b7c6f42efaee08dd4e5e7d1254c33ab6c))


## 0.165.0-alpha.1 (2026-10-26)

### Features

* **agent:** list and probe cloud resources from the tool surface ([f6d151d](https://github.com/nolotus/bun-nolo/commit/f6d151d4dfbef350a0d3b9ae176f4bb365eae248))
* **cli:** TUI 收到部署事件后响铃并在状态区提示 ([d47a1e9](https://github.com/nolotus/bun-nolo/commit/d47a1e9c8567be537a3d210242fbc419f1e64f63))
* **cli:** TUI 收藏失败可见化 + 部署生效 watcher ([6e70c03](https://github.com/nolotus/bun-nolo/commit/6e70c034e2bbd8c8851e811a667645eaafceaae8))
* **cloud-plugins:** add docker and cloudflare platform spec registry ([a6b00ee](https://github.com/nolotus/bun-nolo/commit/a6b00eec48ba78d697b104b3b67ec6d538afcee3))
* **cloud-plugins:** register cloud_exec behind explicit opt-in ([b2a263d](https://github.com/nolotus/bun-nolo/commit/b2a263daffb6483aa2494fafe6648f960b02e9c4))
* **cloud-plugins:** register gcp, vultr, hetzner and digitalocean ([8406aa6](https://github.com/nolotus/bun-nolo/commit/8406aa6c6813dd6a3217830959e842009afce35b))
* **context:** 上下文占用口径统一：权威 input 优先、实时更新、未知窗口不假装真值 ([7cdb6c7](https://github.com/nolotus/bun-nolo/commit/7cdb6c70fb0b5d1666e101fbe20e513df8526374))
* **explore:** wire docker and cloudflare cards into the plugin page ([de1a124](https://github.com/nolotus/bun-nolo/commit/de1a12438e544da14776f6fa6d8c09b93f40781e))
* **ops:** detect email routes whose mailbox owner is gone ([9691ef1](https://github.com/nolotus/bun-nolo/commit/9691ef168aa00718fdec152f02eabe2accebead7))

### Bug Fixes

* **agent:** 公开 agent 缺 DB 记录时可解析（收藏/TUI 可见） ([eadcd78](https://github.com/nolotus/bun-nolo/commit/eadcd78f41d0eb132b0d264938ebd445b87e108a))
* **cli:** 修复 crypto-js 子路径在 Node ESM 下无法解析导致的启动崩溃 ([41dc5ee](https://github.com/nolotus/bun-nolo/commit/41dc5ee1a18da0e2810e0292e6279d2a9a106bf2))
* **cli:** 凭证冷却按 owner 隔离，失败原因细分并透传，listAgents 四态化 ([cee6385](https://github.com/nolotus/bun-nolo/commit/cee6385a91552135d9b712393e0f1b843f5efce0))
* **cli:** 发布链加产物级 Dynamic require 门，并把 crypto-js/detect-libc 也改 external ([75b3421](https://github.com/nolotus/bun-nolo/commit/75b3421abc37a06d99fb886757e9038e2959e39d))
* **cli:** 恢复 usage 合并的计费口径，占用改走「最近一次 provider input」 ([6186a78](https://github.com/nolotus/bun-nolo/commit/6186a7871ef6c7a8fd38ffe2904ce736673d4d51))
* **cli:** 把 pino 与 clipboardy 保持为发布 external，修复 Node 26 启动崩溃 ([225adeb](https://github.com/nolotus/bun-nolo/commit/225adeb9ddf2d9fa8547afa166eced70bef169f2))
* **cli:** 按上游语义分级 429/额度失败，区分容量饱和、额度耗尽与普通限流 ([cd85bea](https://github.com/nolotus/bun-nolo/commit/cd85bea6653eac51609924e245ae2b61c1de1ba2))
* **database:** 阻止 chat-proxy 角色抢走共享 LevelDB 锁 ([d92e38f](https://github.com/nolotus/bun-nolo/commit/d92e38f06e025f37c74f363d6e61c9de03672447))
* **docker:** confirm a cloud sandbox stop with backoff ([5f9b980](https://github.com/nolotus/bun-nolo/commit/5f9b98002061771f0d664b1692b25c74f2af77a6))
* **email:** stop blocking bind on route readiness probe ([8406683](https://github.com/nolotus/bun-nolo/commit/840668355f55fbb9c83cb2fed30e9bde55df0e12))
* **release:** restore the cli version to the highest reachable alpha tag ([41e612e](https://github.com/nolotus/bun-nolo/commit/41e612e0cedecacf73eec14727b102459bfb0450))
* **release:** 修复合并引入的16处回归并纠正过时断言 ([5a28b77](https://github.com/nolotus/bun-nolo/commit/5a28b779c57fa56f431ea5eb1dfabc547ac34171))
* **security:** drop the unused zod declaration from the cli ai stub ([2e6349a](https://github.com/nolotus/bun-nolo/commit/2e6349abc6ce79ac071818c4d14075acc3199243))
* **yahoo-finance:** suppress survey and historical notices ([605cb47](https://github.com/nolotus/bun-nolo/commit/605cb470e000083f7e846554528085cb01f043cb))


## 0.158.0 (2026-10-26)

### Bug Fixes

* **cli:** crypto-js 子路径导入补 `.js`，修复 Windows 上 `nolo` 启动即崩（Node 的 ESM 解析不补扩展名，bun 会补）
* **cli:** 发布产物门校验裸子路径能被 Node 解析（exports map / 扩展名 / 未安装 fail-closed）
* **cli:** 发布冒烟用真实 Node 加载 TUI 根 chunk，覆盖「非 TTY 走帮助分支」碰不到的 TUI 命令图


## 0.157.0 (2026-10-25)

### Features

* **instabox:** 低内存自动分流到 Instabox 与探索插件绑定 ([0b51db2](https://github.com/nolotus/bun-nolo/commit/0b51db2167725e7b19307fb0f01dcb12eb9f4f08))

### Bug Fixes

* **cli:** fail instabox preparation before any host fallback ([22fa7bf](https://github.com/nolotus/bun-nolo/commit/22fa7bf156900230cbbf4d57c8b88dd39d641aaa))
* **cli:** keep isolated runs on one NOLO_HOME so lock paths cannot diverge ([3c0bedf](https://github.com/nolotus/bun-nolo/commit/3c0bedfae8ccdcf7f9f038556ede877f6ccc9da0))
* **instabox:** 免费层不因缺容量字段被拒建机 ([b951dec](https://github.com/nolotus/bun-nolo/commit/b951dec7c4c99de9677b4c51a89590ff9526ce71))
* **tools:** take runtime identity from the trusted context only ([148a4e1](https://github.com/nolotus/bun-nolo/commit/148a4e1255987ec239995276a790967ea6397f93))


## 0.156.0 (2026-10-24)

### Features

* **agent:** startAgentRun schema 暴露任务预算参数 ([1967162](https://github.com/nolotus/bun-nolo/commit/19671626b87f181eb4d69e85e15fa174c734ecb7))
* **ops:** detect email routes whose mailbox owner is gone ([c069c57](https://github.com/nolotus/bun-nolo/commit/c069c570ef06b19940c206ff46015606842b7a89))
* **runtime:** 子任务加硬预算，超限优雅终止并交中间结论 ([67ea036](https://github.com/nolotus/bun-nolo/commit/67ea036b2d8ff64111c94056e51d5529d67169ba))

### Bug Fixes

* **email:** stop blocking bind on route readiness probe ([07622d2](https://github.com/nolotus/bun-nolo/commit/07622d2ac238fac687b70bc10a1777411d816b90))
* **server:** 准入去掉启动时间窗口，仅以 draining 判定部署期 ([c07bd25](https://github.com/nolotus/bun-nolo/commit/c07bd25d4292902b24a58443d7c3218a1585138e))
* **server:** 部署退场时通知连接器重连，准入窗口内返回可重试 503 ([e531674](https://github.com/nolotus/bun-nolo/commit/e531674cd811e5ed377cf1bae7d3ec30d6d8a7a8))


## 0.155.0 (2026-10-24)

### Features

* **ops:** detect email routes whose mailbox owner is gone ([9691ef1](https://github.com/nolotus/bun-nolo/commit/9691ef168aa00718fdec152f02eabe2accebead7))

### Bug Fixes

* **email:** stop blocking bind on route readiness probe ([8406683](https://github.com/nolotus/bun-nolo/commit/840668355f55fbb9c83cb2fed30e9bde55df0e12))


## 0.154.2 (2026-10-24)

### Bug Fixes

* **cli:** 代理准入 403 改为有界重试，500 交回服务端 ([92024bd](https://github.com/nolotus/bun-nolo/commit/92024bdc40a7a4800ce8beaf9ad6574e4561349e))


## 0.154.1 (2026-10-24)

### Bug Fixes

* **cli:** 更新清理失败不再误报失败，本地下载补时限 ([b1f673f](https://github.com/nolotus/bun-nolo/commit/b1f673fc66e9a27047bce3f9d9dd0a6098533a64))


## 0.154.0 (2026-10-24)

### Features

* **ai:** MiniMax 官方模型规范化接入模型表与上下文真值 ([be3a982](https://github.com/nolotus/bun-nolo/commit/be3a982dc05e87df6d06eec61ddb01c0abe9c263))
* **ai:** 放行 MiniMax 官方端点流式 usage 采集选项 ([1f7fdbf](https://github.com/nolotus/bun-nolo/commit/1f7fdbf873e897643c7637bade2e021887d760f0))
* **chat:** 上下文占用三态展示 + 用量入口移出空抽屉栏 ([b03202f](https://github.com/nolotus/bun-nolo/commit/b03202fdd28f9a2c5644f06de0ae63c2a366b7b2))
* **cli:** run turn 结束归还堆页并提示本机内存 ([d6974ab](https://github.com/nolotus/bun-nolo/commit/d6974abe6a784b9a04c2d72300f4061ba2dcfd5d))

### Bug Fixes

* **agent-runtime:** shell 输出超限改为排空落盘并收紧驻留上限 ([a5e25e9](https://github.com/nolotus/bun-nolo/commit/a5e25e9211f5be6cbde548418fdc0038c5819085))
* **agent-runtime:** 显式 cwd 与沙盒后端互斥并补派发落点提示词块 ([64f40fd](https://github.com/nolotus/bun-nolo/commit/64f40fd468c8a4011d204dd4138b5b65d3952159))
* **ai:** 图片能力按实际发送通道判定，降级不再静默丢图 ([ba9d769](https://github.com/nolotus/bun-nolo/commit/ba9d76907967f91be046325f1c0a1ada4a52556b))
* **cli:** nolo update 独立二进制改为可验证的原子替换，并拒绝降级 ([c8110df](https://github.com/nolotus/bun-nolo/commit/c8110df092b71c6c71dff4852881137937c43700))
* **cli:** 发布链加产物级 Dynamic require 门，并把 crypto-js/detect-libc 也改 external ([5349b11](https://github.com/nolotus/bun-nolo/commit/5349b1176c9e59e8c7a8d3c8a46c592d2cc5f804))
* **cli:** 安装器断点续传与失败后保留进度 ([4b1f077](https://github.com/nolotus/bun-nolo/commit/4b1f077e0a87a3fc96b5d9522c30b982a7b01097))
* **cli:** 把 pino 与 clipboardy 保持为发布 external，修复 Node 26 启动崩溃 ([a5759f6](https://github.com/nolotus/bun-nolo/commit/a5759f62cb659f9da36c02d58abdd0ec24844654))
* **release:** 主题引导下沉 app 包并补投影白名单 ([f03afd1](https://github.com/nolotus/bun-nolo/commit/f03afd108471216cedc8177245d240ee53f59eee))


## 0.153.2 (2026-10-24)

### Bug Fixes

* **cli:** 发布链加产物级 Dynamic require 门，并把 crypto-js/detect-libc 也改 external ([75b3421](https://github.com/nolotus/bun-nolo/commit/75b3421abc37a06d99fb886757e9038e2959e39d))


## 0.153.1 (2026-10-24)

### Bug Fixes

* **cli:** 把 pino 与 clipboardy 保持为发布 external，修复 Node 26 启动崩溃 ([225adeb](https://github.com/nolotus/bun-nolo/commit/225adeb9ddf2d9fa8547afa166eced70bef169f2))


## 0.153.0 (2026-10-23)

### Features

* **agent-runtime:** add client for credential exec broker ([0cb23e6](https://github.com/nolotus/bun-nolo/commit/0cb23e6b96328fac40e4d9db0460911c70d896e6))
* **agent-runtime:** add credential exec broker skeleton ([e0c4e10](https://github.com/nolotus/bun-nolo/commit/e0c4e1086770eee7782ed06b32c2efa63f048266))
* **agent-runtime:** execShell 支持显式任务标签 label ([5110663](https://github.com/nolotus/bun-nolo/commit/51106636b535a70d1f752052250db133d909af34))
* **agent-runtime:** wrap credential exec client as a tool handler ([773dd55](https://github.com/nolotus/bun-nolo/commit/773dd5596985ed823485497cf820ff902493e037))
* **agent:** point credential discovery at secret list --json ([2561bfa](https://github.com/nolotus/bun-nolo/commit/2561bfa130c58afa41d6bba77b223bb033372684))
* **agent:** route credential handling to nolo secret ([f1403aa](https://github.com/nolotus/bun-nolo/commit/f1403aa0640e04b002cc90e089f0267be4cdc58f))
* **ai:** Exa 提为第一搜索源并接通定档信号 ([9efb0ca](https://github.com/nolotus/bun-nolo/commit/9efb0cae785643cb7beb0c24721780b6d7d4c677))
* **ai:** 同步 Exa 3.0 检索档位与自动定档 ([8dded82](https://github.com/nolotus/bun-nolo/commit/8dded824e559e93c0095f03fd1dcfbc492eeb252))
* **ai:** 实现请教模式、顾问档广场条目与分档计费平替 ([b0c1f14](https://github.com/nolotus/bun-nolo/commit/b0c1f14ec28c32ab2812481844bddc5399540d48))
* **ai:** 新增共享上下文占用口径模块 ([0441cf6](https://github.com/nolotus/bun-nolo/commit/0441cf637c53717b44d772a104d52535e68215a5))
* **audit:** add credential use audit contract ([b48a0ad](https://github.com/nolotus/bun-nolo/commit/b48a0ad6019523ebb8847c62f8a4e5e0afa439ca))
* **audit:** let buildExecutionAuditRecord carry credential uses ([d274e24](https://github.com/nolotus/bun-nolo/commit/d274e249f93a90da94f2101f85c72a1a5fd204d6))
* **build:** web 产物注入 CLI 版本，去掉第二份硬编码真值 ([f7e3ab6](https://github.com/nolotus/bun-nolo/commit/f7e3ab61de9ced74daf7922d0f956242a99a08e5))
* **cli:** add --json to nolo secret list ([8dfb142](https://github.com/nolotus/bun-nolo/commit/8dfb142883fa9c7898be38f7ec0b683b5836d553))
* **cli:** nolo ci status —— 部署状态的可查出口 ([4f52dc0](https://github.com/nolotus/bun-nolo/commit/4f52dc0e281b6f5e1b977fe52d15e04dd42d9ebd))
* **cli:** support controlled secret bindings from inbound credential vault ([f3b7a9a](https://github.com/nolotus/bun-nolo/commit/f3b7a9aee08e7a787e3e41226b3c3985adc9c4c3))
* **cli:** TUI 内容区增加左右 1 列呼吸留白，滚动条保持贴最右侧 ([c2637a2](https://github.com/nolotus/bun-nolo/commit/c2637a29fdd40e0a13b46367042ca0df0c831e15))
* **cli:** TUI 状态栏显示最近一次部署 ([ad5f632](https://github.com/nolotus/bun-nolo/commit/ad5f6320e67505348e9d85bd8ba8875296bec15a))
* **cli:** 支持通过 cli-local 派发通道运行 instabox 沙盒任务 ([47c6b55](https://github.com/nolotus/bun-nolo/commit/47c6b55ca63e1db4a334c051c3718e61060f207a))
* **credentials:** add local secret resolver for the exec broker ([1e89fae](https://github.com/nolotus/bun-nolo/commit/1e89fae2f2bb14cdb12aad2756949cadfbd03783))
* **desktop:** 多本地项目文件夹绑定 Dialog cwd，Space 不再持有工作目录 ([3024e9c](https://github.com/nolotus/bun-nolo/commit/3024e9c91a389a7a2188e01bb94123f133a286ca))
* **docker:** 可选 empty 工作区模式（跳过整仓打包）与阶段诊断 ([67d1903](https://github.com/nolotus/bun-nolo/commit/67d19033ef6d1f743d341d1b8ee31a6a1ce53a1c))
* **explore:** Explore 改由 ?category= 驱动，七分类统一入口 ([d4a41d4](https://github.com/nolotus/bun-nolo/commit/d4a41d44544c4b97d830bf3c29394f8033db67b1))
* **home:** Home 增加「分类」视图（旧式类型筛选 + 全部内容列表） ([75c5d91](https://github.com/nolotus/bun-nolo/commit/75c5d91c586b2fc5177cb6e531850b9121326c31))
* **home:** Work 列表复用侧栏条目，空分组不占位，第三组改称「已完成」 ([84e85ca](https://github.com/nolotus/bun-nolo/commit/84e85cabb60c62cb131a1a7e1967c31b93bb81be))
* **home:** 用「其他内容」类型分组取代独立「分类」视图 ([1e67591](https://github.com/nolotus/bun-nolo/commit/1e675911025e3b6e1a00e563971daa55f7162517))
* **instabox:** 固定工作目录 + 结构化文件工具桥 + 释放状态机 ([1656c13](https://github.com/nolotus/bun-nolo/commit/1656c1382469d704d91df44e75240c78da028c2a))
* **instabox:** 支持原生 stdin（≤1 MiB，按 UTF-8 字节计） ([a9ae76e](https://github.com/nolotus/bun-nolo/commit/a9ae76ebb0c263294ed956846ac5b1923bef3892))
* **navigation:** 44px rail with promoted favorite shortcuts ([a888e23](https://github.com/nolotus/bun-nolo/commit/a888e23947ec61da8d0dc72b8ead480920bc5ff1))
* **navigation:** Home Work 与 Projects 视图就绪，Rail 底部收敛用户入口 ([85e39bd](https://github.com/nolotus/bun-nolo/commit/85e39bddb8028df41f9467657f4f02f1be139a83)), closes [#169](https://github.com/nolotus/bun-nolo/issues/169)
* **navigation:** Home 单一内容区、Rail 搜索与 Project 作用域 ([f2baadf](https://github.com/nolotus/bun-nolo/commit/f2baadff8267a1e136440f6d71c6c0bbd23ef595))
* **navigation:** Navigation V2 首批切片——独立查询状态机与面板目标空间路由 ([c19d947](https://github.com/nolotus/bun-nolo/commit/c19d94777906393399e99b49f2375262cbacfbc3))
* **navigation:** paginated Work history with authorized shared Space dialogs ([7037edc](https://github.com/nolotus/bun-nolo/commit/7037edc1ef816e4fea63dd593e30af7b85aa90e6))
* **navigation:** Rail 与 Context 分离，Rail 改为路由驱动 ([85b500e](https://github.com/nolotus/bun-nolo/commit/85b500e0de3d89c8b324b65cde535dd6a1f5aa3f)), closes [#168](https://github.com/nolotus/bun-nolo/issues/168) [#168](https://github.com/nolotus/bun-nolo/issues/168) [#7773](https://github.com/nolotus/bun-nolo/issues/7773) [#7772](https://github.com/nolotus/bun-nolo/issues/7772)
* **navigation:** Work 视图三分组预览接入真实运行状态 ([8b78a07](https://github.com/nolotus/bun-nolo/commit/8b78a07a632d175c9208994373480a63a160d462))
* **prompt:** 新增系统层平台风控纪律静态指令块 ([f78bc09](https://github.com/nolotus/bun-nolo/commit/f78bc095f220fcba1a81977776a14172bcd516f0))
* **release:** CLI 二进制 CDN 版本化，回滚不再需要重建旧包 ([e6da42c](https://github.com/nolotus/bun-nolo/commit/e6da42cac9fdffc0af6292cf2f03bf22bfd4eade))
* **release:** CLI 发布支持版本注入，并用 bun 取代 node 跑 esbuild ([7471018](https://github.com/nolotus/bun-nolo/commit/74710183b8decf6329cd425ec9ff3cc6d8bd28b4))
* **tui:** split permission confirmations into local and remote grants ([c3721d8](https://github.com/nolotus/bun-nolo/commit/c3721d877c52c02e7c81b8086e80d1226b77d57c))
* **work:** 最近工作列表改版并修复历史加载可靠性 ([b32ac90](https://github.com/nolotus/bun-nolo/commit/b32ac9019e9b88c6f3f3cd0e811d42e77da90c79))

### Bug Fixes

* **agent-runtime:** ask_user 规则改为只传 id/label，并写明按字节判长度 ([6a07259](https://github.com/nolotus/bun-nolo/commit/6a07259a92d9570955d12ab0dd7c251d6c8b7382))
* **agent-runtime:** ask_user 调用规范改为结构定额，防参数截断 ([d6828c1](https://github.com/nolotus/bun-nolo/commit/d6828c1c9564122cf1c96e6c21795105598fe48b))
* **agent-runtime:** unify response guidance across runtime surfaces ([bc63faa](https://github.com/nolotus/bun-nolo/commit/bc63faae8f42127dc4da706bac08916c4822a023))
* **agent:** minimax-api 预设默认改用 MiniMax-M3.1-Flash 并为旧 id 加兼容指向 ([4b67701](https://github.com/nolotus/bun-nolo/commit/4b67701ca3a514ba4112a68f461443f6a3488c98))
* **ai:** agent-loop 路径上报权威 token 以让占用实时更新 ([5b08cfb](https://github.com/nolotus/bun-nolo/commit/5b08cfbbd046a84459ab0fd1644c4eea11a300e7))
* **app-detail:** 修复详情页 URL 规范化回环导致地址栏来回变且不跳转 ([7c213e4](https://github.com/nolotus/bun-nolo/commit/7c213e48da2e2bb55e4c4aaa210b6dc89aca84c3))
* **auth:** Web 端凭据双轨支持与生命周期做减法 ([3626d7e](https://github.com/nolotus/bun-nolo/commit/3626d7eaf94f26ca2c8faaf20691364feb5501dd))
* **chat:** 上下文占用与累计计费分离并接上权威遥测 ([f473717](https://github.com/nolotus/bun-nolo/commit/f4737178996d203c1cc3bae4a23b075a7496f2d0))
* **chat:** 共享历史失败按来源归因，侧栏收敛为单条重试控件 ([cbde341](https://github.com/nolotus/bun-nolo/commit/cbde3419faa1b9eb00dd929daa628849ae79686f))
* **cli:** /compact 后占用按压缩结果重算并对齐权威到达口径 ([7afe103](https://github.com/nolotus/bun-nolo/commit/7afe103ed3a16235c4d401099d6f51cba461d350))
* **cli:** build shared docker execution boundary without server package ([e7f3f11](https://github.com/nolotus/bun-nolo/commit/e7f3f11190cbf578c0cd4fb66d627ec770327466))
* **cli:** context 芯片按真实上下文占用实时更新 ([e946280](https://github.com/nolotus/bun-nolo/commit/e94628016d761d13c427bd5a7de7cfaf03ecf265))
* **cli:** publish 构建不再把测试文件复制进 dist ([a8690b0](https://github.com/nolotus/bun-nolo/commit/a8690b0355d10d7b33952fc3318647ab3dd2e434))
* **cli:** resolve shared child shell approval owner from runtime record ([ee2b3a4](https://github.com/nolotus/bun-nolo/commit/ee2b3a4090060093ec4ca5142c2631255164e69b))
* **cli:** 删除 4 处零引用死代码包并移除 3 个地图依赖 ([f60009d](https://github.com/nolotus/bun-nolo/commit/f60009da2f152f22329be3a2c4404ad12dd7144a))
* **cli:** 恢复 usage 合并的计费口径，占用改走「最近一次 provider input」 ([8c3497d](https://github.com/nolotus/bun-nolo/commit/8c3497d04a2f9e173e2165918b43b3c6460a037e))
* **cli:** 沙盒 run 终态导出能回收 .worktrees 里的改动 ([06c879e](https://github.com/nolotus/bun-nolo/commit/06c879ee09369b1637b98a94e968c7258f456da6))
* **compaction:** 备用摘要两模型独立尝试预算 ([d830bb7](https://github.com/nolotus/bun-nolo/commit/d830bb7a064ddfdb308659ef03a30ed72fdeb415))
* **compaction:** 少量超大消息允许安全前缀恢复 ([1403237](https://github.com/nolotus/bun-nolo/commit/1403237787fec9c1e84bdc1689c64d262732fce0))
* **compaction:** 摘要锚点跨端兼容与失败退避计时 ([7eebeac](https://github.com/nolotus/bun-nolo/commit/7eebeac507848cdba7d6ed3cfa63d766189c266f))
* **database:** 共享 Space 历史端点恒 400，删除 body 准入协议 ([c4f3c54](https://github.com/nolotus/bun-nolo/commit/c4f3c5477228ddf4ba23f9136bc94d8d83484018))
* **database:** 已知记录归属只问该来源并消除消息读取的全库扫描退化 ([03b8ae2](https://github.com/nolotus/bun-nolo/commit/03b8ae2c21b626a1a8b4dd5da783e35660f33d7d))
* **database:** 收紧共享历史终态判定，避免非 400 故障清空来源数据 ([be66269](https://github.com/nolotus/bun-nolo/commit/be6626990868e543c296201cb2290d6b6cf03ed3))
* **desktop:** shorten browser stub chunk names below the tar path limit ([5643588](https://github.com/nolotus/bun-nolo/commit/564358871ea06eda5fc9a770841617e8804614ae))
* **home:** Web 端「项目」视图给出说明而不是空白内容区 ([d0c2194](https://github.com/nolotus/bun-nolo/commit/d0c2194c6341706cd3bc4f1ca6df8ca072a4a0c3))
* **identity:** isolate cloud lazy imports from public client builds ([6f5e93a](https://github.com/nolotus/bun-nolo/commit/6f5e93af4fb6e07c3afcd636d51b5f7a9037d567))
* **instabox:** 修正文件桥根目录与探针判定（真机 probe_failed） ([5217021](https://github.com/nolotus/bun-nolo/commit/5217021479fddc3780615d1cf54b0af548c75fb3))
* **navigation:** Rail 底部弹层按可用空间择向展开并限制高度 ([1e36e8b](https://github.com/nolotus/bun-nolo/commit/1e36e8b0f54471c11e4d2067f32f5a2a1701ecb9))
* **navigation:** 修复 Rail 弹层向下展开时高度塌缩 ([fd23793](https://github.com/nolotus/bun-nolo/commit/fd23793d613fffb697df60f158f1b2dfdbd550e6))
* **navigation:** 修复收藏误删、共享 401 过度清空与 Work 漏掉本地对话 ([f2049ab](https://github.com/nolotus/bun-nolo/commit/f2049ab14fce12c174c100d9814f3ff9fe9a570a))
* **navigation:** 折叠只隐藏 Context，保留常驻 48px Rail ([4efac05](https://github.com/nolotus/bun-nolo/commit/4efac05ba4721482a9d1e1139ae54fe3b1146936))
* **navigation:** 让 Space 侧边栏在 Context 列内滚动，控件吸顶不遮挡内容 ([6a591ca](https://github.com/nolotus/bun-nolo/commit/6a591cad690b3023691b76bb9ebf398ed853e52d)), closes [#198](https://github.com/nolotus/bun-nolo/issues/198)
* **release:** CLI 版本守卫改为守注入链路，修复上一提交引入的发布回归 ([095a71f](https://github.com/nolotus/bun-nolo/commit/095a71f83023bac40e1b30173dfe723ca9d326e6))
* **release:** CLI 版本真值收敛到单一来源，修复 6 处被注入改造打红的检查 ([40994a0](https://github.com/nolotus/bun-nolo/commit/40994a01b6d40bba7278d1f01168968f41e9a8a6))
* **release:** 修复合并引入的16处回归并纠正过时断言 ([5a28b77](https://github.com/nolotus/bun-nolo/commit/5a28b779c57fa56f431ea5eb1dfabc547ac34171))
* **routing:** 修复同批次多写入者覆盖查询参数导致地址栏闪回 ([2b5f3ac](https://github.com/nolotus/bun-nolo/commit/2b5f3acaa53ccbca31dd01531968cbd574c692c3))
* **security:** unify credential environment judgement ([8f7056b](https://github.com/nolotus/bun-nolo/commit/8f7056b13240d66bf8ef291d17f1f2396f27f71c))
* **server:** agent 的 apiKeyRef 在写入时归一化后再落库 ([7ecc7cd](https://github.com/nolotus/bun-nolo/commit/7ecc7cd5f3bbffa55c1a5d05bc51c5bd766e4a24))
* **server:** 非法 OAuth provider ref 不再误报成「作者未同步凭据」 ([efa9fd5](https://github.com/nolotus/bun-nolo/commit/efa9fd5b1b7775d331408ec69df0967dcf60a700))
* **settings:** publish account chat preferences synchronously and avoid stale completion writes ([#186](https://github.com/nolotus/bun-nolo/issues/186)) ([2705801](https://github.com/nolotus/bun-nolo/commit/27058011554df41b2af7a5f194531fc50815418e))
* **settings:** serialize per-account Settings writes and test failure recovery ([#187](https://github.com/nolotus/bun-nolo/issues/187)) ([a164b9f](https://github.com/nolotus/bun-nolo/commit/a164b9f7cd1a8937de009337db3aa4db198942d2))
* **settings:** 服务端权威回显世代与登出态 toggle 反馈 ([bb5eb66](https://github.com/nolotus/bun-nolo/commit/bb5eb662288a725266af4be3f7d15d7aed22a3c0))
* **settings:** 消除 chat display owner 的渲染期 setAccount ([85bdead](https://github.com/nolotus/bun-nolo/commit/85bdead8bfdb746dd159e6ff13c1ff55e72a799a))
* **settings:** 用本地意图世代守卫 settings hydrate ([e602b91](https://github.com/nolotus/bun-nolo/commit/e602b9173738d836a33f5b939527e2d79bbd889b))
* **settings:** 设置写失败可见、有界重试与权威对账 ([15f2590](https://github.com/nolotus/bun-nolo/commit/15f259018cb4a6291bc725ff0d9ffd9d7c98a525))
* **style:** 提升fluid hover行的特异性以胜过StyleX原子类 ([82876e3](https://github.com/nolotus/bun-nolo/commit/82876e36d770654cba0ee91ed9834087e0e3cbab))
* **table:** 当前表判定改用 dbKey，恢复老 schema 表的只读展示 ([6d72d4b](https://github.com/nolotus/bun-nolo/commit/6d72d4bcbc9e4f7abb56982ef9bd8c7fdb7cac2f))
* **theme:** let read-only appearance consumers render on unbound stores ([c2146bc](https://github.com/nolotus/bun-nolo/commit/c2146bc8b257f47656d1b943419d1faa33378130))
* **tui:** hide CI and context chips from status line ([53f9e86](https://github.com/nolotus/bun-nolo/commit/53f9e8684dc426af2afaed01a03e69bdb9b4e3f5))
* **tui:** honor origin auto mode for child shell approvals ([14fd5c0](https://github.com/nolotus/bun-nolo/commit/14fd5c0357ebf82e9d4083e96a941a0cc682ab0c))
* **tui:** restore adaptive context status and label process notice origins ([d841043](https://github.com/nolotus/bun-nolo/commit/d8410436d610cf818400c88e6ffce10acf8de4ce))

### Performance Improvements

* **sidebar:** 侧边栏摘要行不再逐条读取完整实体 ([ce6be26](https://github.com/nolotus/bun-nolo/commit/ce6be26b60fc4798f7c4416697d6c8f0ef46a85c))
* **web:** 主题与字体静态数据外置为带 hash 的静态资源 ([8671c0d](https://github.com/nolotus/bun-nolo/commit/8671c0d7c12bf12ec5cb3636a3fec05a1ccb38a5))


## 0.152.0

## 0.152.0 (2026-10-19)

### Features

* **context:** 上下文占用口径统一：权威 input 优先、实时更新、未知窗口不假装真值 ([7cdb6c7](https://github.com/nolotus/bun-nolo/commit/7cdb6c70fb0b5d1666e101fbe20e513df8526374))

### Bug Fixes

* **cli:** 恢复 usage 合并的计费口径，占用改走「最近一次 provider input」 ([6186a78](https://github.com/nolotus/bun-nolo/commit/6186a7871ef6c7a8fd38ffe2904ce736673d4d51))


## 0.151.0

## 0.151.0 (2026-10-19)

### Features

* **agent-run:** allow dispatching a run onto the host, behind explicit consent ([06931f8](https://github.com/nolotus/bun-nolo/commit/06931f80790659680cc1dfcd4324785b765740e4))
* **agent-run:** let loadSkill grant capability-pack tools to the current run ([cf8a891](https://github.com/nolotus/bun-nolo/commit/cf8a891c530097072303c45c10a8470f8c707529))
* **agent-runtime:** add bounded queue capacity and backpressure metrics to observation stream ([179e51a](https://github.com/nolotus/bun-nolo/commit/179e51a55954ed8d6953129a6003848127cd1fea))
* **agent-runtime:** add owner-origin execution contract ([afe99cf](https://github.com/nolotus/bun-nolo/commit/afe99cf8f4045f32aef46a80da403fb69b8b5a37))
* **agent-runtime:** Antigravity 接入 Gemini 4 Argon 占位映射 ([763f004](https://github.com/nolotus/bun-nolo/commit/763f0042c3c1d28b6a2bee450234dae392252404))
* **agent-runtime:** Cloudflare Containers execution backend ([73fc987](https://github.com/nolotus/bun-nolo/commit/73fc98724126abfd21dff3905d68eaa650da26e4))
* **agent-runtime:** Docker 配额核实解耦，本机通道免浏览器核实但仍记账 ([5042852](https://github.com/nolotus/bun-nolo/commit/50428529e4e2a33c0067f87463008504142337d8))
* **agent-runtime:** inject host environment facts into turn context ([9a38352](https://github.com/nolotus/bun-nolo/commit/9a3835218034cbae2d977f4e915f578918ca18a4))
* **agent-runtime:** let the Vultr VM backend accept oneshot tickets ([d251fe3](https://github.com/nolotus/bun-nolo/commit/d251fe3b71754b77446be7df6a8ba616750c0542))
* **agent-runtime:** report-only cloud slot reconciler ([225e37f](https://github.com/nolotus/bun-nolo/commit/225e37f0925891d39c9d7924a02bff180fd61b48))
* **agent-runtime:** RepoSource abstraction for github / builtin / bundle ([0623a13](https://github.com/nolotus/bun-nolo/commit/0623a13905b6f7f04654458b353ff07a192b4610))
* **agent-runtime:** Vultr instance execution backend (session class) ([56e857a](https://github.com/nolotus/bun-nolo/commit/56e857a1fcfb2ccf33e2b2286baa33513b950361))
* **agent-runtime:** wire explicit runtimeKey dispatch without silent fallback ([8f3356b](https://github.com/nolotus/bun-nolo/commit/8f3356b714407372d7e288fa9fc923479d14979b))
* **agent-runtime:** 产物存储与 run 收尾导出，修复真实 envelope 与截断误存 ([baeb104](https://github.com/nolotus/bun-nolo/commit/baeb1046c220b915c63c6e9435a273ab318649a0))
* **agent:** add AMR Link aggregator provider preset ([27d7295](https://github.com/nolotus/bun-nolo/commit/27d72957c619129184d9e46460a4961a4d71c14c))
* **agent:** add Claude Sonnet 5.5 to Anthropic presets and OAuth model table ([2ed502d](https://github.com/nolotus/bun-nolo/commit/2ed502d74e62a48dd16a9e895ad37f3b34899889))
* **agent:** add cwd to startAgentRun and prefer tool dispatch over shell ([300c143](https://github.com/nolotus/bun-nolo/commit/300c143316618603e4eae8bc3daee2778ec86f92))
* **agent:** add GPT-6.1 Sol to OpenAI presets and reasoning models ([d3a4b6f](https://github.com/nolotus/bun-nolo/commit/d3a4b6f3d057aa5168a115ab3f77502526e20977))
* **agent:** add Mistral subscription provider preset ([2f5f7e6](https://github.com/nolotus/bun-nolo/commit/2f5f7e6a7ec178130cd084e015387d11b3ef48f0))
* **agent:** add Together AI metered API preset ([f63cb2f](https://github.com/nolotus/bun-nolo/commit/f63cb2fe5a8096e009a7ba4e6b58f4b3fa8f2c47))
* **agent:** capture foreground execution id from stream ([2e2172a](https://github.com/nolotus/bun-nolo/commit/2e2172a4647ef21bf389139302eb5c81507a84e2))
* **agent:** define scoped persistent auto-review workflow semantics ([a82a628](https://github.com/nolotus/bun-nolo/commit/a82a6284fd79c69e80841b5767ef2f1c0290e764))
* **agent:** describe the upstream native wire in the custom provider call plan ([81ca206](https://github.com/nolotus/bun-nolo/commit/81ca2065dc5995ce28fda1c4b1156bcaad09c92b))
* **agent:** enhance prompt guidance for low cognitive load and oversight ([56a11c6](https://github.com/nolotus/bun-nolo/commit/56a11c6f5ae750667fc33f485c561d7c5990eb15))
* **agent:** honor an explicit apiKeyHeader on the native wires ([b0fcae2](https://github.com/nolotus/bun-nolo/commit/b0fcae2a7098cd0318c7593744f1b8e24c4a8d19))
* **agent:** isolate inbound credentials and block shell-based exfiltration ([15c7854](https://github.com/nolotus/bun-nolo/commit/15c78542329b372cb89473d71e359de83430aff4))
* **agent:** make anticipatory guidance an explicit principle ([58e97ec](https://github.com/nolotus/bun-nolo/commit/58e97ec761cdd5f962c2e963b8b14e7a5a5e486d))
* **agent:** merge startAgentRun cwd and dispatch guidance ([0014014](https://github.com/nolotus/bun-nolo/commit/0014014e69e6feed70e701d84e5b50a9e08d8c2d))
* **agent:** merge Together AI metered API support into alpha ([5ee4ecc](https://github.com/nolotus/bun-nolo/commit/5ee4ecc5d187c1889b5421fd0e1990fcce1107e3))
* **agent:** publish sub-agent run lifecycle events for the run panel ([958ee65](https://github.com/nolotus/bun-nolo/commit/958ee6556c726b3a4a6e79d1523e5506bd6c9e96))
* **agent:** share the custom native wire executor and wire the desktop runtime ([5bc6491](https://github.com/nolotus/bun-nolo/commit/5bc649176c04d8ab0dc4ef8ef87cd07256175bac))
* **agent:** show 5h/weekly subscription quota in the agent page, list and read ([e586091](https://github.com/nolotus/bun-nolo/commit/e58609184f83fc9a3709e04f44bc385b05b3b721))
* **agent:** show absolute quota reset time on the agent page ([44117c8](https://github.com/nolotus/bun-nolo/commit/44117c8033402fe560b1e13d41adacbce01bac80))
* **agent:** show the upstream plan badge for Mistral subscription agents ([6ba4244](https://github.com/nolotus/bun-nolo/commit/6ba424450bd5e24277e657e7ba139f04f8f3e3b6))
* **agent:** speed-aware agent selection with observed Claude timing ([6aa18e6](https://github.com/nolotus/bun-nolo/commit/6aa18e695fa2503fab6169752fa064499d2411ca))
* **agent:** startAgentRun 支持续跑 dialog，且历史不可用时 fail-closed ([1ec3eb3](https://github.com/nolotus/bun-nolo/commit/1ec3eb34bf9b5da4089c5f36d69fc74a37dcce35))
* **agent:** support Claude Haiku 5.5 and upgrade Claude Code version to 2.1.294 ([465fce9](https://github.com/nolotus/bun-nolo/commit/465fce98709992a2d74e2c190fed16800496955c))
* **agent:** support Claude Opus 5.5 OAuth subscription and CLI preset create flow ([b95b3af](https://github.com/nolotus/bun-nolo/commit/b95b3af08266670555bac7c2890e662db6c7a02c))
* **agent:** support Devin and Cursor subscription quota probing ([61add26](https://github.com/nolotus/bun-nolo/commit/61add26fcecf7ebc49ef8645661c1b93e182560a))
* **agent:** track foreground execution identity on client ([d3de935](https://github.com/nolotus/bun-nolo/commit/d3de9352bf15a28fd1dbc49ae3bbf7e2af6cab04))
* **agent:** wire the credential broker into the CLI and desktop adapters ([6d3482e](https://github.com/nolotus/bun-nolo/commit/6d3482e95dd8e93f505b0bd1a5349bfb3141b790))
* **agent:** 出站关联诊断（默认关闭，三条 seam 逐 attempt 配对） ([51c8c06](https://github.com/nolotus/bun-nolo/commit/51c8c06b219fc9b8f02719af108cd630e4f75e57))
* **agent:** 平台接入 Gemini 4 Argon 并下线 Gemini 3.1 Pro ([d784fcd](https://github.com/nolotus/bun-nolo/commit/d784fcd02375737aeaada0df68d49cd533558951))
* **agent:** 推理强度入口全面接入模型级真实档位 ([f1dd0a5](https://github.com/nolotus/bun-nolo/commit/f1dd0a5181a3e9480d9c11046872e1e0f2454c98))
* **agent:** 订阅通道 live 模型目录（devin-oauth）接入发现/CLI/创建表单 ([64e3c33](https://github.com/nolotus/bun-nolo/commit/64e3c33b44f68781a16d410f37977b3dcd915fbb))
* **ai:** add data-table capability pack and cli subtask fallback ([3088707](https://github.com/nolotus/bun-nolo/commit/3088707d46072be264ee5486dfff2956ac5d2724))
* **ai:** allow pure workspace-link node_modules in verified cleanup ([787edd1](https://github.com/nolotus/bun-nolo/commit/787edd10cd7a2f204f074d8372a4b4044aa4412a))
* **ai:** default to read, plan and delegate; allow same-credential fan-out ([04678bb](https://github.com/nolotus/bun-nolo/commit/04678bb3e688bcf1faa2fadd3a25b67d3792add8))
* **ai:** integrate listRuntimes tool and dynamic surface filtering ([8d78d6b](https://github.com/nolotus/bun-nolo/commit/8d78d6bb604f5e4a148c9e4f2fb6be2d841ac517))
* **ai:** let agents clean up verified-recoverable task leftovers directly ([0c86b3e](https://github.com/nolotus/bun-nolo/commit/0c86b3e24ab5a0b3e69bf2fdaa35bc38f378b99e))
* **ai:** make parallel dispatch the default at the system layer ([5259aa9](https://github.com/nolotus/bun-nolo/commit/5259aa922f56602dda694b249b891da436e440e7))
* **ai:** pick reviewers by model tier, not list position ([a4191bc](https://github.com/nolotus/bun-nolo/commit/a4191bcbe2e0cd683d69b0d606a9e398e1e5146e))
* **ai:** prefer short fast-tier sub-tasks in orchestration prompt ([48fdef5](https://github.com/nolotus/bun-nolo/commit/48fdef5d007b4609915697fdea324608e106f985))
* **ai:** split unconditionally and select agents by domain fit first ([c6cdc79](https://github.com/nolotus/bun-nolo/commit/c6cdc7958bc8447b43185f98c67426a1ffc7eece))
* **ai:** support self-delegation subagents with omitted agentKey ([e2f1d6e](https://github.com/nolotus/bun-nolo/commit/e2f1d6e5b4028fc496d6eedc31b7d36ed4f73b97))
* **ai:** 新增 auto-review 内置 skill，并把 review 合并细节收敛为指针 ([3d91137](https://github.com/nolotus/bun-nolo/commit/3d91137c77fd77963b1d937e5181073c83e8a366))
* **app:** apply the handoff OG card content and copy ([1409a65](https://github.com/nolotus/bun-nolo/commit/1409a65b7942ace264dcbd2c0c1f55e0119e7fb0))
* **app:** bring downloads, login and signup onto the home design ([17c1421](https://github.com/nolotus/bun-nolo/commit/17c1421ebb80c2c1a46a1a81731f45d49aef5be3))
* **app:** bring pricing, about, contact and guide onto the home design ([5771702](https://github.com/nolotus/bun-nolo/commit/5771702a3f5838f8ef6939646d79832934aa5ef6))
* **app:** night mode for the guest home and public pages ([474b6af](https://github.com/nolotus/bun-nolo/commit/474b6af5d714d4f9f786a4c110853e2e35b5dd09))
* **app:** redesign the guest home around a team that hands off work ([3e73900](https://github.com/nolotus/bun-nolo/commit/3e73900b8f31bc8df733b4d1ced8fcdf6518cf26))
* **app:** remove about and contact pages ([9535f40](https://github.com/nolotus/bun-nolo/commit/9535f40e8fddc835674ee2a01a73471531ef0ef1))
* **chat:** add server-owned Web foreground runner ([ab9c75f](https://github.com/nolotus/bun-nolo/commit/ab9c75f901bc164258ee7e61c095d58b3d7e2945))
* **chat:** admit ask_user on durable Web foreground ([755ffa5](https://github.com/nolotus/bun-nolo/commit/755ffa5785fcbe51de3ff0cff80e13e9084aab8f))
* **chat:** admit audited read-only tools to durable foreground ([e369245](https://github.com/nolotus/bun-nolo/commit/e369245d7dd5319010ca43be535c5bc23e58996f))
* **chat:** converge agent-run i18n & presentation across Web, RN and TUI ([e6f5bc2](https://github.com/nolotus/bun-nolo/commit/e6f5bc294681cf476621566a6de4b4bae407db62))
* **chat:** default tool activity to collapsed attention view ([53b9a6b](https://github.com/nolotus/bun-nolo/commit/53b9a6b24f573d6bc71f6a11d4918eb2e658434c))
* **chat:** define server-owned Web foreground eligibility ([7c880cd](https://github.com/nolotus/bun-nolo/commit/7c880cd1567743443f5ac20c100bb694f3b75b7c))
* **chat:** guide guests to login on send and restore their draft afterwards ([9e61371](https://github.com/nolotus/bun-nolo/commit/9e61371c098bc11d0f8aad2cd64639e19def3cab))
* **chat:** improve entry transition, recovery UX and default nolo fallback ([9db0357](https://github.com/nolotus/bun-nolo/commit/9db0357e8cf4650d35aa3b799029e32282a10e31))
* **chat:** include observed execution id in foreground stop ([423edc1](https://github.com/nolotus/bun-nolo/commit/423edc138565963ed9042d20a4c1494c5127626c))
* **chat:** polish agent tool call UI and i18n across Web, RN and TUI ([1cce90c](https://github.com/nolotus/bun-nolo/commit/1cce90c6552e2dbdd11867c1e25d6204bf823c33))
* **chat:** progressively reveal top scroll fade ([279c9b5](https://github.com/nolotus/bun-nolo/commit/279c9b520b4aab41a35ba2ea72ab8cf19bf1abe0))
* **chat:** project durable ask_user tool cards ([abe4695](https://github.com/nolotus/bun-nolo/commit/abe46958e41ce28d54e8fb450fcad6942e2cfbe9))
* **chat:** relationship-based vertical rhythm in message list ([ac6238c](https://github.com/nolotus/bun-nolo/commit/ac6238c7020beadd0974c249c1a62083765a39b1))
* **chat:** render server-owned ask_user projection ([6060d9e](https://github.com/nolotus/bun-nolo/commit/6060d9e30261871abc3e60636edf98a00a68b687))
* **chat:** retain recovered execution identity for stop ([a02cc8c](https://github.com/nolotus/bun-nolo/commit/a02cc8c03b677c92315de890ef0945422de5e5ba))
* **chat:** route eligible Web turns to server-owned foreground ([848fcf8](https://github.com/nolotus/bun-nolo/commit/848fcf8b373e17f1769a90c115c34e6afdfd3351))
* **chat:** show a sub-agent run zone above the composer ([b2af4f8](https://github.com/nolotus/bun-nolo/commit/b2af4f8df53efa8b7b9d2efad693b53db725ebfd))
* **chat:** show where tools actually ran on web and desktop ([8f421b2](https://github.com/nolotus/bun-nolo/commit/8f421b2fab106c963f953d8165921e1dd8f829d5))
* **chat:** target foreground stop by execution id ([229dfae](https://github.com/nolotus/bun-nolo/commit/229dfae6b7c50098b6fe41076becdf2092a7396a))
* **chat:** transcribe 工具支持指定 STT 供应商并透传到单步执行 ([8bc52d5](https://github.com/nolotus/bun-nolo/commit/8bc52d5f2744b5ba50e8c4b9b766ec26c9c7430c))
* **chat:** unify memory-saved display across web, RN and TUI ([7991b10](https://github.com/nolotus/bun-nolo/commit/7991b10441bb5d6961aff226ef16fd2aa77c403b))
* **chat:** web media job composer card, persistence, notes page, and W15 context ([010ac52](https://github.com/nolotus/bun-nolo/commit/010ac52122088fe5a5e40f60956ee9055585c338))
* **chat:** 侧边栏类型筛选改用 Phosphor 图标，选中态用 fill ([bc75b2e](https://github.com/nolotus/bun-nolo/commit/bc75b2e896c413c74b23a3c54d59863ca5696a28))
* **chat:** 对话内轻交互（show_interaction）：内容与选项同块展示 ([4381e27](https://github.com/nolotus/bun-nolo/commit/4381e27fd807086ea539b2eeb034ba4c81971ddf))
* **chat:** 对话页实时显示后台唤醒并自动重读消息 ([4ef885a](https://github.com/nolotus/bun-nolo/commit/4ef885a68f966d86d01aac2f1ea1ffe2220e0a83))
* **cli:** /switch 支持私有 agent 名称，切换在验证后原子完成 ([60d3f5d](https://github.com/nolotus/bun-nolo/commit/60d3f5de19b3e176da489257d12c8cd17d50d4c2))
* **cli:** add --machine-shell for machine-bound runs ([3b54b2c](https://github.com/nolotus/bun-nolo/commit/3b54b2c8b31a23a7e6b1d2ea34d6460a19d2a6c6))
* **cli:** add `nolo browser` with auto browser pick and paged read-page ([7ce1fae](https://github.com/nolotus/bun-nolo/commit/7ce1faeb27715dd7be671f7ee489de8bbf6d4b3d))
* **cli:** agent picker 热缓存秒开，刷新失败不再冲毁权威缓存 ([a351cb0](https://github.com/nolotus/bun-nolo/commit/a351cb061982c5f8535d42273d5054b45134ff01))
* **cli:** drive OpenCode Go's other three model wires from the local runtime ([dc0552e](https://github.com/nolotus/bun-nolo/commit/dc0552e4e20750419e61260b54385d5801d8518f))
* **cli:** localize non-TUI CLI output for zh/en ([53ffc1b](https://github.com/nolotus/bun-nolo/commit/53ffc1b73fe8227594041917c4fbcb0ac1cc3b0e))
* **cli:** merge --machine-shell for machine-bound runs ([c1cc123](https://github.com/nolotus/bun-nolo/commit/c1cc1231f4359112032cc43df9bb2d5c9943604e))
* **cli:** merge platform secrets store and Firefox 0.1.4 self-updates ([32ea05a](https://github.com/nolotus/bun-nolo/commit/32ea05ae3653de5a711809f03e4b5e1285dffebf))
* **cli:** open TUI transcript links with ctrl+click ([4bd61a3](https://github.com/nolotus/bun-nolo/commit/4bd61a39d8c4b64ef37864d32c25f4b01e5f5f02))
* **cli:** origin-local execution with owner proxy and shell session grant ([aed9937](https://github.com/nolotus/bun-nolo/commit/aed9937cfb284bb5aa736d4062be8317a92a524c))
* **cli:** platform secrets store, secrets-manager skill, Firefox 0.1.4 self-updates ([a5b7eeb](https://github.com/nolotus/bun-nolo/commit/a5b7eebd6c44ba8caa8e26ceb4d3e132953891ec))
* **cli:** report OSC 7501 program status from TUI and one-shot runs ([d07fe13](https://github.com/nolotus/bun-nolo/commit/d07fe135f11009861f3b9c901e5daeecb5ce4af2))
* **cli:** route Gemini-native custom providers over the Gemini wire ([0de2379](https://github.com/nolotus/bun-nolo/commit/0de237901b445edf4c9fe24480514f48442ae170))
* **cli:** speed context in local agent list ([a6b12c8](https://github.com/nolotus/bun-nolo/commit/a6b12c8b597db423fc2a6682717ff646d112f414))
* **cli:** stream OpenCode live events and observe tool execution ([fbdc706](https://github.com/nolotus/bun-nolo/commit/fbdc70669c53170a02c3f9858c09f965f751648e))
* **cli:** TUI 收到部署事件后响铃并在状态区提示 ([bc52f1c](https://github.com/nolotus/bun-nolo/commit/bc52f1cd8eebe71356e90505520c3d1bd4428f1a))
* **cli:** TUI 收藏失败可见化 + 部署生效 watcher ([11fea0d](https://github.com/nolotus/bun-nolo/commit/11fea0dd8d96e7ee8a70a1f2bb2475fd56e51c16))
* **cli:** TUI 收藏失败可见化 + 部署生效 watcher ([246bfba](https://github.com/nolotus/bun-nolo/commit/246bfba85f2558bfe7e096f17b3e9dcd9a870d4a))
* **cli:** turn-billing 审计补逐次调用缓存遥测与离线报告 ([fd4bffd](https://github.com/nolotus/bun-nolo/commit/fd4bffd01724e48cd235ec29bd0172aec9b220d3))
* **cli:** 子 run 结论落盘并在 status 里暴露 resultFile ([9438a5a](https://github.com/nolotus/bun-nolo/commit/9438a5a762f628d4c8223195ed2f208ca7bd72b2))
* **cli:** 本地化 agent run 提示并按 agent 去重 ([d52525f](https://github.com/nolotus/bun-nolo/commit/d52525f1b57e278cfaa6f3775dbda8cef6c7bee0))
* **cli:** 输入区底色真的铺上（默认 terminal 模式也生效） ([dc0b746](https://github.com/nolotus/bun-nolo/commit/dc0b74661b25439d5c87482559090fa4a6daee02)), closes [#181825](https://github.com/nolotus/bun-nolo/issues/181825)
* **cli:** 输入区铺一层 surface 底色 ([1ef00bc](https://github.com/nolotus/bun-nolo/commit/1ef00bc43fb97583d5a736c97b94ad2639c38cab))
* **cli:** 进程退出后在运行区短暂停留 ([fab7d31](https://github.com/nolotus/bun-nolo/commit/fab7d3176490e0fe5f5f755c6651004c1c093d13))
* **compaction:** keep evidence lines and record disproven hypotheses ([69eb0f7](https://github.com/nolotus/bun-nolo/commit/69eb0f759530fffd4880d86209b0f24bf2734445))
* **connector:** make browser_* the canonical connector tool names, add `nolo browser` ([b577cbf](https://github.com/nolotus/bun-nolo/commit/b577cbf1fab794f518a288d221bf2a6cb2cb6cf8))
* **connector:** support targeted container scrolling and measurements ([1e1e216](https://github.com/nolotus/bun-nolo/commit/1e1e2161d709ab7c1d620506472c3afb697a7858))
* **desktop-chrome-connector:** 浏览器敏感操作不可变挑战与意图授权闭环 ([7ec2e36](https://github.com/nolotus/bun-nolo/commit/7ec2e3620d2965f9785b8560d99231d0e7d5a25f))
* **docker:** deliver a real repository (git bundle) instead of a snapshot ([9f44d12](https://github.com/nolotus/bun-nolo/commit/9f44d12c43e0986139ebaa712b1232d7c4ad1bf8))
* **docker:** deliver the workspace into the sbx sandbox so runs can edit code ([8c35e22](https://github.com/nolotus/bun-nolo/commit/8c35e229f27915482679fda6cee914623fd33519))
* **docker:** run file tools inside the docker sandbox ([c0d5287](https://github.com/nolotus/bun-nolo/commit/c0d5287f830930d9c3e97271a096ceba7ce4abbe))
* **downloads:** route iOS to the web entry and put the detected platform first ([2d210b8](https://github.com/nolotus/bun-nolo/commit/2d210b8c5928fe97df3c70e27c8fac9cd602f991))
* **email:** require one-time owner confirmation for external recipients ([8e35002](https://github.com/nolotus/bun-nolo/commit/8e35002828fd3924a21bec15b1e18ac6ef59b430))
* **execution:** local bwrap sandbox for execShell, GCP backend, acceptance harness ([9d80845](https://github.com/nolotus/bun-nolo/commit/9d80845627fac73dbc176ed2d108944db937c027))
* **execution:** provider-agnostic audit, routing and Instabox backend ([0b82fc0](https://github.com/nolotus/bun-nolo/commit/0b82fc0fdbcd237ef9a8e6a15e2a78fc9276d79d))
* **execution:** sandbox-default subagent dispatch with audited multi-backend execution ([957d7e5](https://github.com/nolotus/bun-nolo/commit/957d7e5e08f15440421f396a4ae156d0b7101732))
* **export:** 双语对照按句合并显示（导出与笔记页），带段数/字符/间隔上限 ([af38df8](https://github.com/nolotus/bun-nolo/commit/af38df8acc0af02974f58f2f140849e8b97601bb))
* **home:** center quick chat composer on desktop and streamline default widgets ([3cae33f](https://github.com/nolotus/bun-nolo/commit/3cae33f8beadf815fa8eb4f85933b76e5465cdbf))
* **home:** land product positioning v0.3 and streamline landing page ([e195a60](https://github.com/nolotus/bun-nolo/commit/e195a60f5176474bdc567b6ce1b2db45ffd3c468))
* **home:** pitch-ready landing with ad attribution and funnel tracking ([ad1e124](https://github.com/nolotus/bun-nolo/commit/ad1e12432d4bbee7c43a94b4ad0bd5c028d7c99a))
* **image:** 图片模型换代到 GPT Image 2.5 / Nano Banana 2.1，并按 token 精确记账 ([a1fb0a7](https://github.com/nolotus/bun-nolo/commit/a1fb0a7876aa8716d5d48febdb857107068ea9ff))
* **llm:** 上架 Claude Sonnet 5.5，旧代 Claude 退市并迁移存量 ([f48ed97](https://github.com/nolotus/bun-nolo/commit/f48ed971e0eb27bece4b79827d54f0f229ed429a))
* **media:** default to Deepgram nova-3, drop DeepInfra whisper, allow engine multi-select ([cfcb991](https://github.com/nolotus/bun-nolo/commit/cfcb9910e64e6180d0ff58a51c59564a0d2e516f))
* **media:** drive lecture upload pricing through chat instead of a form ([2832568](https://github.com/nolotus/bun-nolo/commit/28325683e838c36b1166f301f3c4289ad851f33f))
* **media:** honor explicit STT provider selection in runtime ([851f202](https://github.com/nolotus/bun-nolo/commit/851f20224d56edef76bd6e96c53c353a5133b988))
* **media:** register mediaJobTool and close UI interaction gaps ([8d081d7](https://github.com/nolotus/bun-nolo/commit/8d081d725caa181f2939b9af010d711f6d4129ff))
* **media:** support Scribe v2 and CF Whisper with model preferences ([f33d580](https://github.com/nolotus/bun-nolo/commit/f33d58036a5b7d5283e0778a634954e9f676875a))
* **media:** 分阶段通知契约、start 绑定对话与通知幂等存储 ([b926e0f](https://github.com/nolotus/bun-nolo/commit/b926e0f1fb1f40560d8ec5fa2cbb51b0b22e6dd5))
* **media:** 单步媒体卡与「以后 ≤N 不用问」免问按钮 ([1631942](https://github.com/nolotus/bun-nolo/commit/1631942b109e6213a45a53ca007632bf4abd9995))
* **media:** 完成卡改为选格式下载，默认 DOCX ([50ed5d5](https://github.com/nolotus/bun-nolo/commit/50ed5d53b80e3382d39207860aab8b9e1a286875))
* **media:** 新增 4 个原子媒体工具，退役三档 mediaJobTool ([ef71864](https://github.com/nolotus/bun-nolo/commit/ef71864794413fe3e445a601e24ab349cc5a74e8))
* **media:** 翻译改为 agent 能力，译文由 agent 写回任务 ([940bb1d](https://github.com/nolotus/bun-nolo/commit/940bb1d1770729543a9d5f1c269ac1357bdf1ee2))
* **media:** 转写后翻译确认绑定执行代次与只读就绪检查 ([4507715](https://github.com/nolotus/bun-nolo/commit/4507715869366b9f4b31ab40893309c87a2ced30))
* **media:** 转写阶段接入 STT 兜底链，按 Modal T4 成本计费 ([01d165f](https://github.com/nolotus/bun-nolo/commit/01d165f9e0eda8cfb38b89865bf50787c43026d1))
* **media:** 阶段委派（agent-first）pipeline 语义 + 委派模块 + 接线（缺省仍 provider） ([5b3d5d1](https://github.com/nolotus/bun-nolo/commit/5b3d5d1765892cc796eeca0deb3b84817c853578))
* **memory:** M4 local vNext recall with coverage suppression behind NOLO_MEMORY_VNEXT_PRIMARY_READ ([340997d](https://github.com/nolotus/bun-nolo/commit/340997dc267bf84ab71452618e797a2517fb9d21))
* **memory:** M5-R runtime retirement and archive decoupling ([cfca8ea](https://github.com/nolotus/bun-nolo/commit/cfca8eaddfe41e0c4f6d38e885983fdc63107df3))
* **memory:** per-item vNext read authority behind NOLO_MEMORY_VNEXT_PRIMARY_READ ([ad3ae80](https://github.com/nolotus/bun-nolo/commit/ad3ae80893cc0aac1f1de7abb3a123d83190acba))
* **models:** 价格页下线旧代模型并上架 Claude Haiku 5.5 ([7401270](https://github.com/nolotus/bun-nolo/commit/7401270de7196d2243c8e1152d408dac27b5e30c))
* **oauth:** add workbuddy provider integration and runtime transport ([c6fd17a](https://github.com/nolotus/bun-nolo/commit/c6fd17a45d49f20fa858362e7121480195887ca6))
* **oauth:** make server the sole refresher for synced credentials and pull access tokens to local ([2512b62](https://github.com/nolotus/bun-nolo/commit/2512b62c9a1617923d27d9afcdfbe4398cfcd30f))
* **pricing:** agent 卡片与详情页显示缓存价格 ([3798bca](https://github.com/nolotus/bun-nolo/commit/3798bca714795785c35cc445b741f8b5934d3a68))
* **pricing:** 模型价格表改综合排序，并重构为三层结构 ([c9f414e](https://github.com/nolotus/bun-nolo/commit/c9f414ed8ee16eba4893153bb3e90e7f2e9ad81a))
* **prompt:** enforce mandatory concurrency in system instructions without user query ([ce68652](https://github.com/nolotus/bun-nolo/commit/ce68652f960fdcac68c9a0d3de53bdbe14d21e16))
* **providers:** add LithosAI as a metered provider preset ([0c78177](https://github.com/nolotus/bun-nolo/commit/0c78177ae19b05b326fb7d11d831d301976cc11a))
* **remote-task:** 远程任务可见性契约与端到端控制面打通 ([c07bf87](https://github.com/nolotus/bun-nolo/commit/c07bf87d15bb9cf3017d2965404e049dd62249c7))
* **render:** iframe artifact data channel, event whitelist, and lecture overview ([8d52279](https://github.com/nolotus/bun-nolo/commit/8d52279fa1d4718eb8bd5ebac7139ab53086813e))
* **render:** wire structured preview targets, secure html artifact hosting and workbench split ([9d9b817](https://github.com/nolotus/bun-nolo/commit/9d9b817e4ca4d65e3c87feb1ee77902d50331fb8))
* **rn:** show where tools actually ran ([4e8bf32](https://github.com/nolotus/bun-nolo/commit/4e8bf32ba73f98a61781da70ec48149728328baf))
* **routing:** route the default deepseek-flash agent to LithosAI during official peak ([df7fe1a](https://github.com/nolotus/bun-nolo/commit/df7fe1a0acf813ad02c6b03b7f65c644e13869d3))
* **runtime:** add docker cloud sandbox execution backend ([4f0fbad](https://github.com/nolotus/bun-nolo/commit/4f0fbad3f7f22a31f8719351437df1940bb55861))
* **runtime:** add docker runtime readiness probe with closed gate ([20d500c](https://github.com/nolotus/bun-nolo/commit/20d500caaa0b54438dd9c0b4cedadc822c38680e))
* **runtime:** add standalone ExecutionLease authority validation ([#112](https://github.com/nolotus/bun-nolo/issues/112)) ([09bed0f](https://github.com/nolotus/bun-nolo/commit/09bed0fcb8c66731bd5fb4a6b44e1c22d699f566))
* **runtime:** experimental fail-closed Bubblewrap ExecutionBackend (not wired) ([55f4fa0](https://github.com/nolotus/bun-nolo/commit/55f4fa02613697f61850f9627b1d5c9ccf15f6cc))
* **runtime:** explicit machine placement decisions without changing dispatch ([#123](https://github.com/nolotus/bun-nolo/issues/123)) ([5d04c49](https://github.com/nolotus/bun-nolo/commit/5d04c491b9751cdc63561c6992683799a80e518a))
* **runtime:** integrate docker unified quota admission and entry script ([b3cfb36](https://github.com/nolotus/bun-nolo/commit/b3cfb36ab171a862e34efc5265fed2a872e8fa9e))
* **runtime:** land ExecutionBackend protocol on alpha ([#110](https://github.com/nolotus/bun-nolo/issues/110)) ([a63f3b7](https://github.com/nolotus/bun-nolo/commit/a63f3b72c26fb71ae3e469d2a0d7760072b44ed3))
* **runtime:** land RunGrant shared protocol on alpha ([#107](https://github.com/nolotus/bun-nolo/issues/107)) ([7bf0723](https://github.com/nolotus/bun-nolo/commit/7bf072374d6720bca6516b03f65172ea6d8a905e))
* **runtime:** let subagents run docker workloads with bound-owner admission ([6c71277](https://github.com/nolotus/bun-nolo/commit/6c7127768b0a406bdbeac5a7efc7f51772319e78))
* **runtime:** non-invasive cross-surface shell execution observation ([#120](https://github.com/nolotus/bun-nolo/issues/120)) ([38d9aad](https://github.com/nolotus/bun-nolo/commit/38d9aad006d3e1c59d3d422ce223e05d1d1aeeec))
* **runtime:** non-invasive shell request shape observation ([#121](https://github.com/nolotus/bun-nolo/issues/121)) ([cebfe6a](https://github.com/nolotus/bun-nolo/commit/cebfe6a62938bbaffdbfdc4ba153c75ecf4685b6))
* **runtime:** separate RunGrant read/write authority ([#109](https://github.com/nolotus/bun-nolo/issues/109)) ([11b2d82](https://github.com/nolotus/bun-nolo/commit/11b2d8213b8fcad2262ff3ac9b6d8bcdfb973b6b))
* **runtime:** support per-dialog runtime target selection across machines ([d473bd5](https://github.com/nolotus/bun-nolo/commit/d473bd58cb6d4faa628a37a7cf00b969cdcef075))
* **server:** durable media job pipeline with quote, idempotent ledger, and resume ([95796ac](https://github.com/nolotus/bun-nolo/commit/95796ac4aee58de6f1c2d093debf58e57ef763e9))
* **server:** route platform Claude/GPT through Cloudflare ([7a89e38](https://github.com/nolotus/bun-nolo/commit/7a89e38b97f9b2f10471dddb63be72fe1b295301))
* **server:** stream anthropic thinking deltas as reasoning_content frames ([ce90613](https://github.com/nolotus/bun-nolo/commit/ce906134ced20a801552a6642d6a4e43cf7b74d2))
* **server:** verify origin machineId against caller connector registry ([a4f3334](https://github.com/nolotus/bun-nolo/commit/a4f333426c92cea45d03a829b4bf4dc3b56235aa))
* **server:** wire cloudflare containers quota and widget with auth guard ([61f956b](https://github.com/nolotus/bun-nolo/commit/61f956b2d8c5075ed3688eb90037070775398dd4))
* **server:** 服务端 mediaJobTool 执行器与真实报价卡直连路径 ([0d63b1f](https://github.com/nolotus/bun-nolo/commit/0d63b1fdd7884ac403b45d4f9baeda22bd918920))
* **server:** 机器工具路由加权限门，写授权默认拒绝 ([a8cd9c6](https://github.com/nolotus/bun-nolo/commit/a8cd9c61b5dde7177d727e7e6f8e119a96c8f8da))
* **server:** 订阅制 Coding 套餐（Kimi/GLM）额度主动探测与 /switch 展示 ([619d3a2](https://github.com/nolotus/bun-nolo/commit/619d3a2d92a6ca44af55079387ed9f02d15953d7))
* **settings:** 媒体自动执行额度设置页与专属写入端点 ([4d20554](https://github.com/nolotus/bun-nolo/commit/4d20554d267c9a6ea6cc2e822cd5800c6f671058))
* **share:** simplify share UX to unified entry with lightweight transparent modal ([f627ec7](https://github.com/nolotus/bun-nolo/commit/f627ec7b70f912e33070deec27f4199460d46357))
* **skills:** formalize three-layer preview specification and alignment ([2f6e895](https://github.com/nolotus/bun-nolo/commit/2f6e895c2c73a31d2d470ae06b37dd3e0fc0ddb2))
* **space:** 侧栏行内改置顶、「加入对话」移入更多菜单 ([165dab6](https://github.com/nolotus/bun-nolo/commit/165dab6a427b050a16bfe6dae4604cbf05d3085d))
* **space:** 空间同名文件保留历史版本并封堵文件读写安全缺口 ([cb80648](https://github.com/nolotus/bun-nolo/commit/cb80648f747f0a83ec788e60e93343c8143f8f8f))
* **table:** 多选自定义筛选、看板自定义分组与顶栏安全改名 ([3976d91](https://github.com/nolotus/bun-nolo/commit/3976d911a16192fbd976e48c838b924bba83cc93)), closes [#154](https://github.com/nolotus/bun-nolo/issues/154)
* **theme:** unify default app appearance with nature landing palette ([b64be57](https://github.com/nolotus/bun-nolo/commit/b64be57cc1c772820db50aa7912a3dcacc450f07))
* **tools:** add effective tool surface contract ([42bdfd1](https://github.com/nolotus/bun-nolo/commit/42bdfd1526e338c301afa21e0c818302d00ff285))
* **tools:** add execution semantics contract ([aa3691d](https://github.com/nolotus/bun-nolo/commit/aa3691d840bc91b113ff18310f62dc09c3d4d993))
* **tools:** render readAgent result as a scannable card ([eb1edd1](https://github.com/nolotus/bun-nolo/commit/eb1edd1a0b63e4b7a38a1e61e4f0573e82787092))
* **transcribe:** resolve Douyin links over plain HTTP without desktop browser ([9aec593](https://github.com/nolotus/bun-nolo/commit/9aec593bbcc10a6cd779a1e8ab3a1a7ede6495c9))
* **tui:** add cached self-review prompt for /learn ([da255d5](https://github.com/nolotus/bun-nolo/commit/da255d5c78705f769e760e74e449787f6ebc71ea))
* **tui:** add Jev-backed historical learn ([b2bdfb6](https://github.com/nolotus/bun-nolo/commit/b2bdfb62e1966fd29815c9d7e5e983d6dde87bcf))
* **tui:** audio/video drag-and-drop transcription with trim and denoise ([f4a498d](https://github.com/nolotus/bun-nolo/commit/f4a498d6f4c60e737c87063365f12e2b11bbbacb))
* **tui:** hide successful edit detail from transcript ([c86d97d](https://github.com/nolotus/bun-nolo/commit/c86d97df86dd6a609827d944a42d6f83ef187426))
* **tui:** hierarchical vertical rhythm for transcript spacing ([7e22ebc](https://github.com/nolotus/bun-nolo/commit/7e22ebc9c87ab85dcfa9a503ece78143d325ff95))
* **tui:** merge /learn + Evolution Deep Review followup into alpha ([d6c1b2c](https://github.com/nolotus/bun-nolo/commit/d6c1b2c9348d2f8ed508534d1545a1fe3f491093))
* **tui:** optional run title for subagents; drop the queue count from the status line ([c20ba05](https://github.com/nolotus/bun-nolo/commit/c20ba053ddf1db4f7a0450911c3ee1127e109888))
* **tui:** polish markdown typography and breathing in terminal assistant output ([8985b85](https://github.com/nolotus/bun-nolo/commit/8985b855a622b31a7c4e9cbb598fcf764b7a49f9))
* **tui:** render PNG attachments inline via the kitty graphics protocol ([ab5f912](https://github.com/nolotus/bun-nolo/commit/ab5f912d7e1f2cc30cf8a422476ef86a13d79fff))
* **tui:** sharpen live feedback, turn summary, and throttle-like wheel scrolling ([dfe2a9e](https://github.com/nolotus/bun-nolo/commit/dfe2a9e930424113b760bb7bc085e4291dad4592))
* **tui:** show agent runs in a dedicated run zone with title and elapsed time ([be835d3](https://github.com/nolotus/bun-nolo/commit/be835d31510df26a02bc9cdac355165949bf27ba))
* **tui:** wire /learn into current dialog ([558a43d](https://github.com/nolotus/bun-nolo/commit/558a43d3352b759dcdd068a4cae393e16362bcc6))
* **web:** unify guest login/signup with the home landing look ([fa7e36b](https://github.com/nolotus/bun-nolo/commit/fa7e36b72cc9d4ec3cc799f24e50e798e3f79b09))

### Bug Fixes

* **agent-inbox:** 解码 quoted-printable 正文并按 HTML 渲染 ([bbcecc2](https://github.com/nolotus/bun-nolo/commit/bbcecc2e31d218666cdc93c634c4112906f47110))
* **agent-runtime:** default Claude max_tokens from the model table, not a flat 8192 ([bfe7cf6](https://github.com/nolotus/bun-nolo/commit/bfe7cf6355cacd0f31677a120c0a22e178576763))
* **agent-runtime:** keep capability-pack write tools out of read-only runs ([56787f1](https://github.com/nolotus/bun-nolo/commit/56787f187673693efcc0e9f6b12a0e4fe2ac933c))
* **agent-runtime:** keep reasoningEffort=max end to end ([8813115](https://github.com/nolotus/bun-nolo/commit/8813115952c52e9428789943a92298cbe73ee0bb))
* **agent-runtime:** keep Responses tool_call arguments when a snapshot is incomplete ([d58cad2](https://github.com/nolotus/bun-nolo/commit/d58cad26650a69ce11a60407f510104e1628a7c2))
* **agent-runtime:** merge tool history pairing repair into alpha ([7789f4f](https://github.com/nolotus/bun-nolo/commit/7789f4f8b7253827c258017423ba17fe6efaea30))
* **agent-runtime:** pair replayed tool results within contiguous turns ([1934ab3](https://github.com/nolotus/bun-nolo/commit/1934ab3d806fcf8af55056f5d42f2babd5e05775))
* **agent-runtime:** read GCP Cloud Run job output from Cloud Logging ([5dba399](https://github.com/nolotus/bun-nolo/commit/5dba39968b5b3daba56b6a1afbf82e37a79d46ab))
* **agent-runtime:** refresh OAuth client version pins to current upstream releases ([484f285](https://github.com/nolotus/bun-nolo/commit/484f2854f216a225b37c00d465be701ac0450d76))
* **agent-runtime:** replay a reasoning placeholder for opencode-go deepseek ([b5d2c11](https://github.com/nolotus/bun-nolo/commit/b5d2c11f53a02af9c80868f94bfd972e93dbc258))
* **agent-runtime:** runtime 侧平台 chat body 也收敛 luna 的 tools+reasoning_effort ([6481c2a](https://github.com/nolotus/bun-nolo/commit/6481c2a482e2a0b87f56a6a517618c248f30e462))
* **agent-runtime:** send x-opencode-session header to OpenCode Go endpoints ([cb8a3c8](https://github.com/nolotus/bun-nolo/commit/cb8a3c8638cacedf2ce38bab446f108a25dbbc77))
* **agent-runtime:** stop Claude OAuth empty end_turn replies after tool results ([e07e077](https://github.com/nolotus/bun-nolo/commit/e07e077adebe2d42e81f609007ae2eaadd5e132e))
* **agent-runtime:** tolerate sbx warning lines before the cloud sandbox listing ([db706ad](https://github.com/nolotus/bun-nolo/commit/db706ad9b5d83b5e3b0735040595cbd4adc5f9ac))
* **agent-runtime:** unlock gpt-6.1-sol by bumping Codex client version to 0.159.2 ([be23abe](https://github.com/nolotus/bun-nolo/commit/be23abe81f55c594ba1d191b723bbbb1fc4d69e9))
* **agent-runtime:** writeTranslations 登记进只读阻断名单 ([8541586](https://github.com/nolotus/bun-nolo/commit/85415864544ff6bedd0ffae510eb63803aba19e7))
* **agent-runtime:** 统一平台 Agent 代码目录权威覆盖根治历史旧模型残留 ([c430005](https://github.com/nolotus/bun-nolo/commit/c430005c4adf2127a8c840203a3b31aa96edc379))
* **agent-run:** 宿主派发补传 --allow-host-writes，避免子 run 秒级 orphaned ([ac4f629](https://github.com/nolotus/bun-nolo/commit/ac4f6291e4a95d0b998c3e3954e2e1d543b5e6b8))
* **agent-run:** 收口五处「按 key/指针读取后不校验记录身份」 ([03b3788](https://github.com/nolotus/bun-nolo/commit/03b37884a0ae8ea9ddb85e264ccf2ca902e01270))
* **agent:** align cancel and session semantics across the custom native wire channels ([04654c6](https://github.com/nolotus/bun-nolo/commit/04654c67e412196bbe6682d68edf884bf887c00c))
* **agent:** bound compaction retry and fall back to the platform summary ([8545949](https://github.com/nolotus/bun-nolo/commit/85459490bae452dd748873ce2216068b94618c26))
* **agent:** bound control list output and preserve pagination identities ([def1309](https://github.com/nolotus/bun-nolo/commit/def13090be09d3217c475a346f966e72603a0e24))
* **agent:** classify subscription endpoints as user_subscription ([590d4c4](https://github.com/nolotus/bun-nolo/commit/590d4c416653a804f34d9561c7ed4c67dc4a66a2))
* **agent:** close the tool-name normalization gap in the credential-ref guard ([29afcd4](https://github.com/nolotus/bun-nolo/commit/29afcd46f6f26ef95892a3e01eb3ed65e1e7415b))
* **agent:** degrade gracefully when tool_call arguments are truncated mid-string ([ac326d4](https://github.com/nolotus/bun-nolo/commit/ac326d4d7e97b671d1113e61ead7b4b86c43e034))
* **agent:** harden foreground turn admission across immediate refresh ([97f295b](https://github.com/nolotus/bun-nolo/commit/97f295b1a6efd3afee9ad55816dc64f1fb2dfd33))
* **agent:** keep independent delegated tasks parallel ([d32bafc](https://github.com/nolotus/bun-nolo/commit/d32bafc4a50b5204ad7a0239f305b86272e1f086))
* **agent:** keep OAuth provider refs when credential sync is on ([c9b3be1](https://github.com/nolotus/bun-nolo/commit/c9b3be1d6e22521fd4f9fc3f7377c567a4bb8a77))
* **agent:** keepalive admission for runStreamingAgent cross-server handoff ([8fd1ca9](https://github.com/nolotus/bun-nolo/commit/8fd1ca95ee9f5a49b2ba529841c8a7cf4fab385b))
* **agent:** let a record's own custom provider key outrank a stale apiKeyRef ([1a9a8a3](https://github.com/nolotus/bun-nolo/commit/1a9a8a3313b6795d7a6826788232975ac68a780a))
* **agent:** link desktop 429 cooldowns to credential availability ([a613700](https://github.com/nolotus/bun-nolo/commit/a613700092aa7cfe77c6f9eb23658bafbc4013e3))
* **agent:** make foreground turns survive tab lifetime ([#80](https://github.com/nolotus/bun-nolo/issues/80)) ([7a189fb](https://github.com/nolotus/bun-nolo/commit/7a189fbf5bb882cc6496b4f3f945c0a701d8d949))
* **agent:** make the custom native wire endpoint resolution idempotent ([6b8359e](https://github.com/nolotus/bun-nolo/commit/6b8359e8d0f631ef1c06dedbd3bf007f3b87b537))
* **agent:** pairing 整体剥离的降级工具轮补来源标记 ([df7c5b7](https://github.com/nolotus/bun-nolo/commit/df7c5b71053cd0714e60bd257a4fa553ab0cc059))
* **agent:** preserve incremental handoff and authorized task continuity ([5526fa6](https://github.com/nolotus/bun-nolo/commit/5526fa67f9600355fc4734d54454e9b419b98bdc))
* **agent:** read-only subtasks keep shell and read tools; readOnly is explicit ([22f5c9e](https://github.com/nolotus/bun-nolo/commit/22f5c9ea9bfb0d95dba6126a38b8e16473247023))
* **agent:** require task titles across delegated run surfaces ([6637247](https://github.com/nolotus/bun-nolo/commit/66372478741f19ed33ec9904a97c5feed52e5d58))
* **agent:** route the gemini native wire to the inference base on opencode.ai ([8767f31](https://github.com/nolotus/bun-nolo/commit/8767f31b288337d57c74dd03001767d885dab54b))
* **agent:** validate the antigravity Cloud Code host by parsing, not substring matching ([caeaecc](https://github.com/nolotus/bun-nolo/commit/caeaecc51121d787ccc86f3d3ade0753ad8b7dcb))
* **agent:** wire keepalive admission into foreground run without re-submitting ([64d42a4](https://github.com/nolotus/bun-nolo/commit/64d42a497ea6f96ced2dc0ee488a31c1e966e9d6))
* **agent:** 专属线真增量流式翻译 + reasoning 保真（修「模型返回了空响应」） ([03afe05](https://github.com/nolotus/bun-nolo/commit/03afe053342085d3f451b1dfa424be10f39f8502))
* **agent:** 公开 agent 缺 DB 记录时可解析（收藏/TUI 可见） ([cf3fe4e](https://github.com/nolotus/bun-nolo/commit/cf3fe4e8281b3b58bb53a8baceda9d38e4d849f2))
* **agent:** 公开 agent 缺 DB 记录时可解析（收藏/TUI 可见） ([c3d3c1f](https://github.com/nolotus/bun-nolo/commit/c3d3c1f5573249a84f9675298443cc8b4f691bf3))
* **agent:** 内置 agent 身份按 catalog id 认定，覆盖 owned key 形态 ([24acd96](https://github.com/nolotus/bun-nolo/commit/24acd967187d3cce71940a789afd68d40f79b1c2))
* **agent:** 压缩超时的取消接线与失败分段埋点 ([fd67c62](https://github.com/nolotus/bun-nolo/commit/fd67c622215fe4cd8e93b1f30ff2e28449879ed9))
* **agent:** 将 show_interaction 登记进 Web 服务端托管审计基线 ([c052e09](https://github.com/nolotus/bun-nolo/commit/c052e09268506c249fca0742d5d5d527752f3806))
* **agent:** 工具参数分类文案改为形状描述，去掉因果断言 ([150616d](https://github.com/nolotus/bun-nolo/commit/150616d6c54b0139655335e19eb5e76f936bd364))
* **agent:** 工具参数错误按类别区分文案（截断 vs 语法非法） ([25df747](https://github.com/nolotus/bun-nolo/commit/25df747c2cac735ef8a3c3d4519a7b9bcc3461f9))
* **agent:** 显式化 transport 判定的 host 分歧，并修正 IPv6 loopback 误判 ([b53b401](https://github.com/nolotus/bun-nolo/commit/b53b4012cf2c198da609941428a70919bfb73c95))
* **agent:** 服务端 agent run 发往任何 provider 的平台文件图片统一内联 ([9a861c1](https://github.com/nolotus/bun-nolo/commit/9a861c15f0e2f59d3867b296c773fd6a46e7aed4))
* **agent:** 统一 DeepSeek thinking 回放占位到活跃出站 seam ([841477e](https://github.com/nolotus/bun-nolo/commit/841477e1ba10d3ae76e1758f7ff4099995ed76e0))
* **agent:** 补 reasoning 回放盲区（降级来源跨 sanitize 保留）+ 事故记录重构 ([d8b1939](https://github.com/nolotus/bun-nolo/commit/d8b1939ceb2c762ad3146148c614f3511f3f39ee))
* **ai:** ask_user 入参语义校验，两个入口都拒绝非法题面 ([3bc0cda](https://github.com/nolotus/bun-nolo/commit/3bc0cda121533fb18c7218bcd7b1b6963bae9a77))
* **ai:** ask_user 描述补上「界面自带其他输入行」的约束 ([86514f7](https://github.com/nolotus/bun-nolo/commit/86514f7e73cebfc2d0cffacc93cca891233eaaf9))
* **ai:** gate review family preference and domain evidence order ([5d715d5](https://github.com/nolotus/bun-nolo/commit/5d715d53affc8454ca4a711b7a7f120991974cbb))
* **ai:** gemini-4-argon 改按官方促销价计价 ([a096995](https://github.com/nolotus/bun-nolo/commit/a0969950abc7baa88e84fa3be3ca3755345e6456))
* **ai:** recognize GPT-6.1 Sol 500k context window ([c452bf2](https://github.com/nolotus/bun-nolo/commit/c452bf22af14946f4811358b2f70f0ab9383e859))
* **ai:** require an unfiltered agent sweep before declaring a channel exhausted ([dd2b3d4](https://github.com/nolotus/bun-nolo/commit/dd2b3d4fd89b48e9f819df4ff2373a7e22540446))
* **ai:** resolve memory vNext lazy promotion starvation and detach shadow read ([bed087d](https://github.com/nolotus/bun-nolo/commit/bed087d97d22c85fee74eeda11213c1100fa50d6))
* **ai:** 不再向模型声明 ask_user 的 recommended ([a34b96d](https://github.com/nolotus/bun-nolo/commit/a34b96d75fdb633de5e3bcb58f1849698699eee4))
* **ai:** 严格禁止在有可用候选时派自身review并删除矛盾旧豁免 ([f84a8ef](https://github.com/nolotus/bun-nolo/commit/f84a8efe84a2f1e1baf5dfb779ee11534550a773))
* **ai:** 压缩摘要保留「原始目标」——压缩后不再只剩待办清单 ([38ba919](https://github.com/nolotus/bun-nolo/commit/38ba919e83e889b06654dacca39ab28d89194d05))
* **alpha:** 修掉合并后在 alpha 上新增的 5 个门禁失败 ([99dfbab](https://github.com/nolotus/bun-nolo/commit/99dfbab4f9c63d5079d168b4810a1c7a133336aa))
* **app:** complete home landing locales and keep quiet footer on the UI scale ([fe7a764](https://github.com/nolotus/bun-nolo/commit/fe7a7640183cce12ec1773f6df74362020823d32))
* **app:** graceful empty favorites fallback and suppress DrawerLayout deprecation in dev ([b406c6b](https://github.com/nolotus/bun-nolo/commit/b406c6bf66f33532c812feb07cb918ced379026a))
* **app:** snap downloads page css back to the ui scale ([e8acedd](https://github.com/nolotus/bun-nolo/commit/e8aceddbd93e8d380ba53c38e54c236544816864))
* **app:** 放行 foreground-turn 系列的 Redux 读端并收紧 3 个过期白名单条目 ([67a691a](https://github.com/nolotus/bun-nolo/commit/67a691aa9ad5a717f3969c489307f3502a7bfba8)), closes [#80](https://github.com/nolotus/bun-nolo/issues/80)
* **app:** 课程笔记页样式接入与渲染修复（空大纲崩溃/音频 404/错误文案） ([216476b](https://github.com/nolotus/bun-nolo/commit/216476bbdd0e481e21e6e4aa41bdbb3f251985fc))
* **auth:** align login and register targets with runtime origin and prevent redirect loops ([e7c6b11](https://github.com/nolotus/bun-nolo/commit/e7c6b112cd65ff511a57c37d735710855e026f88))
* **auth:** guard auth submit buttons until hydration to prevent premature native submission ([7061199](https://github.com/nolotus/bun-nolo/commit/7061199c0251e1fb359110b51018740672c0fbdf))
* **auth:** satisfy personalization onboarding source contract in useRegister ([e99f0ba](https://github.com/nolotus/bun-nolo/commit/e99f0ba547c481eda771de2915457f6b6169c7a4))
* **auth:** update Codex OAuth client version to 0.162.1 ([3ece27d](https://github.com/nolotus/bun-nolo/commit/3ece27d32b1592b5c42073b6dbd55cd622f083c2))
* **auth:** 统一高阶模型199充值门槛判定并补齐服务端调用计划拦截 ([0caa561](https://github.com/nolotus/bun-nolo/commit/0caa56133a8b662118fecda528956f81920655d1))
* **billing:** exclude non-billable and failed records from displayed usage costs ([e51a1c6](https://github.com/nolotus/bun-nolo/commit/e51a1c6c404028517b6f3f30d828062a344a5455))
* **billing:** give the charge ledger a contract-compliant store ([f1825bf](https://github.com/nolotus/bun-nolo/commit/f1825bf43c41e4f01719175d8fc17ad82572edc2))
* **billing:** 计费记录/统计幂等收口，并修删号跨用户连坐 ([4d16edf](https://github.com/nolotus/bun-nolo/commit/4d16edf88636a0f6c4d6774512a3169ad6adaf0c))
* **build:** stop the web bundle from pulling server-only docker modules ([67019fb](https://github.com/nolotus/bun-nolo/commit/67019fbe792bf67d77752c4ecddf8372d02331d8))
* **chat:** add interrupted turn recovery notice ([146c6fa](https://github.com/nolotus/bun-nolo/commit/146c6fa091e06193b317b816a416e6e35680d087))
* **chat:** add server-owned canonical handoff guard ([28785c6](https://github.com/nolotus/bun-nolo/commit/28785c6d3f3b849ec3ea9d9c9f05a0c1bcc62573))
* **chat:** allow audio and video in the course file picker ([72981af](https://github.com/nolotus/bun-nolo/commit/72981afaa8cb3e5658385a21a7b4caca5efcb7b3))
* **chat:** always clear server-owned transient projection ([92fffb2](https://github.com/nolotus/bun-nolo/commit/92fffb2d6a9949c3535d1d4d55a053b558534e3a))
* **chat:** avoid incomplete state for dialogs without agents ([c44de6e](https://github.com/nolotus/bun-nolo/commit/c44de6ee0a1d02c52bd122a728f79690ca684063))
* **chat:** bind runtime target badge name to its machine identity ([f092587](https://github.com/nolotus/bun-nolo/commit/f092587ee9348a8d8a5d566f51aed53cca0c4019))
* **chat:** bound the history read by progress, not a fixed deadline ([9b85450](https://github.com/nolotus/bun-nolo/commit/9b85450e1f96b4849eca6328117fe44196af7e12))
* **chat:** canonicalize fallback durable tool checks ([e573ad6](https://github.com/nolotus/bun-nolo/commit/e573ad6094f0c12e68b5e90080d5730ca2080aac))
* **chat:** carry exact admitted durable tool surface ([a32eebe](https://github.com/nolotus/bun-nolo/commit/a32eebee5d5f5d96f25699a88c6091177ab72bc0))
* **chat:** check auth before reading agent config in server-owned gate ([14ee38c](https://github.com/nolotus/bun-nolo/commit/14ee38ca7d619f075b7c52ed3cd78a09ea6f4588))
* **chat:** classify platform busy stream errors as retryable server errors ([ea48f96](https://github.com/nolotus/bun-nolo/commit/ea48f96b2c0c457f57e29fe5371442914e15bbed))
* **chat:** constrain server-owned run tool surface ([4107ab8](https://github.com/nolotus/bun-nolo/commit/4107ab8b016cc19069b1754e4035e797547e34b9))
* **chat:** degrade malformed execution location input to unknown ([3fd1e7a](https://github.com/nolotus/bun-nolo/commit/3fd1e7af747fa6ad990020d7d72e88c1ecef53b7))
* **chat:** derive interrupted browser-owned turn ([bb63e34](https://github.com/nolotus/bun-nolo/commit/bb63e34b66c98de949b7b3b42b8c31ba59a81dea))
* **chat:** gate durable foreground by real Web runtime ([b32392e](https://github.com/nolotus/bun-nolo/commit/b32392e925c43965c8365cb604c204a87272b16e))
* **chat:** hand off against final assistant segment ([0d1e23c](https://github.com/nolotus/bun-nolo/commit/0d1e23cbf4b548b2860c97b911d9902a36199744))
* **chat:** harden canonical foreground handoff matching ([01c5a77](https://github.com/nolotus/bun-nolo/commit/01c5a7747aa2c12accaaa5694a6310c66b8d61cd))
* **chat:** honour explicit machine targets on desktop turns ([8c779ed](https://github.com/nolotus/bun-nolo/commit/8c779ed141172380e91e2c31e4569079ce62e2e6))
* **chat:** identify the canonical foreground reply by streamed text ([aef4b4d](https://github.com/nolotus/bun-nolo/commit/aef4b4d82fab2629da3336acc9348c9c75ed5ddc))
* **chat:** infer canonical handoff text from transient reply ([a9d3fd1](https://github.com/nolotus/bun-nolo/commit/a9d3fd1d91cbabd199cb24c81667b570ff72db74))
* **chat:** keep all configured tool surfaces on legacy Web path ([822b382](https://github.com/nolotus/bun-nolo/commit/822b38292797454ffc461fed14e4c277cc7189d9))
* **chat:** keep durable read-only set canonical ([e71afa0](https://github.com/nolotus/bun-nolo/commit/e71afa094fea70ea255694b341283505f202e8bb))
* **chat:** keep durable user text separate from browser context ([8c7286a](https://github.com/nolotus/bun-nolo/commit/8c7286ad315fbd5e3b696660d424ccc089d84664))
* **chat:** keep execution gate through canonical handoff ([37f7dc3](https://github.com/nolotus/bun-nolo/commit/37f7dc3dd3cc659bcd5dbb77efafb42d62543917))
* **chat:** keep recovered foreground turns stoppable from the composer ([b318832](https://github.com/nolotus/bun-nolo/commit/b318832970365f4b7b67e7e34c94874357ae25eb))
* **chat:** keep recovering a reentry turn instead of going silent ([e6d7dab](https://github.com/nolotus/bun-nolo/commit/e6d7dab47eda6dd713a4e83a5489c6f23d466903))
* **chat:** keep server-owned reply visible through canonical handoff ([7d35d93](https://github.com/nolotus/bun-nolo/commit/7d35d93d54798c976bcc6d9ad3c7f989a951e9e4))
* **chat:** keep specialized runtime options on legacy path ([f9c515e](https://github.com/nolotus/bun-nolo/commit/f9c515e0207dad80eafdd8f63db68f0dc61bba4c))
* **chat:** keep tool agents on legacy foreground path ([da3171a](https://github.com/nolotus/bun-nolo/commit/da3171a1af31fe6bde43818978721bc3017fbfb3))
* **chat:** keep tool confirm cards alive across reloads and stop re-execution ([3e433c4](https://github.com/nolotus/bun-nolo/commit/3e433c43e10ec2d129f6aa4c9ab95328bbd6dae9))
* **chat:** make durable foreground gate explicitly Web-only ([339ba23](https://github.com/nolotus/bun-nolo/commit/339ba236f0546302a4aff79005dffc2ed909d547))
* **chat:** mirror canonical assistant segment boundaries ([998d70c](https://github.com/nolotus/bun-nolo/commit/998d70cbb2440b0a3f57465203239de4365ae5be))
* **chat:** mount the tool confirm bar on tool-loop narration rows ([6b3eaaa](https://github.com/nolotus/bun-nolo/commit/6b3eaaa26e4dba423426907e71c94a0d06e3e061))
* **chat:** move runtime target badge styles into a compiled styles module ([ab9fa25](https://github.com/nolotus/bun-nolo/commit/ab9fa25104312e33ea698dc2dd384820250a2b37))
* **chat:** pass runtimeContext in foreground stream and clear streaming id on transient remove ([91f9216](https://github.com/nolotus/bun-nolo/commit/91f92168257c0949aaff4150148a47e604cd1523))
* **chat:** preserve empty final segment handoff fingerprints ([eecb01e](https://github.com/nolotus/bun-nolo/commit/eecb01eb33d21d92c96621b23943ce9c90f8eaa4))
* **chat:** preserve live execution id across recovery cleanup ([13e4c57](https://github.com/nolotus/bun-nolo/commit/13e4c578b1c6286da2b99f2e0b86927a8c8455bc))
* **chat:** preserve media quote tiers and reveal pending course choices ([7c932ae](https://github.com/nolotus/bun-nolo/commit/7c932aee2261bf61c499b50a9b4a8e5bb4fb3689))
* **chat:** preserve safe routing diagnostics in copied dialog reports ([030d97d](https://github.com/nolotus/bun-nolo/commit/030d97d89a6d42cff4e3e458e7f85d55e67c99ec))
* **chat:** release server-owned UI state immediately on done ([fd9b8e7](https://github.com/nolotus/bun-nolo/commit/fd9b8e78952f383213bfe167defd76fa739dd4fa))
* **chat:** repair ask_user durable-slice regressions found in local acceptance ([5ec68b8](https://github.com/nolotus/bun-nolo/commit/5ec68b87b65c8323028c52fefccb459a4b572edf))
* **chat:** restore thinking and finish server-owned UI promptly ([714ad35](https://github.com/nolotus/bun-nolo/commit/714ad35e8a96af3f1005cd51f4f2435608864715))
* **chat:** show chat history without waiting on stale sources ([6bb0a8a](https://github.com/nolotus/bun-nolo/commit/6bb0a8acd210587bb2ade9c4a2ccb50add7f0514))
* **chat:** show media upload card instantly with progress on drop ([f6d443e](https://github.com/nolotus/bun-nolo/commit/f6d443e1fde129cc543a03fe965f93699464db4d))
* **chat:** surface interrupted browser-owned turn ([edfce26](https://github.com/nolotus/bun-nolo/commit/edfce2645e896dcdb4c9c10b9e6c6fb797b4b19a))
* **chat:** surface interrupted browser-owned turns ([18f233d](https://github.com/nolotus/bun-nolo/commit/18f233d190fee4fdca2d5c7ea6e5256caed5a770))
* **chat:** unify attachment readers and preserve media context across turns ([c050a68](https://github.com/nolotus/bun-nolo/commit/c050a687b012a160cfb48393b7ca2a6e3a939863))
* **chat:** use agent identity only as handoff tie-breaker ([beec487](https://github.com/nolotus/bun-nolo/commit/beec4876f4e8a7b24cf8e904597ceb22eb4e4e8c))
* **chat:** use exported message actions in server-owned runner ([0c7075e](https://github.com/nolotus/bun-nolo/commit/0c7075ec4c31c7f082a6605b43459d51fbe3497a))
* **chat:** 上游 401/403 使用独立文案，并修正 glm-5.3-flash 上游模型 id ([d752334](https://github.com/nolotus/bun-nolo/commit/d7523347999c5de2c55b863fdd6a1b61bbed68b1))
* **chat:** 上游 401/403 使用独立文案，并修正 glm-5.3-flash 上游模型 id ([be63bca](https://github.com/nolotus/bun-nolo/commit/be63bcac5f01d3ee617e4e8b2368ca52be683b9b))
* **chat:** 修复输入框最下沿遮挡并支持顶部拖拽拉伸高度 ([9e749f9](https://github.com/nolotus/bun-nolo/commit/9e749f998343120b7639f2b8e95a96cc16f235c5))
* **chat:** 写入未落库时不再发起 keyless 读取，并补齐已知 dialogKey ([8ff17ec](https://github.com/nolotus/bun-nolo/commit/8ff17ec011060b13e7416f18757ee8c7002b2ed6))
* **chat:** 准入判定改凭据优先 + fail-safe（修 alpha 上 5 个红用例的真因） ([8de7a95](https://github.com/nolotus/bun-nolo/commit/8de7a95aab0027be574b18dca34c70c988e184ea))
* **chat:** 前台轮 done 即收工、canonical 补读带完整 key、阶段埋点 ([6fbe39a](https://github.com/nolotus/bun-nolo/commit/6fbe39aa934249b14a6905a689568f16622ac2c0))
* **chat:** 合并写入未落库时不发 keyless 读取（fix/dialog-write-before-read） ([c31bb45](https://github.com/nolotus/bun-nolo/commit/c31bb4581a2e315f92f8cf4f927bfe40fa46f9ad))
* **chat:** 媒体卡「打开笔记」可点击，档位卡补译文语言选择并修正高亮 ([e32b963](https://github.com/nolotus/bun-nolo/commit/e32b9636e485bfa5b8c6b938e3a956655280afd1))
* **chat:** 媒体卡挂载对账服务端真值，确认后冻结并补全进度信息 ([0b01bd8](https://github.com/nolotus/bun-nolo/commit/0b01bd8345366870cfb70d4a1eaee4dda4be6080))
* **chat:** 媒体步骤卡 quoted 状态可开始转写，完成卡可直接下载 TXT ([62c6ad3](https://github.com/nolotus/bun-nolo/commit/62c6ad3705191980cbd8b12f7f9f9c77c2028359))
* **chat:** 客户端出站 seam 补齐 reasoning strip 通道，三 seam 判据对齐 ([ba3ffd1](https://github.com/nolotus/bun-nolo/commit/ba3ffd1ea73457aab978265df00974bff7944e0a))
* **chat:** 带下载入口的媒体产出卡默认展开，不再被折叠吞掉 ([612df63](https://github.com/nolotus/bun-nolo/commit/612df63fef0830764afa85dd5b325a6c8534571e))
* **chat:** 平台凭据缺失时引导登录而非显示原始 401 ([8af73bd](https://github.com/nolotus/bun-nolo/commit/8af73bd1b3ed8dd1f8766027d7d743358c7e1778))
* **chat:** 并入 C 修正提交（移除读闸门，保留 dialogKey 透传） ([e6ab920](https://github.com/nolotus/bun-nolo/commit/e6ab92078dea3307fb1aaa6bf89b2d21b59fc093))
* **chat:** 恢复 compact 工具组的层级缩进 ([056421f](https://github.com/nolotus/bun-nolo/commit/056421f841dfac5e5ad2d8d05b2d5628ba86f3f2))
* **chat:** 生图失败错误分类与 Gemini 工具签名回放 ([ae1aa10](https://github.com/nolotus/bun-nolo/commit/ae1aa10e98df640f9c2a66add54427e2e9e53475))
* **chat:** 移除与 initMsgs 契约冲突的读闸门，保留 dialogKey 透传 ([6015bc6](https://github.com/nolotus/bun-nolo/commit/6015bc6c58874c333f28beffbce3d9914714b3a5))
* **chat:** 非流式回包按实际发出 wire 解析，服务端补 Responses→chat 保险 ([38ce760](https://github.com/nolotus/bun-nolo/commit/38ce760a38752bd0191c7063ad97067af892d867))
* **chat:** 首页占位输入框上传按钮一次点击即打开文件选择器 ([bd88650](https://github.com/nolotus/bun-nolo/commit/bd88650122b58428b26781bd81ba3450d44371c1))
* **chrome:** default the connector upload root to ~/.nolo/uploads ([016b7c6](https://github.com/nolotus/bun-nolo/commit/016b7c63013289149d604bf34b355ad4000012b9))
* **cli:** 402 余额不足识别与紧凑显示，并清理 statusInferred 死字段 ([798cdee](https://github.com/nolotus/bun-nolo/commit/798cdee07766eea1efb968042dd4fabeed6a2096))
* **cli:** 429 失败提示压缩为跟随 locale 的 3 行并去重噪音 ([6126190](https://github.com/nolotus/bun-nolo/commit/6126190357e30a39b685feed84f1c7a26aa78b83))
* **cli:** address review follow-ups in Windows self-update helper ([350668d](https://github.com/nolotus/bun-nolo/commit/350668d4685163f35e4b8a79f69b51b351fb7889))
* **cli:** align tui orchestration tools and localize labels ([6e4f566](https://github.com/nolotus/bun-nolo/commit/6e4f566139e5cec909a2fcf3560312eb01a83420))
* **cli:** ask_user 文本上屏前统一清洗（转义/控制字符/凭据） ([2793777](https://github.com/nolotus/bun-nolo/commit/2793777813f9746c65b18405b3a66f2b6ffffc26))
* **cli:** attribute the connector precheck to the connector hint ([4f1bcde](https://github.com/nolotus/bun-nolo/commit/4f1bcdedc416f26761902a8f3482be5de26a44ff))
* **cli:** avoid ephemeral port collisions for the local authority broker ([34d5051](https://github.com/nolotus/bun-nolo/commit/34d50517855e31b18384334780e1a5b5c63d1c32))
* **cli:** clarify shared subscription notice ([afe1e7b](https://github.com/nolotus/bun-nolo/commit/afe1e7bb318f53076a368c17b65bf8e0d3fca33d))
* **cli:** discover standard OpenCode user installation ([c3a90ae](https://github.com/nolotus/bun-nolo/commit/c3a90ae4bb7b2cb40139a41a9f688f6d9681d858))
* **cli:** distinguish agent creation from provider verification ([96bb953](https://github.com/nolotus/bun-nolo/commit/96bb9531b19352a97a1b2f97c62bd6914755b6bc))
* **cli:** explain 429 cooldown recovery and auto-clear on quota reset ([37d63f2](https://github.com/nolotus/bun-nolo/commit/37d63f2106c41f9a147364c639d781b3f4934beb))
* **cli:** gate the platform gemini sentinel by the model that actually reaches upstream ([b2423ec](https://github.com/nolotus/bun-nolo/commit/b2423ec4961a22291df7691c7d14b4205b328d5a))
* **cli:** guide users who are not logged in instead of dumping a 401 blob ([82f79bf](https://github.com/nolotus/bun-nolo/commit/82f79bf674c9a9ea10f8e93bc24376794a6ff335))
* **cli:** implement per-call shell approval bridge for shared agents ([fa9e8f4](https://github.com/nolotus/bun-nolo/commit/fa9e8f43998b6fea0b38c8cd7ca01e541f423977))
* **cli:** import readCredentialAvailability and align builtin nolo test ([06ee129](https://github.com/nolotus/bun-nolo/commit/06ee129dda708f04147645850f7545aa89f4445e))
* **cli:** integrate Codex cancellation and phase diagnostics ([ae5a6ab](https://github.com/nolotus/bun-nolo/commit/ae5a6ab626448d2f669831f36ec776a3656a0f63))
* **cli:** keep attention-worthy editFile failures and action gates visible ([5bfeb51](https://github.com/nolotus/bun-nolo/commit/5bfeb51215da5721131e17f1a093ca5fcf77ed9f))
* **cli:** keep the TUI run panel scoped to the current dialog ([b3b4bfb](https://github.com/nolotus/bun-nolo/commit/b3b4bfbf29ef74b1ea00e82bfd0284d85e2aa566))
* **cli:** keep Web/UI dependencies out of the CLI bundle graph ([c9e2cbf](https://github.com/nolotus/bun-nolo/commit/c9e2cbf7d517ed6add4621f804feda7c773409d3))
* **cli:** keep Windows self-update from orphaning launch shims ([5df1532](https://github.com/nolotus/bun-nolo/commit/5df1532b74c8be611ecdfbc284e2db7c2be027cf))
* **cli:** let the local run branch accept runtimeKey=local ([0cc50ce](https://github.com/nolotus/bun-nolo/commit/0cc50cecb7901ac54b3a5e99acc0aa61e4a6cfd9))
* **cli:** merge remote dialog history restore ([e48a05c](https://github.com/nolotus/bun-nolo/commit/e48a05ca2cbbd418bc9499230abe35039718bfac))
* **cli:** narrow string type in shell command preview ([a49f57e](https://github.com/nolotus/bun-nolo/commit/a49f57e84c0973779218505aca5bf5c29a08fd2d))
* **cli:** pass allowCredentialConcurrency through the CLI startAgentRun executor ([0115f3f](https://github.com/nolotus/bun-nolo/commit/0115f3f9da34609ad46721157c904e4a11df3701))
* **cli:** pin ps locale when reading process start time ([55984cd](https://github.com/nolotus/bun-nolo/commit/55984cd0894e02d859c9367ac0ffaed524048263))
* **cli:** pin Windows self-update version and add startup diagnostics ([6806e51](https://github.com/nolotus/bun-nolo/commit/6806e518254091d926669b2dd3543245b513b41c))
* **cli:** point owner_origin_mismatch 403 at the missing connector, not credentials ([4b38641](https://github.com/nolotus/bun-nolo/commit/4b386417233a642f8ee71f86f5957764ae2817b4))
* **cli:** polish Firefox connector advice and --browser parsing ([2cf4d34](https://github.com/nolotus/bun-nolo/commit/2cf4d34b313daf2e7034fe7242992a3ff3c22ee6))
* **cli:** preserve local authority database ownership ([7bfd253](https://github.com/nolotus/bun-nolo/commit/7bfd2532535a7cd40983d8da0db55bebf8665c56))
* **cli:** propagate Codex cancellation and trace request phases ([548ff9a](https://github.com/nolotus/bun-nolo/commit/548ff9ae2ca066d1ffbb358eb3580bd474848bb5))
* **cli:** recognize the Firefox connector in `nolo chrome` status and install ([d7ead10](https://github.com/nolotus/bun-nolo/commit/d7ead10b0276c3e5e6bbbf7bf477e9c7a473d417))
* **cli:** refresh the TUI switcher without reviving deleted agents ([c0a17ab](https://github.com/nolotus/bun-nolo/commit/c0a17abf403afa5e8c0ca753c549b9fce28f3971))
* **cli:** report Chrome and Firefox connector status independently ([add35e9](https://github.com/nolotus/bun-nolo/commit/add35e9ffd8f9cba17cf7aa86692d555266d06aa))
* **cli:** report idle instead of done when a run's stream is interrupted ([1df0430](https://github.com/nolotus/bun-nolo/commit/1df0430625521ff59ded3f0bba408edb33c4c357))
* **cli:** restore remote dialog history when the local copy is empty ([eb008d8](https://github.com/nolotus/bun-nolo/commit/eb008d897a8778fca1641dabbbdaee851c5b8fa8))
* **cli:** restore the bundle boundary so the publish artifact builds ([771d81b](https://github.com/nolotus/bun-nolo/commit/771d81b9395a20a1e3f6ecbb46c91e99a72972ce))
* **cli:** restore the four secret classes the name-form check excluded ([720d3f7](https://github.com/nolotus/bun-nolo/commit/720d3f77bda3da24cbd57f475745ec855f5e23d9))
* **cli:** route shared OAuth agents to the local owner proxy in auto mode ([f91fce6](https://github.com/nolotus/bun-nolo/commit/f91fce61bf28e9a6189b9d0d57fbc6d2813f1ed5))
* **cli:** ship level's native closure inside the npm package ([e2fc274](https://github.com/nolotus/bun-nolo/commit/e2fc274e4369267d9e4b8762e1cb2ccc4c19f198))
* **cli:** startAgentRun 遇到非本地 runtimeKey 直接报错 ([3b5a2c8](https://github.com/nolotus/bun-nolo/commit/3b5a2c8e290a5d1c0e8d4a0397e57793bf3ad3c4))
* **cli:** stop blaming /switch history for every invalid_request_error 400 ([14db24f](https://github.com/nolotus/bun-nolo/commit/14db24f3827c01cdaa951e732bc9ab5958f03e35))
* **cli:** stop dumping the platform JSON for the not-logged-in 401 ([c450d13](https://github.com/nolotus/bun-nolo/commit/c450d13e2620272889caa1425f72dc69e839e64d))
* **cli:** stop flagging code expressions as secrets while still catching pasted ones ([4547cfb](https://github.com/nolotus/bun-nolo/commit/4547cfbcbfbaadafe49e3afc7fa4ad5404a3a218))
* **cli:** strip admission OVERRIDES fields from owner-required chat body ([9d01235](https://github.com/nolotus/bun-nolo/commit/9d01235f3c1097a6ddc1228efb46da5642b27e42))
* **cli:** surface HTTP failure before owner route ack and classify owner proxy ([4b6d24f](https://github.com/nolotus/bun-nolo/commit/4b6d24fbc90f03ebc600969fc7780d7419c3484b))
* **cli:** treat --prompt "" as explicit prompt clearing ([65a0100](https://github.com/nolotus/bun-nolo/commit/65a01005ccbfda5592c97692a15510302cc9bfb0))
* **cli:** TUI context 占用口径统一，当前 agent 窗口按 slug 解析 ([94b5872](https://github.com/nolotus/bun-nolo/commit/94b5872627276bde2085bc6db95cd3f5b4516a18))
* **cli:** TUI 渲染 show_interaction 卡片并统一失败文案脱敏 ([ec0a515](https://github.com/nolotus/bun-nolo/commit/ec0a515376b50d4e4c35a5ee1a648b260deafa95))
* **cli:** 修复 nolo connect --ws 的静默卡死与热重连 ([5fdd8a3](https://github.com/nolotus/bun-nolo/commit/5fdd8a34db4ab614f47375a3a021be26f21b1a82))
* **cli:** 删除/更新 agent 后失效本地缓存（此前静默残留） ([db9034c](https://github.com/nolotus/bun-nolo/commit/db9034ca9059d1e32b714400fa2f56f264a86a6b))
* **cli:** 子对话默认不显示，各端统一隐藏 run 派发产生的对话 ([fd352d9](https://github.com/nolotus/bun-nolo/commit/fd352d94e52a891ea916e531ebf3e2cdf86de070))
* **cli:** 把后台进程计数搬进运行区并显示标题与耗时 ([e3f509c](https://github.com/nolotus/bun-nolo/commit/e3f509c601e7b5d20e56ee50561e0bb29900c273))
* **cli:** 更新 agent create 测试断言至 claude-sonnet-5-5 ([17e10cf](https://github.com/nolotus/bun-nolo/commit/17e10cf8244560001e21bef97c63d5801bba67e4))
* **cli:** 机器工具路由 LOW 分片 L1/L2/L4/L5 收紧为 fail-closed ([38ce543](https://github.com/nolotus/bun-nolo/commit/38ce543a92734a0beb4f783b738ddacef778f10c))
* **cli:** 派发时回填 agent 展示名，避免 run 卡片只显示「子智能体」 ([04fafce](https://github.com/nolotus/bun-nolo/commit/04fafce63c930be779da5f5105331ee65794cb57))
* **commandcode:** 修正 MiMo V2.6 Pro 上下文窗口并校准模型目录 ([3d69bfa](https://github.com/nolotus/bun-nolo/commit/3d69bfaf518774eed2e709e3c4c84862e0818db3))
* **compaction:** bound summary fallback and propagate cancellation ([c430ffe](https://github.com/nolotus/bun-nolo/commit/c430ffe27e38b3611bacc69d2c41c2a7df705ad0))
* **compaction:** cap summary input by absolute token budget ([e0c6f93](https://github.com/nolotus/bun-nolo/commit/e0c6f9356c1983785131c8dfe3a95d129062c3c5))
* **compaction:** integrate absolute summary-input token cap into alpha ([a9ee46c](https://github.com/nolotus/bun-nolo/commit/a9ee46c86853044cfd3377d85024da53ed8dba0a))
* **copy:** unify auth error presentation and recharge currency display ([9596cf9](https://github.com/nolotus/bun-nolo/commit/9596cf9deb578d090c26e6a9ce1703caf60df70e))
* **credit-gates:** gate 199 tier only on platform-paid premium models ([585e395](https://github.com/nolotus/bun-nolo/commit/585e3952340968a89b8d75eecc1e22445ac50e92))
* **database-engine:** 用 sha256 锁消除 blob refCount 的并发丢失更新 ([0eecd37](https://github.com/nolotus/bun-nolo/commit/0eecd37ec96d9a2363435a41fdbb17a475498fc3))
* **database:** authenticate uploads and prevent cross-user file overwrites ([972bdf6](https://github.com/nolotus/bun-nolo/commit/972bdf6f4869889412dae2723fb0879032273445))
* **database:** blob 归零被清空而非删除，共享内容随之丢失 ([6ef00e2](https://github.com/nolotus/bun-nolo/commit/6ef00e2d35b397fa69d267543b851f5152e3ca14))
* **database:** 阻止 chat-proxy 角色抢走共享 LevelDB 锁 ([7e04a53](https://github.com/nolotus/bun-nolo/commit/7e04a532a5a19186963d9e9b18e045d9aabaf786))
* **deps:** upgrade xlsx to 0.20.3 via SheetJS CDN and echarts to 6.1.0 ([bdce6bb](https://github.com/nolotus/bun-nolo/commit/bdce6bbae3225d027ffa29ea9c24ff7e78e547df))
* **desktop:** prevent onboarding loss on path click and close only on real completion ([87bc342](https://github.com/nolotus/bun-nolo/commit/87bc342def3c0950260fdf42fe369de7c92e7a43))
* **desktop:** support concurrent Chrome and Firefox browser connectors ([3d67aed](https://github.com/nolotus/bun-nolo/commit/3d67aed82f170f6ee3542114bd6951a1a98d473b))
* **e2e:** 空间上传定位器冲突、过期 read_page 断言与 playwright 启动器告警 ([f18025e](https://github.com/nolotus/bun-nolo/commit/f18025e00786e631330004934d5e059b66b87ee9))
* **evolution:** prioritize deep review and reject incomplete actionable verdicts ([b9fb053](https://github.com/nolotus/bun-nolo/commit/b9fb053f73060cb0343df253d4bef6054bf84116))
* **guide:** replace internal smoke-test copy with a 3-step quick start ([4a43bf5](https://github.com/nolotus/bun-nolo/commit/4a43bf5c2b68ebc02c964b7e3b7db22f283b6fbe))
* **home:** align quick chat greeting with ui scale and sync its source contract ([f904b32](https://github.com/nolotus/bun-nolo/commit/f904b32fae0550a9248d487440e48a22928998ff))
* **i18n:** add missing zh-Hant and ja share dialog keys ([1121891](https://github.com/nolotus/bun-nolo/commit/112189199a973881ca05d340b3e0c77fa8e46dfc))
* **layout:** replace illustrated camp footer with quiet footer and fix scroll phantom space ([0a46b46](https://github.com/nolotus/bun-nolo/commit/0a46b461f97e49a5d34567bbf3713fd328a1e504))
* **llm:** correct Mistral context windows from the live model list ([8149209](https://github.com/nolotus/bun-nolo/commit/8149209b50f725fc567851dc487f0fa62b60dfc1))
* **media:** close review follow-ups on confirmation, depth and progress card ([df1a8b8](https://github.com/nolotus/bun-nolo/commit/df1a8b888978e704415b621b81694e4be82ff678))
* **media:** confirm media job starts from the card without silent billing ([4183d29](https://github.com/nolotus/bun-nolo/commit/4183d299ff546bc636cf142d30961f906de7c4f6))
* **media:** guard the pending card against malformed numbers and ranges ([113bd32](https://github.com/nolotus/bun-nolo/commit/113bd328babd01ebdd3b0e8a09ecb4394a183624))
* **media:** integrate authoritative transcription cards into alpha ([a81b72e](https://github.com/nolotus/bun-nolo/commit/a81b72e8ea6572c6bd6611a8d27e5c18fffecbea))
* **media:** integrate read-only transcription queries into alpha ([b0d3168](https://github.com/nolotus/bun-nolo/commit/b0d3168b4ac94814d7c6bfe51669cc48356bd54e))
* **media:** keep back-to-quote on the pending job's own quote card ([e27dcb6](https://github.com/nolotus/bun-nolo/commit/e27dcb6e1aec4e947832ac9b9c52d49700d0e5d6))
* **media:** keep target language in the translate confirmation envelope ([3ba699e](https://github.com/nolotus/bun-nolo/commit/3ba699e459e06948e101b1a0e02a9dd8b9f72eb4))
* **media:** let failed or cancelled jobs resume and open notes from chat ([d4f6582](https://github.com/nolotus/bun-nolo/commit/d4f65823705544a7375d01f60a92e9db162d9bf3))
* **media:** make confirmation a real pause instead of a false success ([9e323ee](https://github.com/nolotus/bun-nolo/commit/9e323eeb95aed71aca9ed15f771ffb52d92b67e3))
* **media:** query transcription progress and reuse existing text ([2e99ebb](https://github.com/nolotus/bun-nolo/commit/2e99ebb0d059c55446237bbbe0a7131f02ba5145))
* **media:** reject translation requests without a target language ([3df8629](https://github.com/nolotus/bun-nolo/commit/3df8629c721deb3b9e3f2a4b13fc676f2b135967))
* **media:** restore authoritative transcription card state and text ([60ef27c](https://github.com/nolotus/bun-nolo/commit/60ef27c03bdbe18305c07724f8677b5ac2b455a2))
* **media:** show the pending job's own quote and cancel a slow quote request ([8b14864](https://github.com/nolotus/bun-nolo/commit/8b148647ec71ff38bd57692bfd981b7d87dd0c39))
* **media:** STT 门禁按有效路由判定，外部工具禁止负余额扣费，DeepSeek 关思考 ([2a22e25](https://github.com/nolotus/bun-nolo/commit/2a22e252b2a0fc4acff6139946e4faac2040e4ef))
* **media:** 修双语 DOCX 链路的授权等待、job 复用与产物可读性 ([b2068b8](https://github.com/nolotus/bun-nolo/commit/b2068b86240c175c1ce85be19db85d44b4b8f698))
* **media:** 媒体任务启动改为服务端授权，新增自动执行额度 ([118cac6](https://github.com/nolotus/bun-nolo/commit/118cac67674875553e96a965a94b9ca5b96517a5))
* **media:** 媒体任务绑定对话并以可信 agent 兜底唤醒 ([1a45b55](https://github.com/nolotus/bun-nolo/commit/1a45b550552df6c95929a37b05e623a19a2f6b3a))
* **media:** 媒体原子工具的模型可见内容不再被 UI 状态行顶替 ([48b0f47](https://github.com/nolotus/bun-nolo/commit/48b0f47e4b07bb9946d9318244142ea85676cbd9))
* **media:** 媒体链路去 xAI 硬依赖，并修两条计费缺陷 ([f039972](https://github.com/nolotus/bun-nolo/commit/f0399722a2cea76b8556cbc0fda7a15e961ba455))
* **memory:** clarify deletion preview target mismatches ([7f336a8](https://github.com/nolotus/bun-nolo/commit/7f336a86f909791585e8807c81ad889acc89dfbf))
* **memory:** let deleteMemory retire recalled vNext states ([00b7fab](https://github.com/nolotus/bun-nolo/commit/00b7fabbaec26b01126ae7b19e4b7179f0e4c750))
* **memory:** stop no_op legacy items from pinning the lazy-promotion head ([60da072](https://github.com/nolotus/bun-nolo/commit/60da0725301415928de8a9de664b8163661b609c))
* **memory:** vNext shadow read 纳入同一套后台节流（单飞 + 冷却） ([0ec9985](https://github.com/nolotus/bun-nolo/commit/0ec9985fdb7baefdcea7f2d1227cffb253f54662))
* **memory:** 收紧 vNext 懒提升的并发与频率（进程单飞 + owner 冷却 + 默认超时） ([ace3d73](https://github.com/nolotus/bun-nolo/commit/ace3d73435b3e11099d9c9cd4cc4eaab7e7c6e61))
* **message:** carry explicit dialog id for execution-layer message writes ([fed8637](https://github.com/nolotus/bun-nolo/commit/fed8637f89a490e33936e677e9c1faa828cf6239))
* **message:** exclude transient dialog routing hint from fixed-id persistence ([de7808a](https://github.com/nolotus/bun-nolo/commit/de7808a885025f85e2de5a6fc5510cf836d8f823))
* **message:** fail closed for tool messages without dialog identity ([a0c4278](https://github.com/nolotus/bun-nolo/commit/a0c4278550bf2d48fe5803c60645a32a725a5367))
* **message:** parse dialog identity without fixed dash positions ([915e9e8](https://github.com/nolotus/bun-nolo/commit/915e9e856c86f9a78213f6342f0e468b47be034f))
* **message:** reject unscoped streaming writes instead of targeting active dialog ([67b45d8](https://github.com/nolotus/bun-nolo/commit/67b45d8330f5cb1f4bd51aa45df64342ab2f9226))
* **message:** strip execution-only dialog id from durable tool messages ([d26d739](https://github.com/nolotus/bun-nolo/commit/d26d739f6ec0d798ad3fcea80ad504a557fa43a6))
* **message:** use delimiter-aware dialog identity for message writes ([6a5955a](https://github.com/nolotus/bun-nolo/commit/6a5955a2227b4e4246ea82c4b9603e2b8603c9aa))
* **oauth:** surface server-side token refresh failures and stop retrying dead credentials ([a4a5ce1](https://github.com/nolotus/bun-nolo/commit/a4a5ce1031539be8d45640642b579a377c498b89))
* **oauth:** treat OpenAI's invalid_refresh_token as a permanent refresh failure ([5cb63b1](https://github.com/nolotus/bun-nolo/commit/5cb63b104dfe55ab0d1249110bfc7ab47ccb2bdc))
* **open-source:** eliminate private auth import from useRechargeCreditWatch ([f3c50af](https://github.com/nolotus/bun-nolo/commit/f3c50af2a4fe482376e89f62c4b3f434c2241b91))
* **openai:** luna 的 tools+reasoning_effort 规则收敛到唯一构造点 ([42ab61e](https://github.com/nolotus/bun-nolo/commit/42ab61eff53462377c2ebed15a30035296701c10))
* **prompt:** align lifecycle budgets and delivery scope contracts ([f59b9e3](https://github.com/nolotus/bun-nolo/commit/f59b9e3421d9bbae89b0948e00fd5380cf79a318))
* **prompt:** 修复模板字符串里的裸反引号导致 CLI 启动崩溃 ([a9ad456](https://github.com/nolotus/bun-nolo/commit/a9ad4565b1a6d925417917acbe02c5af15a8eb7f))
* **provider-errors:** honor LithosAI upstream contracts (retry-after-ms, x-should-retry, quota 402) ([2150bb9](https://github.com/nolotus/bun-nolo/commit/2150bb91ade7f6c70dc047a288ff4f68cede509b))
* **providers:** register lithosai-api in the provider key preset allowlist ([0c94a09](https://github.com/nolotus/bun-nolo/commit/0c94a095e63a0e4dd0f98b256100d72436114b73))
* **quick-chat:** 取消档位与模型层覆盖，选中 agent 即执行对象（1:1） ([ce35b31](https://github.com/nolotus/bun-nolo/commit/ce35b313ae757f1ae403358dd0dc057ade79be17))
* **recharge:** activate the popular and best-value tier badges ([95f3b79](https://github.com/nolotus/bun-nolo/commit/95f3b79da7c90b8a259e02aba68156986cff5032))
* **release:** CLI 规划失败必须变红，去掉 push 自动发布，加产物 smoke ([83b25b5](https://github.com/nolotus/bun-nolo/commit/83b25b5a87981821b835d656c58fc79f57f1b781))
* **release:** 恢复 CLI/desktop 版本基线到最高可达 alpha tag ([3a8b682](https://github.com/nolotus/bun-nolo/commit/3a8b6827edafdb58677dc1a5b6b490e280f380c5))
* **render:** make the topbar active state unmistakable and calm the download cta ([60103e8](https://github.com/nolotus/bun-nolo/commit/60103e836bfe9794beb1ff5ca08649cc3fa307df))
* **render:** show code copy failure feedback ([0e0ecb2](https://github.com/nolotus/bun-nolo/commit/0e0ecb297b4db88a8ed893076b531dd9412793d7))
* **render:** 修复表格页行加载被静默丢弃与表切换状态竞争 ([5fba9c1](https://github.com/nolotus/bun-nolo/commit/5fba9c1f009cb82def7eaf075784162cc227a126))
* **render:** 新建页面不再先渲染上一篇正文 ([7b045cf](https://github.com/nolotus/bun-nolo/commit/7b045cfe602a6cc98d97e3960c636e1bc5e2933e))
* **rn:** bind message submission to the screen dialog key ([f5d64d5](https://github.com/nolotus/bun-nolo/commit/f5d64d5a38a465e0431939628e068f3b007e3051))
* **rn:** scope composer stop/queue/draft to the screen dialog key ([75ae86e](https://github.com/nolotus/bun-nolo/commit/75ae86e4eff511fb156f9bc6a9994034e36b2f5f))
* **runtime:** construct isolated mount namespace root before Bubblewrap mounts ([1928152](https://github.com/nolotus/bun-nolo/commit/19281521c42cb68293b19eef9153820b154cec61))
* **runtime:** harden docker sandbox admission invariants ([dc72859](https://github.com/nolotus/bun-nolo/commit/dc72859e4c14e46d2e847e5137e79bd8ecf4d971))
* **runtime:** keep Gemini tool enums string-only ([068effa](https://github.com/nolotus/bun-nolo/commit/068effa8206094c1874ebd41f34307a9d1ac1d89))
* **runtime:** RunGrant/ExecutionBackend 权限归一化与路由改为 fail-closed ([6f1bfe6](https://github.com/nolotus/bun-nolo/commit/6f1bfe6a6f570521370c669e35a968b72b30f354))
* **sandbox:** F6 以 seccomp 禁止沙箱创建 AF_UNIX socket 与 io_uring ([0f235ca](https://github.com/nolotus/bun-nolo/commit/0f235ca6ac25df6cb5194530fee0d322c4a8e4c6))
* **sandbox:** reject invalid deadlines and report timed-out commands as failures ([3a77059](https://github.com/nolotus/bun-nolo/commit/3a77059b49d8b1642d45668f8f00fa622d5a8ac6))
* **sandbox:** require explicit execShell tool authority in ticket ([d551bea](https://github.com/nolotus/bun-nolo/commit/d551bead610afc827e6c11b62399a8102b2a0cbb))
* **sandbox:** revalidate lease roots immediately before sandbox launch ([c097d4f](https://github.com/nolotus/bun-nolo/commit/c097d4f403ecb105bcf80c89522a37605678ba8a))
* **sandbox:** 本地验证修复 Bubblewrap 后端 F1–F4 并记录 F6 发布阻塞 ([b7b9727](https://github.com/nolotus/bun-nolo/commit/b7b9727ad4153c2cc111f173863f86c8dd0a19b4)), closes [#114](https://github.com/nolotus/bun-nolo/issues/114)
* **security:** restrict machine runs to the caller's own machines ([e167a53](https://github.com/nolotus/bun-nolo/commit/e167a5356680d51d037153a787ef14c758676659))
* **server:** admit quickChatModelOverride only when it resolves back to the caller ([145f6c3](https://github.com/nolotus/bun-nolo/commit/145f6c319b4bfda0bc06dce65c0ac0d44ff59676))
* **server:** bind OAuth-sourced credentials to their official upstream endpoints ([f418d54](https://github.com/nolotus/bun-nolo/commit/f418d54e8676d645a4e2bfb81d6124a932799d48))
* **server:** clear the server typecheck errors alpha added over main ([497cc72](https://github.com/nolotus/bun-nolo/commit/497cc7278fe51ed0ab64bc95e78d6e3559169202))
* **server:** count implemented anthropic.messages routes as routed ([6e47a61](https://github.com/nolotus/bun-nolo/commit/6e47a61243bb95ef3a3d9aebffe8edf1e8676a65))
* **server:** DeepSeek Flash 兜底改走 Baseten 并修正 Responses→chat 转换 ([e4621ef](https://github.com/nolotus/bun-nolo/commit/e4621ef38d6084f3e889f43424bd81c381c5ab62))
* **server:** return readable media job errors when ffmpeg is missing ([977e8c6](https://github.com/nolotus/bun-nolo/commit/977e8c60b145c08c70138af759fc19627f53c6b1))
* **shared:** register mistral-plan and openrouter-api in the key preset allowlist ([1091586](https://github.com/nolotus/bun-nolo/commit/10915864d03107461d744a3bb36e0fd0c8b88ba0))
* **skills:** make subscription agent setup project independent ([a9c90ba](https://github.com/nolotus/bun-nolo/commit/a9c90bab7c1436d299dc7762fea851e4a7309a72))
* **stylex:** expand last 5 silently-dropped background/border shorthands ([f5f4fa9](https://github.com/nolotus/bun-nolo/commit/f5f4fa968570c4f97ed666a84f4838d89546ba8d))
* **sync:** write main-side fixes back into alpha ([baa2fc2](https://github.com/nolotus/bun-nolo/commit/baa2fc2e579b2bb1c24010cd652606b55f1297c9))
* **test:** keep git hook env from rewriting the real repository ([a8808a5](https://github.com/nolotus/bun-nolo/commit/a8808a5413949c750b1950731b002945dea18793))
* **test:** stop StyleX runtime crash in full suite and stop pre-push misflagging shared unhandled errors ([f3b794f](https://github.com/nolotus/bun-nolo/commit/f3b794f6aec4382d7cc945ab6297d8a6e96b8aac))
* **test:** use @babel/parser AST in reduxBoundaryGuard ([0a1d501](https://github.com/nolotus/bun-nolo/commit/0a1d501319890cb2d37bc87c3d3ad54f41eba843))
* **theme:** align first-paint font preferences with runtime ([52e2c56](https://github.com/nolotus/bun-nolo/commit/52e2c5630e45e899d8c6dab8ce88c4a2a8633c39))
* **theme:** elevate dark chat composer background ([3238958](https://github.com/nolotus/bun-nolo/commit/3238958c795f3ce508f6bd15746a6356fe129390))
* **tui:** cancel startup memory recall with the active turn ([9ad6824](https://github.com/nolotus/bun-nolo/commit/9ad68243be26739aed20c6829714d9a5b08223d0))
* **tui:** clear stale composer lines after welcome resize ([edae83b](https://github.com/nolotus/bun-nolo/commit/edae83b063d882c87a251948b237624fc723b29d))
* **tui:** ground learn review in visible evidence ([1395a09](https://github.com/nolotus/bun-nolo/commit/1395a09004cf539326576779af7e98ec94b37866))
* **tui:** keep image attachments when a busy turn queues the message ([167a8eb](https://github.com/nolotus/bun-nolo/commit/167a8ebca602d9cc5563b79ff0170f8927874306))
* **tui:** preserve help i18n contract for /learn ([3c03976](https://github.com/nolotus/bun-nolo/commit/3c03976919e9d6250a7ff489064104f4b976aaa0))
* **tui:** remove duration and output tokens summary from turn end ([b86d1e9](https://github.com/nolotus/bun-nolo/commit/b86d1e96cf5406a71f0c22723fa4bce0679d1aee))
* **tui:** stop welcome banner overlapping the first transcript turn ([49d14ff](https://github.com/nolotus/bun-nolo/commit/49d14ff25ff189c87ccd7f0dcc15961555de95c5))
* **types:** clear pre-existing typecheck errors in web, server and ai ([b589477](https://github.com/nolotus/bun-nolo/commit/b58947721deaf97e837a6ad96a5a4aae60c57256))
* **types:** restore agent-runtime typecheck on alpha ([#108](https://github.com/nolotus/bun-nolo/issues/108)) ([d033dcc](https://github.com/nolotus/bun-nolo/commit/d033dcc69b342a90d4dd3bcbeca09aae8d114d5f))
* **types:** 清理既有类型错误与 skillProjectionGuard 失败（零运行时行为变化） ([73f1bf1](https://github.com/nolotus/bun-nolo/commit/73f1bf13f9216f5e020dc42b04af49310437d79a))
* **ui:** converge home page font weights, radii and type scale to UI standard ([1f09edf](https://github.com/nolotus/bun-nolo/commit/1f09edfa36a0320b4e789073cffc5927847f3e25))
* **ui:** raise price-text contrast, label pricing search, keep avatar text >=12px ([3bbae4c](https://github.com/nolotus/bun-nolo/commit/3bbae4c90b0d0f161a3e54bc03acfadd3c54569e))
* **web:** bootstrap first-frame currentServer from the runtime origin ([dfef3f2](https://github.com/nolotus/bun-nolo/commit/dfef3f25e63cba7ebaa76394d28812ab3cafc958))
* **web:** ensure native button type forwarding and boost QuickChat focus-within specificity ([248639f](https://github.com/nolotus/bun-nolo/commit/248639f71883ea6598278c27886bd6e5326b7bb3))
* **web:** resolve post-deploy chunk purge hang, server-owned message flicker, and stylex hover/focus defects ([a66a64c](https://github.com/nolotus/bun-nolo/commit/a66a64c265fddcb659a11b7ce8916c7bca0cbdf7))
* **web:** 修复暗色模式下开源可信区块白底浅色字 ([771f9c3](https://github.com/nolotus/bun-nolo/commit/771f9c3b13f44b6045604ccb16ed1a0a65a8ca06))
* **workbench:** cancel pane resize on Escape ([48496ec](https://github.com/nolotus/bun-nolo/commit/48496eca29ab687689c4778542303a5d4229e215))
* **workbench:** ignore click jitter below the drag deadzone ([313d43d](https://github.com/nolotus/bun-nolo/commit/313d43dd86fc9c13e538951d676e9271550c4bb0))

### Performance Improvements

* **agent-runtime:** Anthropic prompt cache 回合边界 1h 断点 ([e27e122](https://github.com/nolotus/bun-nolo/commit/e27e122fd813136aa74ac1b86b662d14214aaf1d))
* **agent-runtime:** Codex/Devin 请求身份按会话稳定，修回合内缓存路由失效 ([e22020d](https://github.com/nolotus/bun-nolo/commit/e22020d0c9e42952ebc9afe382d87f6e195458dc))
* **agent-runtime:** optimize agent loop speed via read concurrency and stream fast-exit ([c0cb48a](https://github.com/nolotus/bun-nolo/commit/c0cb48a060ef341b74c180ab75137c29de705982))
* **agent-runtime:** optimize cache routing affinity and tool token governance ([9c39e7c](https://github.com/nolotus/bun-nolo/commit/9c39e7cbf9f7ba33b49f4b7d172f3fc9de70088e))
* **agent-runtime:** optimize shell execution via non-login default and memoize tool projections ([36df14a](https://github.com/nolotus/bun-nolo/commit/36df14ab37f21eac2f7ce5141bed7066825e4e26))
* **agent-runtime:** stream codex first output timing and support delta callbacks ([4642a20](https://github.com/nolotus/bun-nolo/commit/4642a20c485ae0eca2393b3e5802f3934d67503e))
* **agent:** agent run 对话读取带上 key，避免全库扫描 ([b328190](https://github.com/nolotus/bun-nolo/commit/b3281905ecd0ee2cd72112edeff02dd69acbe275))
* **agent:** 收窄 dispatchIntent 正则，避免日常词误锁完整编排协议 ([b04cc80](https://github.com/nolotus/bun-nolo/commit/b04cc8081f4817347f48fcc2cef3323edb1dc7fa))
* **agent:** 瘦身 TUI 常驻上下文（技能清单/shell 生命周期段/网页段） ([196682b](https://github.com/nolotus/bun-nolo/commit/196682b94f4d076b1cf0dae053340d623d6ee03e))
* **ai:** prompt_cache_key 纳入工具定义，修复生产未接线 ([4f278b4](https://github.com/nolotus/bun-nolo/commit/4f278b4a5946587614b5546879cd4199d3785b20))
* **auth:** integrate reviewed US identity bootstrap and module preloads ([514d7e0](https://github.com/nolotus/bun-nolo/commit/514d7e045f8a94306b47c8208ef7dec2d44e7f1a))
* **auth:** restore cloud identity before hydration and preload entry modules ([5132970](https://github.com/nolotus/bun-nolo/commit/51329700b1c9c8ee8d6f99bd002d9e1bf86eb640))
* **chat:** stop redundant Markdown re-render on thinking section scroll ([e233022](https://github.com/nolotus/bun-nolo/commit/e2330226a9296e95bffceb553c18108827201e87))
* **chat:** 新对话首条消息等写 ACK 后再发 run（有界 best-effort） ([c4af8cc](https://github.com/nolotus/bun-nolo/commit/c4af8cc1a1eead2340e143955d58d3b63d46d548))
* **cli:** speed up /switch load and humanize agent run cards ([33311ed](https://github.com/nolotus/bun-nolo/commit/33311ed7c14113358dbf1bdad4b3b08c802e3d1b))
* **cli:** stream AGY responses through shared local transport ([a1a267f](https://github.com/nolotus/bun-nolo/commit/a1a267f0ccf369c2a1f15f29a229e9be54c2d763))
* **cli:** stream codex output deltas in local agent runtime ([2ac35ea](https://github.com/nolotus/bun-nolo/commit/2ac35ead3f0ec799eb853b5ae7e11fb0b834554e))
* **cli:** 同一 turn 复用 agent 配置，去掉重复加载 ([d4d4dfb](https://github.com/nolotus/bun-nolo/commit/d4d4dfb01231fccd4c83e0bafecbfc9d2da08aff))
* **cli:** 新会话首轮跳过远端兜底读取，去掉首字白等 ([b4589fc](https://github.com/nolotus/bun-nolo/commit/b4589fc41f786037a6122c914efb4f1874ae2301))
* **server:** 合入对话读取稳定性两块到 alpha（keys-only 回退扫描 + dialogKey 透传） ([f6a6b8d](https://github.com/nolotus/bun-nolo/commit/f6a6b8d632d9777b56deb184014572a9d45a17aa))
* **server:** 合并服务端对话读取 keys-only 回退扫描（fix/dialog-scan-budget） ([152b156](https://github.com/nolotus/bun-nolo/commit/152b15659013a863e23c0cb97f86131298bf843f))
* **server:** 对话读取回退扫描改 keys-only，加预算与降级可观测 ([dd96545](https://github.com/nolotus/bun-nolo/commit/dd965454cebff7c834b47cc146b8c7b6cfa99849))
* **shared:** date-fns 改为按函数导入、yahoo-finance2 改为首次调用时加载，三端启动内存降 5~14MB ([bbbdcd6](https://github.com/nolotus/bun-nolo/commit/bbbdcd6071557fcaeb1e5fa9cdec2824a2d7c513))
* **tui:** bound selection layout and eliminate quadratic long-line wrapping ([eff5e62](https://github.com/nolotus/bun-nolo/commit/eff5e6281b52b58e57fa1f97b3515232cd29adb5))
* **tui:** overlap first-turn memory recall with skill preparation ([9e865aa](https://github.com/nolotus/bun-nolo/commit/9e865aa9dcfb4f29455e73346b24971f2ace22af))
* **tui:** reuse prepared metadata with current turn executors ([63dfdb4](https://github.com/nolotus/bun-nolo/commit/63dfdb413b306da42f56d4796748c83ffe8d7208))
* **tui:** 精简 i18n 运行时入口并按需加载 Cursor provider，TUI 启动内存 -15MB ([d325bab](https://github.com/nolotus/bun-nolo/commit/d325bab5678c543765aa717f5ac824f301c1e36b))
* **tui:** 轮末空闲时把释放的 JS 堆页还给系统，长会话常驻内存不再滞留在峰值 ([0249b27](https://github.com/nolotus/bun-nolo/commit/0249b2710a58afcb3b403110d158bb1ffac92eaf)), closes [#1](https://github.com/nolotus/bun-nolo/issues/1)
* **web:** defer route modules and load locale resources on demand ([951c183](https://github.com/nolotus/bun-nolo/commit/951c183073eda5445681a4e59908dd5757b2f34d))
* **web:** integrate reviewed startup loading into alpha ([890f798](https://github.com/nolotus/bun-nolo/commit/890f798826a811d63ba46500609e34003842e2ba))


## 0.150.0-alpha.1

## 0.150.0-alpha.1 (2026-10-19)

### Features

* **agent-run:** allow dispatching a run onto the host, behind explicit consent ([06931f8](https://github.com/nolotus/bun-nolo/commit/06931f80790659680cc1dfcd4324785b765740e4))
* **agent-run:** let loadSkill grant capability-pack tools to the current run ([cf8a891](https://github.com/nolotus/bun-nolo/commit/cf8a891c530097072303c45c10a8470f8c707529))
* **agent-runtime:** add owner-origin execution contract ([afe99cf](https://github.com/nolotus/bun-nolo/commit/afe99cf8f4045f32aef46a80da403fb69b8b5a37))
* **agent-runtime:** Antigravity 接入 Gemini 4 Argon 占位映射 ([763f004](https://github.com/nolotus/bun-nolo/commit/763f0042c3c1d28b6a2bee450234dae392252404))
* **agent-runtime:** Cloudflare Containers execution backend ([73fc987](https://github.com/nolotus/bun-nolo/commit/73fc98724126abfd21dff3905d68eaa650da26e4))
* **agent-runtime:** Docker 配额核实解耦，本机通道免浏览器核实但仍记账 ([5042852](https://github.com/nolotus/bun-nolo/commit/50428529e4e2a33c0067f87463008504142337d8))
* **agent-runtime:** inject host environment facts into turn context ([9a38352](https://github.com/nolotus/bun-nolo/commit/9a3835218034cbae2d977f4e915f578918ca18a4))
* **agent-runtime:** let the Vultr VM backend accept oneshot tickets ([d251fe3](https://github.com/nolotus/bun-nolo/commit/d251fe3b71754b77446be7df6a8ba616750c0542))
* **agent-runtime:** report-only cloud slot reconciler ([225e37f](https://github.com/nolotus/bun-nolo/commit/225e37f0925891d39c9d7924a02bff180fd61b48))
* **agent-runtime:** RepoSource abstraction for github / builtin / bundle ([0623a13](https://github.com/nolotus/bun-nolo/commit/0623a13905b6f7f04654458b353ff07a192b4610))
* **agent-runtime:** Vultr instance execution backend (session class) ([56e857a](https://github.com/nolotus/bun-nolo/commit/56e857a1fcfb2ccf33e2b2286baa33513b950361))
* **agent-runtime:** wire explicit runtimeKey dispatch without silent fallback ([8f3356b](https://github.com/nolotus/bun-nolo/commit/8f3356b714407372d7e288fa9fc923479d14979b))
* **agent-runtime:** 产物存储与 run 收尾导出，修复真实 envelope 与截断误存 ([baeb104](https://github.com/nolotus/bun-nolo/commit/baeb1046c220b915c63c6e9435a273ab318649a0))
* **agent:** add AMR Link aggregator provider preset ([27d7295](https://github.com/nolotus/bun-nolo/commit/27d72957c619129184d9e46460a4961a4d71c14c))
* **agent:** add cwd to startAgentRun and prefer tool dispatch over shell ([300c143](https://github.com/nolotus/bun-nolo/commit/300c143316618603e4eae8bc3daee2778ec86f92))
* **agent:** add Mistral subscription provider preset ([2f5f7e6](https://github.com/nolotus/bun-nolo/commit/2f5f7e6a7ec178130cd084e015387d11b3ef48f0))
* **agent:** define scoped persistent auto-review workflow semantics ([a82a628](https://github.com/nolotus/bun-nolo/commit/a82a6284fd79c69e80841b5767ef2f1c0290e764))
* **agent:** describe the upstream native wire in the custom provider call plan ([81ca206](https://github.com/nolotus/bun-nolo/commit/81ca2065dc5995ce28fda1c4b1156bcaad09c92b))
* **agent:** enhance prompt guidance for low cognitive load and oversight ([56a11c6](https://github.com/nolotus/bun-nolo/commit/56a11c6f5ae750667fc33f485c561d7c5990eb15))
* **agent:** honor an explicit apiKeyHeader on the native wires ([b0fcae2](https://github.com/nolotus/bun-nolo/commit/b0fcae2a7098cd0318c7593744f1b8e24c4a8d19))
* **agent:** make anticipatory guidance an explicit principle ([58e97ec](https://github.com/nolotus/bun-nolo/commit/58e97ec761cdd5f962c2e963b8b14e7a5a5e486d))
* **agent:** merge startAgentRun cwd and dispatch guidance ([0014014](https://github.com/nolotus/bun-nolo/commit/0014014e69e6feed70e701d84e5b50a9e08d8c2d))
* **agent:** share the custom native wire executor and wire the desktop runtime ([5bc6491](https://github.com/nolotus/bun-nolo/commit/5bc649176c04d8ab0dc4ef8ef87cd07256175bac))
* **agent:** show absolute quota reset time on the agent page ([44117c8](https://github.com/nolotus/bun-nolo/commit/44117c8033402fe560b1e13d41adacbce01bac80))
* **agent:** show the upstream plan badge for Mistral subscription agents ([6ba4244](https://github.com/nolotus/bun-nolo/commit/6ba424450bd5e24277e657e7ba139f04f8f3e3b6))
* **agent:** speed-aware agent selection with observed Claude timing ([6aa18e6](https://github.com/nolotus/bun-nolo/commit/6aa18e695fa2503fab6169752fa064499d2411ca))
* **agent:** support Claude Haiku 5.5 and upgrade Claude Code version to 2.1.294 ([465fce9](https://github.com/nolotus/bun-nolo/commit/465fce98709992a2d74e2c190fed16800496955c))
* **agent:** support Devin and Cursor subscription quota probing ([61add26](https://github.com/nolotus/bun-nolo/commit/61add26fcecf7ebc49ef8645661c1b93e182560a))
* **agent:** 出站关联诊断（默认关闭，三条 seam 逐 attempt 配对） ([51c8c06](https://github.com/nolotus/bun-nolo/commit/51c8c06b219fc9b8f02719af108cd630e4f75e57))
* **agent:** 平台接入 Gemini 4 Argon 并下线 Gemini 3.1 Pro ([d784fcd](https://github.com/nolotus/bun-nolo/commit/d784fcd02375737aeaada0df68d49cd533558951))
* **agent:** 订阅通道 live 模型目录（devin-oauth）接入发现/CLI/创建表单 ([64e3c33](https://github.com/nolotus/bun-nolo/commit/64e3c33b44f68781a16d410f37977b3dcd915fbb))
* **ai:** add data-table capability pack and cli subtask fallback ([3088707](https://github.com/nolotus/bun-nolo/commit/3088707d46072be264ee5486dfff2956ac5d2724))
* **ai:** allow pure workspace-link node_modules in verified cleanup ([787edd1](https://github.com/nolotus/bun-nolo/commit/787edd10cd7a2f204f074d8372a4b4044aa4412a))
* **ai:** default to read, plan and delegate; allow same-credential fan-out ([04678bb](https://github.com/nolotus/bun-nolo/commit/04678bb3e688bcf1faa2fadd3a25b67d3792add8))
* **ai:** integrate listRuntimes tool and dynamic surface filtering ([8d78d6b](https://github.com/nolotus/bun-nolo/commit/8d78d6bb604f5e4a148c9e4f2fb6be2d841ac517))
* **ai:** let agents clean up verified-recoverable task leftovers directly ([0c86b3e](https://github.com/nolotus/bun-nolo/commit/0c86b3e24ab5a0b3e69bf2fdaa35bc38f378b99e))
* **ai:** make parallel dispatch the default at the system layer ([5259aa9](https://github.com/nolotus/bun-nolo/commit/5259aa922f56602dda694b249b891da436e440e7))
* **ai:** pick reviewers by model tier, not list position ([a4191bc](https://github.com/nolotus/bun-nolo/commit/a4191bcbe2e0cd683d69b0d606a9e398e1e5146e))
* **ai:** prefer short fast-tier sub-tasks in orchestration prompt ([48fdef5](https://github.com/nolotus/bun-nolo/commit/48fdef5d007b4609915697fdea324608e106f985))
* **ai:** split unconditionally and select agents by domain fit first ([c6cdc79](https://github.com/nolotus/bun-nolo/commit/c6cdc7958bc8447b43185f98c67426a1ffc7eece))
* **ai:** support self-delegation subagents with omitted agentKey ([e2f1d6e](https://github.com/nolotus/bun-nolo/commit/e2f1d6e5b4028fc496d6eedc31b7d36ed4f73b97))
* **app:** apply the handoff OG card content and copy ([1409a65](https://github.com/nolotus/bun-nolo/commit/1409a65b7942ace264dcbd2c0c1f55e0119e7fb0))
* **app:** bring downloads, login and signup onto the home design ([17c1421](https://github.com/nolotus/bun-nolo/commit/17c1421ebb80c2c1a46a1a81731f45d49aef5be3))
* **app:** bring pricing, about, contact and guide onto the home design ([5771702](https://github.com/nolotus/bun-nolo/commit/5771702a3f5838f8ef6939646d79832934aa5ef6))
* **app:** night mode for the guest home and public pages ([474b6af](https://github.com/nolotus/bun-nolo/commit/474b6af5d714d4f9f786a4c110853e2e35b5dd09))
* **app:** redesign the guest home around a team that hands off work ([3e73900](https://github.com/nolotus/bun-nolo/commit/3e73900b8f31bc8df733b4d1ced8fcdf6518cf26))
* **app:** remove about and contact pages ([9535f40](https://github.com/nolotus/bun-nolo/commit/9535f40e8fddc835674ee2a01a73471531ef0ef1))
* **chat:** converge agent-run i18n & presentation across Web, RN and TUI ([e6f5bc2](https://github.com/nolotus/bun-nolo/commit/e6f5bc294681cf476621566a6de4b4bae407db62))
* **chat:** polish agent tool call UI and i18n across Web, RN and TUI ([1cce90c](https://github.com/nolotus/bun-nolo/commit/1cce90c6552e2dbdd11867c1e25d6204bf823c33))
* **chat:** progressively reveal top scroll fade ([279c9b5](https://github.com/nolotus/bun-nolo/commit/279c9b520b4aab41a35ba2ea72ab8cf19bf1abe0))
* **chat:** show where tools actually ran on web and desktop ([8f421b2](https://github.com/nolotus/bun-nolo/commit/8f421b2fab106c963f953d8165921e1dd8f829d5))
* **chat:** transcribe 工具支持指定 STT 供应商并透传到单步执行 ([8bc52d5](https://github.com/nolotus/bun-nolo/commit/8bc52d5f2744b5ba50e8c4b9b766ec26c9c7430c))
* **chat:** web media job composer card, persistence, notes page, and W15 context ([010ac52](https://github.com/nolotus/bun-nolo/commit/010ac52122088fe5a5e40f60956ee9055585c338))
* **chat:** 对话内轻交互（show_interaction）：内容与选项同块展示 ([4381e27](https://github.com/nolotus/bun-nolo/commit/4381e27fd807086ea539b2eeb034ba4c81971ddf))
* **chat:** 对话页实时显示后台唤醒并自动重读消息 ([4ef885a](https://github.com/nolotus/bun-nolo/commit/4ef885a68f966d86d01aac2f1ea1ffe2220e0a83))
* **cli:** /switch 支持私有 agent 名称，切换在验证后原子完成 ([60d3f5d](https://github.com/nolotus/bun-nolo/commit/60d3f5de19b3e176da489257d12c8cd17d50d4c2))
* **cli:** add --machine-shell for machine-bound runs ([3b54b2c](https://github.com/nolotus/bun-nolo/commit/3b54b2c8b31a23a7e6b1d2ea34d6460a19d2a6c6))
* **cli:** add `nolo browser` with auto browser pick and paged read-page ([7ce1fae](https://github.com/nolotus/bun-nolo/commit/7ce1faeb27715dd7be671f7ee489de8bbf6d4b3d))
* **cli:** agent picker 热缓存秒开，刷新失败不再冲毁权威缓存 ([a351cb0](https://github.com/nolotus/bun-nolo/commit/a351cb061982c5f8535d42273d5054b45134ff01))
* **cli:** drive OpenCode Go's other three model wires from the local runtime ([dc0552e](https://github.com/nolotus/bun-nolo/commit/dc0552e4e20750419e61260b54385d5801d8518f))
* **cli:** localize non-TUI CLI output for zh/en ([53ffc1b](https://github.com/nolotus/bun-nolo/commit/53ffc1b73fe8227594041917c4fbcb0ac1cc3b0e))
* **cli:** merge --machine-shell for machine-bound runs ([c1cc123](https://github.com/nolotus/bun-nolo/commit/c1cc1231f4359112032cc43df9bb2d5c9943604e))
* **cli:** merge platform secrets store and Firefox 0.1.4 self-updates ([32ea05a](https://github.com/nolotus/bun-nolo/commit/32ea05ae3653de5a711809f03e4b5e1285dffebf))
* **cli:** open TUI transcript links with ctrl+click ([4bd61a3](https://github.com/nolotus/bun-nolo/commit/4bd61a39d8c4b64ef37864d32c25f4b01e5f5f02))
* **cli:** origin-local execution with owner proxy and shell session grant ([aed9937](https://github.com/nolotus/bun-nolo/commit/aed9937cfb284bb5aa736d4062be8317a92a524c))
* **cli:** platform secrets store, secrets-manager skill, Firefox 0.1.4 self-updates ([a5b7eeb](https://github.com/nolotus/bun-nolo/commit/a5b7eebd6c44ba8caa8e26ceb4d3e132953891ec))
* **cli:** report OSC 7501 program status from TUI and one-shot runs ([d07fe13](https://github.com/nolotus/bun-nolo/commit/d07fe135f11009861f3b9c901e5daeecb5ce4af2))
* **cli:** route Gemini-native custom providers over the Gemini wire ([0de2379](https://github.com/nolotus/bun-nolo/commit/0de237901b445edf4c9fe24480514f48442ae170))
* **cli:** speed context in local agent list ([a6b12c8](https://github.com/nolotus/bun-nolo/commit/a6b12c8b597db423fc2a6682717ff646d112f414))
* **cli:** stream OpenCode live events and observe tool execution ([fbdc706](https://github.com/nolotus/bun-nolo/commit/fbdc70669c53170a02c3f9858c09f965f751648e))
* **cli:** TUI 收到部署事件后响铃并在状态区提示 ([bc52f1c](https://github.com/nolotus/bun-nolo/commit/bc52f1cd8eebe71356e90505520c3d1bd4428f1a))
* **cli:** TUI 收藏失败可见化 + 部署生效 watcher ([11fea0d](https://github.com/nolotus/bun-nolo/commit/11fea0dd8d96e7ee8a70a1f2bb2475fd56e51c16))
* **cli:** TUI 收藏失败可见化 + 部署生效 watcher ([246bfba](https://github.com/nolotus/bun-nolo/commit/246bfba85f2558bfe7e096f17b3e9dcd9a870d4a))
* **cli:** turn-billing 审计补逐次调用缓存遥测与离线报告 ([fd4bffd](https://github.com/nolotus/bun-nolo/commit/fd4bffd01724e48cd235ec29bd0172aec9b220d3))
* **cli:** 子 run 结论落盘并在 status 里暴露 resultFile ([9438a5a](https://github.com/nolotus/bun-nolo/commit/9438a5a762f628d4c8223195ed2f208ca7bd72b2))
* **cli:** 本地化 agent run 提示并按 agent 去重 ([d52525f](https://github.com/nolotus/bun-nolo/commit/d52525f1b57e278cfaa6f3775dbda8cef6c7bee0))
* **cli:** 输入区底色真的铺上（默认 terminal 模式也生效） ([dc0b746](https://github.com/nolotus/bun-nolo/commit/dc0b74661b25439d5c87482559090fa4a6daee02)), closes [#181825](https://github.com/nolotus/bun-nolo/issues/181825)
* **cli:** 输入区铺一层 surface 底色 ([1ef00bc](https://github.com/nolotus/bun-nolo/commit/1ef00bc43fb97583d5a736c97b94ad2639c38cab))
* **cli:** 进程退出后在运行区短暂停留 ([fab7d31](https://github.com/nolotus/bun-nolo/commit/fab7d3176490e0fe5f5f755c6651004c1c093d13))
* **compaction:** keep evidence lines and record disproven hypotheses ([69eb0f7](https://github.com/nolotus/bun-nolo/commit/69eb0f759530fffd4880d86209b0f24bf2734445))
* **connector:** support targeted container scrolling and measurements ([1e1e216](https://github.com/nolotus/bun-nolo/commit/1e1e2161d709ab7c1d620506472c3afb697a7858))
* **desktop-chrome-connector:** 浏览器敏感操作不可变挑战与意图授权闭环 ([7ec2e36](https://github.com/nolotus/bun-nolo/commit/7ec2e3620d2965f9785b8560d99231d0e7d5a25f))
* **docker:** deliver a real repository (git bundle) instead of a snapshot ([9f44d12](https://github.com/nolotus/bun-nolo/commit/9f44d12c43e0986139ebaa712b1232d7c4ad1bf8))
* **docker:** deliver the workspace into the sbx sandbox so runs can edit code ([8c35e22](https://github.com/nolotus/bun-nolo/commit/8c35e229f27915482679fda6cee914623fd33519))
* **docker:** run file tools inside the docker sandbox ([c0d5287](https://github.com/nolotus/bun-nolo/commit/c0d5287f830930d9c3e97271a096ceba7ce4abbe))
* **email:** require one-time owner confirmation for external recipients ([8e35002](https://github.com/nolotus/bun-nolo/commit/8e35002828fd3924a21bec15b1e18ac6ef59b430))
* **execution:** local bwrap sandbox for execShell, GCP backend, acceptance harness ([9d80845](https://github.com/nolotus/bun-nolo/commit/9d80845627fac73dbc176ed2d108944db937c027))
* **execution:** provider-agnostic audit, routing and Instabox backend ([0b82fc0](https://github.com/nolotus/bun-nolo/commit/0b82fc0fdbcd237ef9a8e6a15e2a78fc9276d79d))
* **execution:** sandbox-default subagent dispatch with audited multi-backend execution ([957d7e5](https://github.com/nolotus/bun-nolo/commit/957d7e5e08f15440421f396a4ae156d0b7101732))
* **export:** 双语对照按句合并显示（导出与笔记页），带段数/字符/间隔上限 ([af38df8](https://github.com/nolotus/bun-nolo/commit/af38df8acc0af02974f58f2f140849e8b97601bb))
* **home:** pitch-ready landing with ad attribution and funnel tracking ([ad1e124](https://github.com/nolotus/bun-nolo/commit/ad1e12432d4bbee7c43a94b4ad0bd5c028d7c99a))
* **image:** 图片模型换代到 GPT Image 2.5 / Nano Banana 2.1，并按 token 精确记账 ([a1fb0a7](https://github.com/nolotus/bun-nolo/commit/a1fb0a7876aa8716d5d48febdb857107068ea9ff))
* **llm:** 上架 Claude Sonnet 5.5，旧代 Claude 退市并迁移存量 ([f48ed97](https://github.com/nolotus/bun-nolo/commit/f48ed971e0eb27bece4b79827d54f0f229ed429a))
* **media:** default to Deepgram nova-3, drop DeepInfra whisper, allow engine multi-select ([cfcb991](https://github.com/nolotus/bun-nolo/commit/cfcb9910e64e6180d0ff58a51c59564a0d2e516f))
* **media:** drive lecture upload pricing through chat instead of a form ([2832568](https://github.com/nolotus/bun-nolo/commit/28325683e838c36b1166f301f3c4289ad851f33f))
* **media:** honor explicit STT provider selection in runtime ([851f202](https://github.com/nolotus/bun-nolo/commit/851f20224d56edef76bd6e96c53c353a5133b988))
* **media:** register mediaJobTool and close UI interaction gaps ([8d081d7](https://github.com/nolotus/bun-nolo/commit/8d081d725caa181f2939b9af010d711f6d4129ff))
* **media:** support Scribe v2 and CF Whisper with model preferences ([f33d580](https://github.com/nolotus/bun-nolo/commit/f33d58036a5b7d5283e0778a634954e9f676875a))
* **media:** 分阶段通知契约、start 绑定对话与通知幂等存储 ([b926e0f](https://github.com/nolotus/bun-nolo/commit/b926e0f1fb1f40560d8ec5fa2cbb51b0b22e6dd5))
* **media:** 单步媒体卡与「以后 ≤N 不用问」免问按钮 ([1631942](https://github.com/nolotus/bun-nolo/commit/1631942b109e6213a45a53ca007632bf4abd9995))
* **media:** 完成卡改为选格式下载，默认 DOCX ([50ed5d5](https://github.com/nolotus/bun-nolo/commit/50ed5d53b80e3382d39207860aab8b9e1a286875))
* **media:** 新增 4 个原子媒体工具，退役三档 mediaJobTool ([ef71864](https://github.com/nolotus/bun-nolo/commit/ef71864794413fe3e445a601e24ab349cc5a74e8))
* **media:** 翻译改为 agent 能力，译文由 agent 写回任务 ([940bb1d](https://github.com/nolotus/bun-nolo/commit/940bb1d1770729543a9d5f1c269ac1357bdf1ee2))
* **media:** 转写后翻译确认绑定执行代次与只读就绪检查 ([4507715](https://github.com/nolotus/bun-nolo/commit/4507715869366b9f4b31ab40893309c87a2ced30))
* **media:** 转写阶段接入 STT 兜底链，按 Modal T4 成本计费 ([01d165f](https://github.com/nolotus/bun-nolo/commit/01d165f9e0eda8cfb38b89865bf50787c43026d1))
* **media:** 阶段委派（agent-first）pipeline 语义 + 委派模块 + 接线（缺省仍 provider） ([5b3d5d1](https://github.com/nolotus/bun-nolo/commit/5b3d5d1765892cc796eeca0deb3b84817c853578))
* **models:** 价格页下线旧代模型并上架 Claude Haiku 5.5 ([7401270](https://github.com/nolotus/bun-nolo/commit/7401270de7196d2243c8e1152d408dac27b5e30c))
* **oauth:** add workbuddy provider integration and runtime transport ([c6fd17a](https://github.com/nolotus/bun-nolo/commit/c6fd17a45d49f20fa858362e7121480195887ca6))
* **pricing:** agent 卡片与详情页显示缓存价格 ([3798bca](https://github.com/nolotus/bun-nolo/commit/3798bca714795785c35cc445b741f8b5934d3a68))
* **pricing:** 模型价格表改综合排序，并重构为三层结构 ([c9f414e](https://github.com/nolotus/bun-nolo/commit/c9f414ed8ee16eba4893153bb3e90e7f2e9ad81a))
* **prompt:** enforce mandatory concurrency in system instructions without user query ([ce68652](https://github.com/nolotus/bun-nolo/commit/ce68652f960fdcac68c9a0d3de53bdbe14d21e16))
* **providers:** add LithosAI as a metered provider preset ([0c78177](https://github.com/nolotus/bun-nolo/commit/0c78177ae19b05b326fb7d11d831d301976cc11a))
* **remote-task:** 远程任务可见性契约与端到端控制面打通 ([c07bf87](https://github.com/nolotus/bun-nolo/commit/c07bf87d15bb9cf3017d2965404e049dd62249c7))
* **render:** iframe artifact data channel, event whitelist, and lecture overview ([8d52279](https://github.com/nolotus/bun-nolo/commit/8d52279fa1d4718eb8bd5ebac7139ab53086813e))
* **render:** wire structured preview targets, secure html artifact hosting and workbench split ([9d9b817](https://github.com/nolotus/bun-nolo/commit/9d9b817e4ca4d65e3c87feb1ee77902d50331fb8))
* **rn:** show where tools actually ran ([4e8bf32](https://github.com/nolotus/bun-nolo/commit/4e8bf32ba73f98a61781da70ec48149728328baf))
* **routing:** route the default deepseek-flash agent to LithosAI during official peak ([df7fe1a](https://github.com/nolotus/bun-nolo/commit/df7fe1a0acf813ad02c6b03b7f65c644e13869d3))
* **runtime:** add docker cloud sandbox execution backend ([4f0fbad](https://github.com/nolotus/bun-nolo/commit/4f0fbad3f7f22a31f8719351437df1940bb55861))
* **runtime:** add docker runtime readiness probe with closed gate ([20d500c](https://github.com/nolotus/bun-nolo/commit/20d500caaa0b54438dd9c0b4cedadc822c38680e))
* **runtime:** add standalone ExecutionLease authority validation ([#112](https://github.com/nolotus/bun-nolo/issues/112)) ([09bed0f](https://github.com/nolotus/bun-nolo/commit/09bed0fcb8c66731bd5fb4a6b44e1c22d699f566))
* **runtime:** experimental fail-closed Bubblewrap ExecutionBackend (not wired) ([55f4fa0](https://github.com/nolotus/bun-nolo/commit/55f4fa02613697f61850f9627b1d5c9ccf15f6cc))
* **runtime:** explicit machine placement decisions without changing dispatch ([#123](https://github.com/nolotus/bun-nolo/issues/123)) ([5d04c49](https://github.com/nolotus/bun-nolo/commit/5d04c491b9751cdc63561c6992683799a80e518a))
* **runtime:** integrate docker unified quota admission and entry script ([b3cfb36](https://github.com/nolotus/bun-nolo/commit/b3cfb36ab171a862e34efc5265fed2a872e8fa9e))
* **runtime:** land ExecutionBackend protocol on alpha ([#110](https://github.com/nolotus/bun-nolo/issues/110)) ([a63f3b7](https://github.com/nolotus/bun-nolo/commit/a63f3b72c26fb71ae3e469d2a0d7760072b44ed3))
* **runtime:** land RunGrant shared protocol on alpha ([#107](https://github.com/nolotus/bun-nolo/issues/107)) ([7bf0723](https://github.com/nolotus/bun-nolo/commit/7bf072374d6720bca6516b03f65172ea6d8a905e))
* **runtime:** let subagents run docker workloads with bound-owner admission ([6c71277](https://github.com/nolotus/bun-nolo/commit/6c7127768b0a406bdbeac5a7efc7f51772319e78))
* **runtime:** non-invasive cross-surface shell execution observation ([#120](https://github.com/nolotus/bun-nolo/issues/120)) ([38d9aad](https://github.com/nolotus/bun-nolo/commit/38d9aad006d3e1c59d3d422ce223e05d1d1aeeec))
* **runtime:** non-invasive shell request shape observation ([#121](https://github.com/nolotus/bun-nolo/issues/121)) ([cebfe6a](https://github.com/nolotus/bun-nolo/commit/cebfe6a62938bbaffdbfdc4ba153c75ecf4685b6))
* **runtime:** separate RunGrant read/write authority ([#109](https://github.com/nolotus/bun-nolo/issues/109)) ([11b2d82](https://github.com/nolotus/bun-nolo/commit/11b2d8213b8fcad2262ff3ac9b6d8bcdfb973b6b))
* **runtime:** support per-dialog runtime target selection across machines ([d473bd5](https://github.com/nolotus/bun-nolo/commit/d473bd58cb6d4faa628a37a7cf00b969cdcef075))
* **server:** durable media job pipeline with quote, idempotent ledger, and resume ([95796ac](https://github.com/nolotus/bun-nolo/commit/95796ac4aee58de6f1c2d093debf58e57ef763e9))
* **server:** route platform Claude/GPT through Cloudflare ([7a89e38](https://github.com/nolotus/bun-nolo/commit/7a89e38b97f9b2f10471dddb63be72fe1b295301))
* **server:** stream anthropic thinking deltas as reasoning_content frames ([ce90613](https://github.com/nolotus/bun-nolo/commit/ce906134ced20a801552a6642d6a4e43cf7b74d2))
* **server:** verify origin machineId against caller connector registry ([a4f3334](https://github.com/nolotus/bun-nolo/commit/a4f333426c92cea45d03a829b4bf4dc3b56235aa))
* **server:** wire cloudflare containers quota and widget with auth guard ([61f956b](https://github.com/nolotus/bun-nolo/commit/61f956b2d8c5075ed3688eb90037070775398dd4))
* **server:** 服务端 mediaJobTool 执行器与真实报价卡直连路径 ([0d63b1f](https://github.com/nolotus/bun-nolo/commit/0d63b1fdd7884ac403b45d4f9baeda22bd918920))
* **server:** 机器工具路由加权限门，写授权默认拒绝 ([a8cd9c6](https://github.com/nolotus/bun-nolo/commit/a8cd9c61b5dde7177d727e7e6f8e119a96c8f8da))
* **settings:** 媒体自动执行额度设置页与专属写入端点 ([4d20554](https://github.com/nolotus/bun-nolo/commit/4d20554d267c9a6ea6cc2e822cd5800c6f671058))
* **skills:** formalize three-layer preview specification and alignment ([2f6e895](https://github.com/nolotus/bun-nolo/commit/2f6e895c2c73a31d2d470ae06b37dd3e0fc0ddb2))
* **space:** 侧栏行内改置顶、「加入对话」移入更多菜单 ([165dab6](https://github.com/nolotus/bun-nolo/commit/165dab6a427b050a16bfe6dae4604cbf05d3085d))
* **space:** 空间同名文件保留历史版本并封堵文件读写安全缺口 ([cb80648](https://github.com/nolotus/bun-nolo/commit/cb80648f747f0a83ec788e60e93343c8143f8f8f))
* **table:** 多选自定义筛选、看板自定义分组与顶栏安全改名 ([3976d91](https://github.com/nolotus/bun-nolo/commit/3976d911a16192fbd976e48c838b924bba83cc93)), closes [#154](https://github.com/nolotus/bun-nolo/issues/154)
* **theme:** unify default app appearance with nature landing palette ([b64be57](https://github.com/nolotus/bun-nolo/commit/b64be57cc1c772820db50aa7912a3dcacc450f07))
* **tools:** add execution semantics contract ([aa3691d](https://github.com/nolotus/bun-nolo/commit/aa3691d840bc91b113ff18310f62dc09c3d4d993))
* **transcribe:** resolve Douyin links over plain HTTP without desktop browser ([9aec593](https://github.com/nolotus/bun-nolo/commit/9aec593bbcc10a6cd779a1e8ab3a1a7ede6495c9))
* **tui:** add cached self-review prompt for /learn ([da255d5](https://github.com/nolotus/bun-nolo/commit/da255d5c78705f769e760e74e449787f6ebc71ea))
* **tui:** add Jev-backed historical learn ([b2bdfb6](https://github.com/nolotus/bun-nolo/commit/b2bdfb62e1966fd29815c9d7e5e983d6dde87bcf))
* **tui:** audio/video drag-and-drop transcription with trim and denoise ([f4a498d](https://github.com/nolotus/bun-nolo/commit/f4a498d6f4c60e737c87063365f12e2b11bbbacb))
* **tui:** merge /learn + Evolution Deep Review followup into alpha ([d6c1b2c](https://github.com/nolotus/bun-nolo/commit/d6c1b2c9348d2f8ed508534d1545a1fe3f491093))
* **tui:** render PNG attachments inline via the kitty graphics protocol ([ab5f912](https://github.com/nolotus/bun-nolo/commit/ab5f912d7e1f2cc30cf8a422476ef86a13d79fff))
* **tui:** wire /learn into current dialog ([558a43d](https://github.com/nolotus/bun-nolo/commit/558a43d3352b759dcdd068a4cae393e16362bcc6))
* **web:** unify guest login/signup with the home landing look ([fa7e36b](https://github.com/nolotus/bun-nolo/commit/fa7e36b72cc9d4ec3cc799f24e50e798e3f79b09))

### Bug Fixes

* **agent-inbox:** 解码 quoted-printable 正文并按 HTML 渲染 ([bbcecc2](https://github.com/nolotus/bun-nolo/commit/bbcecc2e31d218666cdc93c634c4112906f47110))
* **agent-runtime:** keep capability-pack write tools out of read-only runs ([56787f1](https://github.com/nolotus/bun-nolo/commit/56787f187673693efcc0e9f6b12a0e4fe2ac933c))
* **agent-runtime:** keep reasoningEffort=max end to end ([8813115](https://github.com/nolotus/bun-nolo/commit/8813115952c52e9428789943a92298cbe73ee0bb))
* **agent-runtime:** merge tool history pairing repair into alpha ([7789f4f](https://github.com/nolotus/bun-nolo/commit/7789f4f8b7253827c258017423ba17fe6efaea30))
* **agent-runtime:** pair replayed tool results within contiguous turns ([1934ab3](https://github.com/nolotus/bun-nolo/commit/1934ab3d806fcf8af55056f5d42f2babd5e05775))
* **agent-runtime:** read GCP Cloud Run job output from Cloud Logging ([5dba399](https://github.com/nolotus/bun-nolo/commit/5dba39968b5b3daba56b6a1afbf82e37a79d46ab))
* **agent-runtime:** replay a reasoning placeholder for opencode-go deepseek ([b5d2c11](https://github.com/nolotus/bun-nolo/commit/b5d2c11f53a02af9c80868f94bfd972e93dbc258))
* **agent-runtime:** runtime 侧平台 chat body 也收敛 luna 的 tools+reasoning_effort ([6481c2a](https://github.com/nolotus/bun-nolo/commit/6481c2a482e2a0b87f56a6a517618c248f30e462))
* **agent-runtime:** tolerate sbx warning lines before the cloud sandbox listing ([db706ad](https://github.com/nolotus/bun-nolo/commit/db706ad9b5d83b5e3b0735040595cbd4adc5f9ac))
* **agent-runtime:** writeTranslations 登记进只读阻断名单 ([8541586](https://github.com/nolotus/bun-nolo/commit/85415864544ff6bedd0ffae510eb63803aba19e7))
* **agent-runtime:** 统一平台 Agent 代码目录权威覆盖根治历史旧模型残留 ([c430005](https://github.com/nolotus/bun-nolo/commit/c430005c4adf2127a8c840203a3b31aa96edc379))
* **agent-run:** 宿主派发补传 --allow-host-writes，避免子 run 秒级 orphaned ([ac4f629](https://github.com/nolotus/bun-nolo/commit/ac4f6291e4a95d0b998c3e3954e2e1d543b5e6b8))
* **agent-run:** 收口五处「按 key/指针读取后不校验记录身份」 ([03b3788](https://github.com/nolotus/bun-nolo/commit/03b37884a0ae8ea9ddb85e264ccf2ca902e01270))
* **agent:** align cancel and session semantics across the custom native wire channels ([04654c6](https://github.com/nolotus/bun-nolo/commit/04654c67e412196bbe6682d68edf884bf887c00c))
* **agent:** bound compaction retry and fall back to the platform summary ([8545949](https://github.com/nolotus/bun-nolo/commit/85459490bae452dd748873ce2216068b94618c26))
* **agent:** bound control list output and preserve pagination identities ([def1309](https://github.com/nolotus/bun-nolo/commit/def13090be09d3217c475a346f966e72603a0e24))
* **agent:** classify subscription endpoints as user_subscription ([590d4c4](https://github.com/nolotus/bun-nolo/commit/590d4c416653a804f34d9561c7ed4c67dc4a66a2))
* **agent:** keep independent delegated tasks parallel ([d32bafc](https://github.com/nolotus/bun-nolo/commit/d32bafc4a50b5204ad7a0239f305b86272e1f086))
* **agent:** keep OAuth provider refs when credential sync is on ([c9b3be1](https://github.com/nolotus/bun-nolo/commit/c9b3be1d6e22521fd4f9fc3f7377c567a4bb8a77))
* **agent:** let a record's own custom provider key outrank a stale apiKeyRef ([1a9a8a3](https://github.com/nolotus/bun-nolo/commit/1a9a8a3313b6795d7a6826788232975ac68a780a))
* **agent:** make the custom native wire endpoint resolution idempotent ([6b8359e](https://github.com/nolotus/bun-nolo/commit/6b8359e8d0f631ef1c06dedbd3bf007f3b87b537))
* **agent:** pairing 整体剥离的降级工具轮补来源标记 ([df7c5b7](https://github.com/nolotus/bun-nolo/commit/df7c5b71053cd0714e60bd257a4fa553ab0cc059))
* **agent:** preserve incremental handoff and authorized task continuity ([5526fa6](https://github.com/nolotus/bun-nolo/commit/5526fa67f9600355fc4734d54454e9b419b98bdc))
* **agent:** require task titles across delegated run surfaces ([6637247](https://github.com/nolotus/bun-nolo/commit/66372478741f19ed33ec9904a97c5feed52e5d58))
* **agent:** route the gemini native wire to the inference base on opencode.ai ([8767f31](https://github.com/nolotus/bun-nolo/commit/8767f31b288337d57c74dd03001767d885dab54b))
* **agent:** validate the antigravity Cloud Code host by parsing, not substring matching ([caeaecc](https://github.com/nolotus/bun-nolo/commit/caeaecc51121d787ccc86f3d3ade0753ad8b7dcb))
* **agent:** 专属线真增量流式翻译 + reasoning 保真（修「模型返回了空响应」） ([03afe05](https://github.com/nolotus/bun-nolo/commit/03afe053342085d3f451b1dfa424be10f39f8502))
* **agent:** 公开 agent 缺 DB 记录时可解析（收藏/TUI 可见） ([cf3fe4e](https://github.com/nolotus/bun-nolo/commit/cf3fe4e8281b3b58bb53a8baceda9d38e4d849f2))
* **agent:** 内置 agent 身份按 catalog id 认定，覆盖 owned key 形态 ([24acd96](https://github.com/nolotus/bun-nolo/commit/24acd967187d3cce71940a789afd68d40f79b1c2))
* **agent:** 压缩超时的取消接线与失败分段埋点 ([fd67c62](https://github.com/nolotus/bun-nolo/commit/fd67c622215fe4cd8e93b1f30ff2e28449879ed9))
* **agent:** 将 show_interaction 登记进 Web 服务端托管审计基线 ([c052e09](https://github.com/nolotus/bun-nolo/commit/c052e09268506c249fca0742d5d5d527752f3806))
* **agent:** 工具参数分类文案改为形状描述，去掉因果断言 ([150616d](https://github.com/nolotus/bun-nolo/commit/150616d6c54b0139655335e19eb5e76f936bd364))
* **agent:** 工具参数错误按类别区分文案（截断 vs 语法非法） ([25df747](https://github.com/nolotus/bun-nolo/commit/25df747c2cac735ef8a3c3d4519a7b9bcc3461f9))
* **agent:** 显式化 transport 判定的 host 分歧，并修正 IPv6 loopback 误判 ([b53b401](https://github.com/nolotus/bun-nolo/commit/b53b4012cf2c198da609941428a70919bfb73c95))
* **agent:** 服务端 agent run 发往任何 provider 的平台文件图片统一内联 ([9a861c1](https://github.com/nolotus/bun-nolo/commit/9a861c15f0e2f59d3867b296c773fd6a46e7aed4))
* **agent:** 统一 DeepSeek thinking 回放占位到活跃出站 seam ([841477e](https://github.com/nolotus/bun-nolo/commit/841477e1ba10d3ae76e1758f7ff4099995ed76e0))
* **agent:** 补 reasoning 回放盲区（降级来源跨 sanitize 保留）+ 事故记录重构 ([d8b1939](https://github.com/nolotus/bun-nolo/commit/d8b1939ceb2c762ad3146148c614f3511f3f39ee))
* **ai:** ask_user 入参语义校验，两个入口都拒绝非法题面 ([3bc0cda](https://github.com/nolotus/bun-nolo/commit/3bc0cda121533fb18c7218bcd7b1b6963bae9a77))
* **ai:** ask_user 描述补上「界面自带其他输入行」的约束 ([86514f7](https://github.com/nolotus/bun-nolo/commit/86514f7e73cebfc2d0cffacc93cca891233eaaf9))
* **ai:** gate review family preference and domain evidence order ([5d715d5](https://github.com/nolotus/bun-nolo/commit/5d715d53affc8454ca4a711b7a7f120991974cbb))
* **ai:** gemini-4-argon 改按官方促销价计价 ([a096995](https://github.com/nolotus/bun-nolo/commit/a0969950abc7baa88e84fa3be3ca3755345e6456))
* **ai:** recognize GPT-6.1 Sol 500k context window ([c452bf2](https://github.com/nolotus/bun-nolo/commit/c452bf22af14946f4811358b2f70f0ab9383e859))
* **ai:** require an unfiltered agent sweep before declaring a channel exhausted ([dd2b3d4](https://github.com/nolotus/bun-nolo/commit/dd2b3d4fd89b48e9f819df4ff2373a7e22540446))
* **ai:** 不再向模型声明 ask_user 的 recommended ([a34b96d](https://github.com/nolotus/bun-nolo/commit/a34b96d75fdb633de5e3bcb58f1849698699eee4))
* **ai:** 严格禁止在有可用候选时派自身review并删除矛盾旧豁免 ([f84a8ef](https://github.com/nolotus/bun-nolo/commit/f84a8efe84a2f1e1baf5dfb779ee11534550a773))
* **alpha:** 修掉合并后在 alpha 上新增的 5 个门禁失败 ([99dfbab](https://github.com/nolotus/bun-nolo/commit/99dfbab4f9c63d5079d168b4810a1c7a133336aa))
* **app:** complete home landing locales and keep quiet footer on the UI scale ([fe7a764](https://github.com/nolotus/bun-nolo/commit/fe7a7640183cce12ec1773f6df74362020823d32))
* **app:** graceful empty favorites fallback and suppress DrawerLayout deprecation in dev ([b406c6b](https://github.com/nolotus/bun-nolo/commit/b406c6bf66f33532c812feb07cb918ced379026a))
* **app:** snap downloads page css back to the ui scale ([e8acedd](https://github.com/nolotus/bun-nolo/commit/e8aceddbd93e8d380ba53c38e54c236544816864))
* **app:** 放行 foreground-turn 系列的 Redux 读端并收紧 3 个过期白名单条目 ([67a691a](https://github.com/nolotus/bun-nolo/commit/67a691aa9ad5a717f3969c489307f3502a7bfba8)), closes [#80](https://github.com/nolotus/bun-nolo/issues/80)
* **app:** 课程笔记页样式接入与渲染修复（空大纲崩溃/音频 404/错误文案） ([216476b](https://github.com/nolotus/bun-nolo/commit/216476bbdd0e481e21e6e4aa41bdbb3f251985fc))
* **auth:** align login and register targets with runtime origin and prevent redirect loops ([e7c6b11](https://github.com/nolotus/bun-nolo/commit/e7c6b112cd65ff511a57c37d735710855e026f88))
* **auth:** guard auth submit buttons until hydration to prevent premature native submission ([7061199](https://github.com/nolotus/bun-nolo/commit/7061199c0251e1fb359110b51018740672c0fbdf))
* **auth:** satisfy personalization onboarding source contract in useRegister ([e99f0ba](https://github.com/nolotus/bun-nolo/commit/e99f0ba547c481eda771de2915457f6b6169c7a4))
* **auth:** update Codex OAuth client version to 0.162.1 ([3ece27d](https://github.com/nolotus/bun-nolo/commit/3ece27d32b1592b5c42073b6dbd55cd622f083c2))
* **auth:** 统一高阶模型199充值门槛判定并补齐服务端调用计划拦截 ([0caa561](https://github.com/nolotus/bun-nolo/commit/0caa56133a8b662118fecda528956f81920655d1))
* **billing:** give the charge ledger a contract-compliant store ([f1825bf](https://github.com/nolotus/bun-nolo/commit/f1825bf43c41e4f01719175d8fc17ad82572edc2))
* **billing:** 计费记录/统计幂等收口，并修删号跨用户连坐 ([4d16edf](https://github.com/nolotus/bun-nolo/commit/4d16edf88636a0f6c4d6774512a3169ad6adaf0c))
* **build:** stop the web bundle from pulling server-only docker modules ([67019fb](https://github.com/nolotus/bun-nolo/commit/67019fbe792bf67d77752c4ecddf8372d02331d8))
* **chat:** allow audio and video in the course file picker ([72981af](https://github.com/nolotus/bun-nolo/commit/72981afaa8cb3e5658385a21a7b4caca5efcb7b3))
* **chat:** bind runtime target badge name to its machine identity ([f092587](https://github.com/nolotus/bun-nolo/commit/f092587ee9348a8d8a5d566f51aed53cca0c4019))
* **chat:** bound the history read by progress, not a fixed deadline ([9b85450](https://github.com/nolotus/bun-nolo/commit/9b85450e1f96b4849eca6328117fe44196af7e12))
* **chat:** check auth before reading agent config in server-owned gate ([14ee38c](https://github.com/nolotus/bun-nolo/commit/14ee38ca7d619f075b7c52ed3cd78a09ea6f4588))
* **chat:** degrade malformed execution location input to unknown ([3fd1e7a](https://github.com/nolotus/bun-nolo/commit/3fd1e7af747fa6ad990020d7d72e88c1ecef53b7))
* **chat:** honour explicit machine targets on desktop turns ([8c779ed](https://github.com/nolotus/bun-nolo/commit/8c779ed141172380e91e2c31e4569079ce62e2e6))
* **chat:** keep recovering a reentry turn instead of going silent ([e6d7dab](https://github.com/nolotus/bun-nolo/commit/e6d7dab47eda6dd713a4e83a5489c6f23d466903))
* **chat:** keep tool confirm cards alive across reloads and stop re-execution ([3e433c4](https://github.com/nolotus/bun-nolo/commit/3e433c43e10ec2d129f6aa4c9ab95328bbd6dae9))
* **chat:** mount the tool confirm bar on tool-loop narration rows ([6b3eaaa](https://github.com/nolotus/bun-nolo/commit/6b3eaaa26e4dba423426907e71c94a0d06e3e061))
* **chat:** move runtime target badge styles into a compiled styles module ([ab9fa25](https://github.com/nolotus/bun-nolo/commit/ab9fa25104312e33ea698dc2dd384820250a2b37))
* **chat:** preserve media quote tiers and reveal pending course choices ([7c932ae](https://github.com/nolotus/bun-nolo/commit/7c932aee2261bf61c499b50a9b4a8e5bb4fb3689))
* **chat:** preserve safe routing diagnostics in copied dialog reports ([030d97d](https://github.com/nolotus/bun-nolo/commit/030d97d89a6d42cff4e3e458e7f85d55e67c99ec))
* **chat:** show chat history without waiting on stale sources ([6bb0a8a](https://github.com/nolotus/bun-nolo/commit/6bb0a8acd210587bb2ade9c4a2ccb50add7f0514))
* **chat:** show media upload card instantly with progress on drop ([f6d443e](https://github.com/nolotus/bun-nolo/commit/f6d443e1fde129cc543a03fe965f93699464db4d))
* **chat:** unify attachment readers and preserve media context across turns ([c050a68](https://github.com/nolotus/bun-nolo/commit/c050a687b012a160cfb48393b7ca2a6e3a939863))
* **chat:** 上游 401/403 使用独立文案，并修正 glm-5.3-flash 上游模型 id ([d752334](https://github.com/nolotus/bun-nolo/commit/d7523347999c5de2c55b863fdd6a1b61bbed68b1))
* **chat:** 上游 401/403 使用独立文案，并修正 glm-5.3-flash 上游模型 id ([be63bca](https://github.com/nolotus/bun-nolo/commit/be63bcac5f01d3ee617e4e8b2368ca52be683b9b))
* **chat:** 写入未落库时不再发起 keyless 读取，并补齐已知 dialogKey ([8ff17ec](https://github.com/nolotus/bun-nolo/commit/8ff17ec011060b13e7416f18757ee8c7002b2ed6))
* **chat:** 前台轮 done 即收工、canonical 补读带完整 key、阶段埋点 ([6fbe39a](https://github.com/nolotus/bun-nolo/commit/6fbe39aa934249b14a6905a689568f16622ac2c0))
* **chat:** 合并写入未落库时不发 keyless 读取（fix/dialog-write-before-read） ([c31bb45](https://github.com/nolotus/bun-nolo/commit/c31bb4581a2e315f92f8cf4f927bfe40fa46f9ad))
* **chat:** 媒体卡「打开笔记」可点击，档位卡补译文语言选择并修正高亮 ([e32b963](https://github.com/nolotus/bun-nolo/commit/e32b9636e485bfa5b8c6b938e3a956655280afd1))
* **chat:** 媒体卡挂载对账服务端真值，确认后冻结并补全进度信息 ([0b01bd8](https://github.com/nolotus/bun-nolo/commit/0b01bd8345366870cfb70d4a1eaee4dda4be6080))
* **chat:** 媒体步骤卡 quoted 状态可开始转写，完成卡可直接下载 TXT ([62c6ad3](https://github.com/nolotus/bun-nolo/commit/62c6ad3705191980cbd8b12f7f9f9c77c2028359))
* **chat:** 客户端出站 seam 补齐 reasoning strip 通道，三 seam 判据对齐 ([ba3ffd1](https://github.com/nolotus/bun-nolo/commit/ba3ffd1ea73457aab978265df00974bff7944e0a))
* **chat:** 带下载入口的媒体产出卡默认展开，不再被折叠吞掉 ([612df63](https://github.com/nolotus/bun-nolo/commit/612df63fef0830764afa85dd5b325a6c8534571e))
* **chat:** 平台凭据缺失时引导登录而非显示原始 401 ([8af73bd](https://github.com/nolotus/bun-nolo/commit/8af73bd1b3ed8dd1f8766027d7d743358c7e1778))
* **chat:** 并入 C 修正提交（移除读闸门，保留 dialogKey 透传） ([e6ab920](https://github.com/nolotus/bun-nolo/commit/e6ab92078dea3307fb1aaa6bf89b2d21b59fc093))
* **chat:** 恢复 compact 工具组的层级缩进 ([056421f](https://github.com/nolotus/bun-nolo/commit/056421f841dfac5e5ad2d8d05b2d5628ba86f3f2))
* **chat:** 生图失败错误分类与 Gemini 工具签名回放 ([ae1aa10](https://github.com/nolotus/bun-nolo/commit/ae1aa10e98df640f9c2a66add54427e2e9e53475))
* **chat:** 移除与 initMsgs 契约冲突的读闸门，保留 dialogKey 透传 ([6015bc6](https://github.com/nolotus/bun-nolo/commit/6015bc6c58874c333f28beffbce3d9914714b3a5))
* **chat:** 非流式回包按实际发出 wire 解析，服务端补 Responses→chat 保险 ([38ce760](https://github.com/nolotus/bun-nolo/commit/38ce760a38752bd0191c7063ad97067af892d867))
* **chat:** 首页占位输入框上传按钮一次点击即打开文件选择器 ([bd88650](https://github.com/nolotus/bun-nolo/commit/bd88650122b58428b26781bd81ba3450d44371c1))
* **chrome:** default the connector upload root to ~/.nolo/uploads ([016b7c6](https://github.com/nolotus/bun-nolo/commit/016b7c63013289149d604bf34b355ad4000012b9))
* **cli:** 402 余额不足识别与紧凑显示，并清理 statusInferred 死字段 ([798cdee](https://github.com/nolotus/bun-nolo/commit/798cdee07766eea1efb968042dd4fabeed6a2096))
* **cli:** 429 失败提示压缩为跟随 locale 的 3 行并去重噪音 ([6126190](https://github.com/nolotus/bun-nolo/commit/6126190357e30a39b685feed84f1c7a26aa78b83))
* **cli:** align tui orchestration tools and localize labels ([6e4f566](https://github.com/nolotus/bun-nolo/commit/6e4f566139e5cec909a2fcf3560312eb01a83420))
* **cli:** ask_user 文本上屏前统一清洗（转义/控制字符/凭据） ([2793777](https://github.com/nolotus/bun-nolo/commit/2793777813f9746c65b18405b3a66f2b6ffffc26))
* **cli:** attribute the connector precheck to the connector hint ([4f1bcde](https://github.com/nolotus/bun-nolo/commit/4f1bcdedc416f26761902a8f3482be5de26a44ff))
* **cli:** avoid ephemeral port collisions for the local authority broker ([34d5051](https://github.com/nolotus/bun-nolo/commit/34d50517855e31b18384334780e1a5b5c63d1c32))
* **cli:** clarify shared subscription notice ([afe1e7b](https://github.com/nolotus/bun-nolo/commit/afe1e7bb318f53076a368c17b65bf8e0d3fca33d))
* **cli:** discover standard OpenCode user installation ([c3a90ae](https://github.com/nolotus/bun-nolo/commit/c3a90ae4bb7b2cb40139a41a9f688f6d9681d858))
* **cli:** distinguish agent creation from provider verification ([96bb953](https://github.com/nolotus/bun-nolo/commit/96bb9531b19352a97a1b2f97c62bd6914755b6bc))
* **cli:** explain 429 cooldown recovery and auto-clear on quota reset ([37d63f2](https://github.com/nolotus/bun-nolo/commit/37d63f2106c41f9a147364c639d781b3f4934beb))
* **cli:** gate the platform gemini sentinel by the model that actually reaches upstream ([b2423ec](https://github.com/nolotus/bun-nolo/commit/b2423ec4961a22291df7691c7d14b4205b328d5a))
* **cli:** implement per-call shell approval bridge for shared agents ([fa9e8f4](https://github.com/nolotus/bun-nolo/commit/fa9e8f43998b6fea0b38c8cd7ca01e541f423977))
* **cli:** integrate Codex cancellation and phase diagnostics ([ae5a6ab](https://github.com/nolotus/bun-nolo/commit/ae5a6ab626448d2f669831f36ec776a3656a0f63))
* **cli:** keep the TUI run panel scoped to the current dialog ([b3b4bfb](https://github.com/nolotus/bun-nolo/commit/b3b4bfbf29ef74b1ea00e82bfd0284d85e2aa566))
* **cli:** keep Web/UI dependencies out of the CLI bundle graph ([c9e2cbf](https://github.com/nolotus/bun-nolo/commit/c9e2cbf7d517ed6add4621f804feda7c773409d3))
* **cli:** let the local run branch accept runtimeKey=local ([0cc50ce](https://github.com/nolotus/bun-nolo/commit/0cc50cecb7901ac54b3a5e99acc0aa61e4a6cfd9))
* **cli:** merge remote dialog history restore ([e48a05c](https://github.com/nolotus/bun-nolo/commit/e48a05ca2cbbd418bc9499230abe35039718bfac))
* **cli:** narrow string type in shell command preview ([a49f57e](https://github.com/nolotus/bun-nolo/commit/a49f57e84c0973779218505aca5bf5c29a08fd2d))
* **cli:** pin ps locale when reading process start time ([55984cd](https://github.com/nolotus/bun-nolo/commit/55984cd0894e02d859c9367ac0ffaed524048263))
* **cli:** point owner_origin_mismatch 403 at the missing connector, not credentials ([4b38641](https://github.com/nolotus/bun-nolo/commit/4b386417233a642f8ee71f86f5957764ae2817b4))
* **cli:** preserve local authority database ownership ([7bfd253](https://github.com/nolotus/bun-nolo/commit/7bfd2532535a7cd40983d8da0db55bebf8665c56))
* **cli:** propagate Codex cancellation and trace request phases ([548ff9a](https://github.com/nolotus/bun-nolo/commit/548ff9ae2ca066d1ffbb358eb3580bd474848bb5))
* **cli:** refresh the TUI switcher without reviving deleted agents ([c0a17ab](https://github.com/nolotus/bun-nolo/commit/c0a17abf403afa5e8c0ca753c549b9fce28f3971))
* **cli:** report Chrome and Firefox connector status independently ([add35e9](https://github.com/nolotus/bun-nolo/commit/add35e9ffd8f9cba17cf7aa86692d555266d06aa))
* **cli:** report idle instead of done when a run's stream is interrupted ([1df0430](https://github.com/nolotus/bun-nolo/commit/1df0430625521ff59ded3f0bba408edb33c4c357))
* **cli:** restore remote dialog history when the local copy is empty ([eb008d8](https://github.com/nolotus/bun-nolo/commit/eb008d897a8778fca1641dabbbdaee851c5b8fa8))
* **cli:** restore the bundle boundary so the publish artifact builds ([771d81b](https://github.com/nolotus/bun-nolo/commit/771d81b9395a20a1e3f6ecbb46c91e99a72972ce))
* **cli:** route shared OAuth agents to the local owner proxy in auto mode ([f91fce6](https://github.com/nolotus/bun-nolo/commit/f91fce61bf28e9a6189b9d0d57fbc6d2813f1ed5))
* **cli:** startAgentRun 遇到非本地 runtimeKey 直接报错 ([3b5a2c8](https://github.com/nolotus/bun-nolo/commit/3b5a2c8e290a5d1c0e8d4a0397e57793bf3ad3c4))
* **cli:** stop blaming /switch history for every invalid_request_error 400 ([14db24f](https://github.com/nolotus/bun-nolo/commit/14db24f3827c01cdaa951e732bc9ab5958f03e35))
* **cli:** strip admission OVERRIDES fields from owner-required chat body ([9d01235](https://github.com/nolotus/bun-nolo/commit/9d01235f3c1097a6ddc1228efb46da5642b27e42))
* **cli:** surface HTTP failure before owner route ack and classify owner proxy ([4b6d24f](https://github.com/nolotus/bun-nolo/commit/4b6d24fbc90f03ebc600969fc7780d7419c3484b))
* **cli:** treat --prompt "" as explicit prompt clearing ([65a0100](https://github.com/nolotus/bun-nolo/commit/65a01005ccbfda5592c97692a15510302cc9bfb0))
* **cli:** TUI context 占用口径统一，当前 agent 窗口按 slug 解析 ([94b5872](https://github.com/nolotus/bun-nolo/commit/94b5872627276bde2085bc6db95cd3f5b4516a18))
* **cli:** TUI 渲染 show_interaction 卡片并统一失败文案脱敏 ([ec0a515](https://github.com/nolotus/bun-nolo/commit/ec0a515376b50d4e4c35a5ee1a648b260deafa95))
* **cli:** 修复 nolo connect --ws 的静默卡死与热重连 ([5fdd8a3](https://github.com/nolotus/bun-nolo/commit/5fdd8a34db4ab614f47375a3a021be26f21b1a82))
* **cli:** 删除/更新 agent 后失效本地缓存（此前静默残留） ([db9034c](https://github.com/nolotus/bun-nolo/commit/db9034ca9059d1e32b714400fa2f56f264a86a6b))
* **cli:** 子对话默认不显示，各端统一隐藏 run 派发产生的对话 ([fd352d9](https://github.com/nolotus/bun-nolo/commit/fd352d94e52a891ea916e531ebf3e2cdf86de070))
* **cli:** 把后台进程计数搬进运行区并显示标题与耗时 ([e3f509c](https://github.com/nolotus/bun-nolo/commit/e3f509c601e7b5d20e56ee50561e0bb29900c273))
* **cli:** 机器工具路由 LOW 分片 L1/L2/L4/L5 收紧为 fail-closed ([38ce543](https://github.com/nolotus/bun-nolo/commit/38ce543a92734a0beb4f783b738ddacef778f10c))
* **cli:** 派发时回填 agent 展示名，避免 run 卡片只显示「子智能体」 ([04fafce](https://github.com/nolotus/bun-nolo/commit/04fafce63c930be779da5f5105331ee65794cb57))
* **commandcode:** 修正 MiMo V2.6 Pro 上下文窗口并校准模型目录 ([3d69bfa](https://github.com/nolotus/bun-nolo/commit/3d69bfaf518774eed2e709e3c4c84862e0818db3))
* **compaction:** bound summary fallback and propagate cancellation ([c430ffe](https://github.com/nolotus/bun-nolo/commit/c430ffe27e38b3611bacc69d2c41c2a7df705ad0))
* **compaction:** cap summary input by absolute token budget ([e0c6f93](https://github.com/nolotus/bun-nolo/commit/e0c6f9356c1983785131c8dfe3a95d129062c3c5))
* **compaction:** integrate absolute summary-input token cap into alpha ([a9ee46c](https://github.com/nolotus/bun-nolo/commit/a9ee46c86853044cfd3377d85024da53ed8dba0a))
* **credit-gates:** gate 199 tier only on platform-paid premium models ([585e395](https://github.com/nolotus/bun-nolo/commit/585e3952340968a89b8d75eecc1e22445ac50e92))
* **database-engine:** 用 sha256 锁消除 blob refCount 的并发丢失更新 ([0eecd37](https://github.com/nolotus/bun-nolo/commit/0eecd37ec96d9a2363435a41fdbb17a475498fc3))
* **database:** authenticate uploads and prevent cross-user file overwrites ([972bdf6](https://github.com/nolotus/bun-nolo/commit/972bdf6f4869889412dae2723fb0879032273445))
* **database:** blob 归零被清空而非删除，共享内容随之丢失 ([6ef00e2](https://github.com/nolotus/bun-nolo/commit/6ef00e2d35b397fa69d267543b851f5152e3ca14))
* **database:** 阻止 chat-proxy 角色抢走共享 LevelDB 锁 ([7e04a53](https://github.com/nolotus/bun-nolo/commit/7e04a532a5a19186963d9e9b18e045d9aabaf786))
* **desktop:** support concurrent Chrome and Firefox browser connectors ([3d67aed](https://github.com/nolotus/bun-nolo/commit/3d67aed82f170f6ee3542114bd6951a1a98d473b))
* **e2e:** 空间上传定位器冲突、过期 read_page 断言与 playwright 启动器告警 ([f18025e](https://github.com/nolotus/bun-nolo/commit/f18025e00786e631330004934d5e059b66b87ee9))
* **evolution:** prioritize deep review and reject incomplete actionable verdicts ([b9fb053](https://github.com/nolotus/bun-nolo/commit/b9fb053f73060cb0343df253d4bef6054bf84116))
* **layout:** replace illustrated camp footer with quiet footer and fix scroll phantom space ([0a46b46](https://github.com/nolotus/bun-nolo/commit/0a46b461f97e49a5d34567bbf3713fd328a1e504))
* **llm:** correct Mistral context windows from the live model list ([8149209](https://github.com/nolotus/bun-nolo/commit/8149209b50f725fc567851dc487f0fa62b60dfc1))
* **media:** close review follow-ups on confirmation, depth and progress card ([df1a8b8](https://github.com/nolotus/bun-nolo/commit/df1a8b888978e704415b621b81694e4be82ff678))
* **media:** confirm media job starts from the card without silent billing ([4183d29](https://github.com/nolotus/bun-nolo/commit/4183d299ff546bc636cf142d30961f906de7c4f6))
* **media:** guard the pending card against malformed numbers and ranges ([113bd32](https://github.com/nolotus/bun-nolo/commit/113bd328babd01ebdd3b0e8a09ecb4394a183624))
* **media:** integrate authoritative transcription cards into alpha ([a81b72e](https://github.com/nolotus/bun-nolo/commit/a81b72e8ea6572c6bd6611a8d27e5c18fffecbea))
* **media:** integrate read-only transcription queries into alpha ([b0d3168](https://github.com/nolotus/bun-nolo/commit/b0d3168b4ac94814d7c6bfe51669cc48356bd54e))
* **media:** keep back-to-quote on the pending job's own quote card ([e27dcb6](https://github.com/nolotus/bun-nolo/commit/e27dcb6e1aec4e947832ac9b9c52d49700d0e5d6))
* **media:** keep target language in the translate confirmation envelope ([3ba699e](https://github.com/nolotus/bun-nolo/commit/3ba699e459e06948e101b1a0e02a9dd8b9f72eb4))
* **media:** let failed or cancelled jobs resume and open notes from chat ([d4f6582](https://github.com/nolotus/bun-nolo/commit/d4f65823705544a7375d01f60a92e9db162d9bf3))
* **media:** make confirmation a real pause instead of a false success ([9e323ee](https://github.com/nolotus/bun-nolo/commit/9e323eeb95aed71aca9ed15f771ffb52d92b67e3))
* **media:** query transcription progress and reuse existing text ([2e99ebb](https://github.com/nolotus/bun-nolo/commit/2e99ebb0d059c55446237bbbe0a7131f02ba5145))
* **media:** reject translation requests without a target language ([3df8629](https://github.com/nolotus/bun-nolo/commit/3df8629c721deb3b9e3f2a4b13fc676f2b135967))
* **media:** restore authoritative transcription card state and text ([60ef27c](https://github.com/nolotus/bun-nolo/commit/60ef27c03bdbe18305c07724f8677b5ac2b455a2))
* **media:** show the pending job's own quote and cancel a slow quote request ([8b14864](https://github.com/nolotus/bun-nolo/commit/8b148647ec71ff38bd57692bfd981b7d87dd0c39))
* **media:** STT 门禁按有效路由判定，外部工具禁止负余额扣费，DeepSeek 关思考 ([2a22e25](https://github.com/nolotus/bun-nolo/commit/2a22e252b2a0fc4acff6139946e4faac2040e4ef))
* **media:** 修双语 DOCX 链路的授权等待、job 复用与产物可读性 ([b2068b8](https://github.com/nolotus/bun-nolo/commit/b2068b86240c175c1ce85be19db85d44b4b8f698))
* **media:** 媒体任务启动改为服务端授权，新增自动执行额度 ([118cac6](https://github.com/nolotus/bun-nolo/commit/118cac67674875553e96a965a94b9ca5b96517a5))
* **media:** 媒体任务绑定对话并以可信 agent 兜底唤醒 ([1a45b55](https://github.com/nolotus/bun-nolo/commit/1a45b550552df6c95929a37b05e623a19a2f6b3a))
* **media:** 媒体原子工具的模型可见内容不再被 UI 状态行顶替 ([48b0f47](https://github.com/nolotus/bun-nolo/commit/48b0f47e4b07bb9946d9318244142ea85676cbd9))
* **media:** 媒体链路去 xAI 硬依赖，并修两条计费缺陷 ([f039972](https://github.com/nolotus/bun-nolo/commit/f0399722a2cea76b8556cbc0fda7a15e961ba455))
* **memory:** clarify deletion preview target mismatches ([7f336a8](https://github.com/nolotus/bun-nolo/commit/7f336a86f909791585e8807c81ad889acc89dfbf))
* **memory:** let deleteMemory retire recalled vNext states ([00b7fab](https://github.com/nolotus/bun-nolo/commit/00b7fabbaec26b01126ae7b19e4b7179f0e4c750))
* **memory:** vNext shadow read 纳入同一套后台节流（单飞 + 冷却） ([0ec9985](https://github.com/nolotus/bun-nolo/commit/0ec9985fdb7baefdcea7f2d1227cffb253f54662))
* **memory:** 收紧 vNext 懒提升的并发与频率（进程单飞 + owner 冷却 + 默认超时） ([ace3d73](https://github.com/nolotus/bun-nolo/commit/ace3d73435b3e11099d9c9cd4cc4eaab7e7c6e61))
* **message:** carry explicit dialog id for execution-layer message writes ([fed8637](https://github.com/nolotus/bun-nolo/commit/fed8637f89a490e33936e677e9c1faa828cf6239))
* **message:** exclude transient dialog routing hint from fixed-id persistence ([de7808a](https://github.com/nolotus/bun-nolo/commit/de7808a885025f85e2de5a6fc5510cf836d8f823))
* **message:** fail closed for tool messages without dialog identity ([a0c4278](https://github.com/nolotus/bun-nolo/commit/a0c4278550bf2d48fe5803c60645a32a725a5367))
* **message:** parse dialog identity without fixed dash positions ([915e9e8](https://github.com/nolotus/bun-nolo/commit/915e9e856c86f9a78213f6342f0e468b47be034f))
* **message:** reject unscoped streaming writes instead of targeting active dialog ([67b45d8](https://github.com/nolotus/bun-nolo/commit/67b45d8330f5cb1f4bd51aa45df64342ab2f9226))
* **message:** strip execution-only dialog id from durable tool messages ([d26d739](https://github.com/nolotus/bun-nolo/commit/d26d739f6ec0d798ad3fcea80ad504a557fa43a6))
* **message:** use delimiter-aware dialog identity for message writes ([6a5955a](https://github.com/nolotus/bun-nolo/commit/6a5955a2227b4e4246ea82c4b9603e2b8603c9aa))
* **openai:** luna 的 tools+reasoning_effort 规则收敛到唯一构造点 ([42ab61e](https://github.com/nolotus/bun-nolo/commit/42ab61eff53462377c2ebed15a30035296701c10))
* **prompt:** align lifecycle budgets and delivery scope contracts ([f59b9e3](https://github.com/nolotus/bun-nolo/commit/f59b9e3421d9bbae89b0948e00fd5380cf79a318))
* **provider-errors:** honor LithosAI upstream contracts (retry-after-ms, x-should-retry, quota 402) ([2150bb9](https://github.com/nolotus/bun-nolo/commit/2150bb91ade7f6c70dc047a288ff4f68cede509b))
* **providers:** register lithosai-api in the provider key preset allowlist ([0c94a09](https://github.com/nolotus/bun-nolo/commit/0c94a095e63a0e4dd0f98b256100d72436114b73))
* **quick-chat:** 取消档位与模型层覆盖，选中 agent 即执行对象（1:1） ([ce35b31](https://github.com/nolotus/bun-nolo/commit/ce35b313ae757f1ae403358dd0dc057ade79be17))
* **recharge:** activate the popular and best-value tier badges ([95f3b79](https://github.com/nolotus/bun-nolo/commit/95f3b79da7c90b8a259e02aba68156986cff5032))
* **release:** 恢复 CLI/desktop 版本基线到最高可达 alpha tag ([3a8b682](https://github.com/nolotus/bun-nolo/commit/3a8b6827edafdb58677dc1a5b6b490e280f380c5))
* **render:** make the topbar active state unmistakable and calm the download cta ([60103e8](https://github.com/nolotus/bun-nolo/commit/60103e836bfe9794beb1ff5ca08649cc3fa307df))
* **render:** show code copy failure feedback ([0e0ecb2](https://github.com/nolotus/bun-nolo/commit/0e0ecb297b4db88a8ed893076b531dd9412793d7))
* **render:** 修复表格页行加载被静默丢弃与表切换状态竞争 ([5fba9c1](https://github.com/nolotus/bun-nolo/commit/5fba9c1f009cb82def7eaf075784162cc227a126))
* **render:** 新建页面不再先渲染上一篇正文 ([7b045cf](https://github.com/nolotus/bun-nolo/commit/7b045cfe602a6cc98d97e3960c636e1bc5e2933e))
* **rn:** bind message submission to the screen dialog key ([f5d64d5](https://github.com/nolotus/bun-nolo/commit/f5d64d5a38a465e0431939628e068f3b007e3051))
* **rn:** scope composer stop/queue/draft to the screen dialog key ([75ae86e](https://github.com/nolotus/bun-nolo/commit/75ae86e4eff511fb156f9bc6a9994034e36b2f5f))
* **runtime:** construct isolated mount namespace root before Bubblewrap mounts ([1928152](https://github.com/nolotus/bun-nolo/commit/19281521c42cb68293b19eef9153820b154cec61))
* **runtime:** harden docker sandbox admission invariants ([dc72859](https://github.com/nolotus/bun-nolo/commit/dc72859e4c14e46d2e847e5137e79bd8ecf4d971))
* **runtime:** keep Gemini tool enums string-only ([068effa](https://github.com/nolotus/bun-nolo/commit/068effa8206094c1874ebd41f34307a9d1ac1d89))
* **runtime:** RunGrant/ExecutionBackend 权限归一化与路由改为 fail-closed ([6f1bfe6](https://github.com/nolotus/bun-nolo/commit/6f1bfe6a6f570521370c669e35a968b72b30f354))
* **sandbox:** F6 以 seccomp 禁止沙箱创建 AF_UNIX socket 与 io_uring ([0f235ca](https://github.com/nolotus/bun-nolo/commit/0f235ca6ac25df6cb5194530fee0d322c4a8e4c6))
* **sandbox:** reject invalid deadlines and report timed-out commands as failures ([3a77059](https://github.com/nolotus/bun-nolo/commit/3a77059b49d8b1642d45668f8f00fa622d5a8ac6))
* **sandbox:** require explicit execShell tool authority in ticket ([d551bea](https://github.com/nolotus/bun-nolo/commit/d551bead610afc827e6c11b62399a8102b2a0cbb))
* **sandbox:** revalidate lease roots immediately before sandbox launch ([c097d4f](https://github.com/nolotus/bun-nolo/commit/c097d4f403ecb105bcf80c89522a37605678ba8a))
* **sandbox:** 本地验证修复 Bubblewrap 后端 F1–F4 并记录 F6 发布阻塞 ([b7b9727](https://github.com/nolotus/bun-nolo/commit/b7b9727ad4153c2cc111f173863f86c8dd0a19b4)), closes [#114](https://github.com/nolotus/bun-nolo/issues/114)
* **security:** restrict machine runs to the caller's own machines ([e167a53](https://github.com/nolotus/bun-nolo/commit/e167a5356680d51d037153a787ef14c758676659))
* **server:** admit quickChatModelOverride only when it resolves back to the caller ([145f6c3](https://github.com/nolotus/bun-nolo/commit/145f6c319b4bfda0bc06dce65c0ac0d44ff59676))
* **server:** bind OAuth-sourced credentials to their official upstream endpoints ([f418d54](https://github.com/nolotus/bun-nolo/commit/f418d54e8676d645a4e2bfb81d6124a932799d48))
* **server:** clear the server typecheck errors alpha added over main ([497cc72](https://github.com/nolotus/bun-nolo/commit/497cc7278fe51ed0ab64bc95e78d6e3559169202))
* **server:** count implemented anthropic.messages routes as routed ([6e47a61](https://github.com/nolotus/bun-nolo/commit/6e47a61243bb95ef3a3d9aebffe8edf1e8676a65))
* **server:** DeepSeek Flash 兜底改走 Baseten 并修正 Responses→chat 转换 ([e4621ef](https://github.com/nolotus/bun-nolo/commit/e4621ef38d6084f3e889f43424bd81c381c5ab62))
* **server:** return readable media job errors when ffmpeg is missing ([977e8c6](https://github.com/nolotus/bun-nolo/commit/977e8c60b145c08c70138af759fc19627f53c6b1))
* **shared:** register mistral-plan and openrouter-api in the key preset allowlist ([1091586](https://github.com/nolotus/bun-nolo/commit/10915864d03107461d744a3bb36e0fd0c8b88ba0))
* **skills:** make subscription agent setup project independent ([a9c90ba](https://github.com/nolotus/bun-nolo/commit/a9c90bab7c1436d299dc7762fea851e4a7309a72))
* **sync:** write main-side fixes back into alpha ([baa2fc2](https://github.com/nolotus/bun-nolo/commit/baa2fc2e579b2bb1c24010cd652606b55f1297c9))
* **test:** use @babel/parser AST in reduxBoundaryGuard ([0a1d501](https://github.com/nolotus/bun-nolo/commit/0a1d501319890cb2d37bc87c3d3ad54f41eba843))
* **theme:** align first-paint font preferences with runtime ([52e2c56](https://github.com/nolotus/bun-nolo/commit/52e2c5630e45e899d8c6dab8ce88c4a2a8633c39))
* **theme:** elevate dark chat composer background ([3238958](https://github.com/nolotus/bun-nolo/commit/3238958c795f3ce508f6bd15746a6356fe129390))
* **tui:** cancel startup memory recall with the active turn ([9ad6824](https://github.com/nolotus/bun-nolo/commit/9ad68243be26739aed20c6829714d9a5b08223d0))
* **tui:** clear stale composer lines after welcome resize ([edae83b](https://github.com/nolotus/bun-nolo/commit/edae83b063d882c87a251948b237624fc723b29d))
* **tui:** ground learn review in visible evidence ([1395a09](https://github.com/nolotus/bun-nolo/commit/1395a09004cf539326576779af7e98ec94b37866))
* **tui:** preserve help i18n contract for /learn ([3c03976](https://github.com/nolotus/bun-nolo/commit/3c03976919e9d6250a7ff489064104f4b976aaa0))
* **tui:** stop welcome banner overlapping the first transcript turn ([49d14ff](https://github.com/nolotus/bun-nolo/commit/49d14ff25ff189c87ccd7f0dcc15961555de95c5))
* **types:** clear pre-existing typecheck errors in web, server and ai ([b589477](https://github.com/nolotus/bun-nolo/commit/b58947721deaf97e837a6ad96a5a4aae60c57256))
* **types:** restore agent-runtime typecheck on alpha ([#108](https://github.com/nolotus/bun-nolo/issues/108)) ([d033dcc](https://github.com/nolotus/bun-nolo/commit/d033dcc69b342a90d4dd3bcbeca09aae8d114d5f))
* **types:** 清理既有类型错误与 skillProjectionGuard 失败（零运行时行为变化） ([73f1bf1](https://github.com/nolotus/bun-nolo/commit/73f1bf13f9216f5e020dc42b04af49310437d79a))
* **web:** bootstrap first-frame currentServer from the runtime origin ([dfef3f2](https://github.com/nolotus/bun-nolo/commit/dfef3f25e63cba7ebaa76394d28812ab3cafc958))
* **web:** ensure native button type forwarding and boost QuickChat focus-within specificity ([248639f](https://github.com/nolotus/bun-nolo/commit/248639f71883ea6598278c27886bd6e5326b7bb3))
* **web:** resolve post-deploy chunk purge hang, server-owned message flicker, and stylex hover/focus defects ([a66a64c](https://github.com/nolotus/bun-nolo/commit/a66a64c265fddcb659a11b7ce8916c7bca0cbdf7))
* **workbench:** cancel pane resize on Escape ([48496ec](https://github.com/nolotus/bun-nolo/commit/48496eca29ab687689c4778542303a5d4229e215))
* **workbench:** ignore click jitter below the drag deadzone ([313d43d](https://github.com/nolotus/bun-nolo/commit/313d43dd86fc9c13e538951d676e9271550c4bb0))

### Performance Improvements

* **agent-runtime:** Anthropic prompt cache 回合边界 1h 断点 ([e27e122](https://github.com/nolotus/bun-nolo/commit/e27e122fd813136aa74ac1b86b662d14214aaf1d))
* **agent-runtime:** Codex/Devin 请求身份按会话稳定，修回合内缓存路由失效 ([e22020d](https://github.com/nolotus/bun-nolo/commit/e22020d0c9e42952ebc9afe382d87f6e195458dc))
* **agent-runtime:** optimize agent loop speed via read concurrency and stream fast-exit ([c0cb48a](https://github.com/nolotus/bun-nolo/commit/c0cb48a060ef341b74c180ab75137c29de705982))
* **agent-runtime:** optimize cache routing affinity and tool token governance ([9c39e7c](https://github.com/nolotus/bun-nolo/commit/9c39e7cbf9f7ba33b49f4b7d172f3fc9de70088e))
* **agent-runtime:** optimize shell execution via non-login default and memoize tool projections ([36df14a](https://github.com/nolotus/bun-nolo/commit/36df14ab37f21eac2f7ce5141bed7066825e4e26))
* **agent-runtime:** stream codex first output timing and support delta callbacks ([4642a20](https://github.com/nolotus/bun-nolo/commit/4642a20c485ae0eca2393b3e5802f3934d67503e))
* **agent:** agent run 对话读取带上 key，避免全库扫描 ([b328190](https://github.com/nolotus/bun-nolo/commit/b3281905ecd0ee2cd72112edeff02dd69acbe275))
* **agent:** 收窄 dispatchIntent 正则，避免日常词误锁完整编排协议 ([b04cc80](https://github.com/nolotus/bun-nolo/commit/b04cc8081f4817347f48fcc2cef3323edb1dc7fa))
* **agent:** 瘦身 TUI 常驻上下文（技能清单/shell 生命周期段/网页段） ([196682b](https://github.com/nolotus/bun-nolo/commit/196682b94f4d076b1cf0dae053340d623d6ee03e))
* **auth:** integrate reviewed US identity bootstrap and module preloads ([514d7e0](https://github.com/nolotus/bun-nolo/commit/514d7e045f8a94306b47c8208ef7dec2d44e7f1a))
* **auth:** restore cloud identity before hydration and preload entry modules ([5132970](https://github.com/nolotus/bun-nolo/commit/51329700b1c9c8ee8d6f99bd002d9e1bf86eb640))
* **chat:** stop redundant Markdown re-render on thinking section scroll ([e233022](https://github.com/nolotus/bun-nolo/commit/e2330226a9296e95bffceb553c18108827201e87))
* **chat:** 新对话首条消息等写 ACK 后再发 run（有界 best-effort） ([c4af8cc](https://github.com/nolotus/bun-nolo/commit/c4af8cc1a1eead2340e143955d58d3b63d46d548))
* **cli:** speed up /switch load and humanize agent run cards ([33311ed](https://github.com/nolotus/bun-nolo/commit/33311ed7c14113358dbf1bdad4b3b08c802e3d1b))
* **cli:** stream AGY responses through shared local transport ([a1a267f](https://github.com/nolotus/bun-nolo/commit/a1a267f0ccf369c2a1f15f29a229e9be54c2d763))
* **cli:** stream codex output deltas in local agent runtime ([2ac35ea](https://github.com/nolotus/bun-nolo/commit/2ac35ead3f0ec799eb853b5ae7e11fb0b834554e))
* **cli:** 同一 turn 复用 agent 配置，去掉重复加载 ([d4d4dfb](https://github.com/nolotus/bun-nolo/commit/d4d4dfb01231fccd4c83e0bafecbfc9d2da08aff))
* **cli:** 新会话首轮跳过远端兜底读取，去掉首字白等 ([b4589fc](https://github.com/nolotus/bun-nolo/commit/b4589fc41f786037a6122c914efb4f1874ae2301))
* **server:** 合入对话读取稳定性两块到 alpha（keys-only 回退扫描 + dialogKey 透传） ([f6a6b8d](https://github.com/nolotus/bun-nolo/commit/f6a6b8d632d9777b56deb184014572a9d45a17aa))
* **server:** 合并服务端对话读取 keys-only 回退扫描（fix/dialog-scan-budget） ([152b156](https://github.com/nolotus/bun-nolo/commit/152b15659013a863e23c0cb97f86131298bf843f))
* **server:** 对话读取回退扫描改 keys-only，加预算与降级可观测 ([dd96545](https://github.com/nolotus/bun-nolo/commit/dd965454cebff7c834b47cc146b8c7b6cfa99849))
* **shared:** date-fns 改为按函数导入、yahoo-finance2 改为首次调用时加载，三端启动内存降 5~14MB ([bbbdcd6](https://github.com/nolotus/bun-nolo/commit/bbbdcd6071557fcaeb1e5fa9cdec2824a2d7c513))
* **tui:** bound selection layout and eliminate quadratic long-line wrapping ([eff5e62](https://github.com/nolotus/bun-nolo/commit/eff5e6281b52b58e57fa1f97b3515232cd29adb5))
* **tui:** overlap first-turn memory recall with skill preparation ([9e865aa](https://github.com/nolotus/bun-nolo/commit/9e865aa9dcfb4f29455e73346b24971f2ace22af))
* **tui:** reuse prepared metadata with current turn executors ([63dfdb4](https://github.com/nolotus/bun-nolo/commit/63dfdb413b306da42f56d4796748c83ffe8d7208))
* **tui:** 精简 i18n 运行时入口并按需加载 Cursor provider，TUI 启动内存 -15MB ([d325bab](https://github.com/nolotus/bun-nolo/commit/d325bab5678c543765aa717f5ac824f301c1e36b))
* **tui:** 轮末空闲时把释放的 JS 堆页还给系统，长会话常驻内存不再滞留在峰值 ([0249b27](https://github.com/nolotus/bun-nolo/commit/0249b2710a58afcb3b403110d158bb1ffac92eaf)), closes [#1](https://github.com/nolotus/bun-nolo/issues/1)
* **web:** defer route modules and load locale resources on demand ([951c183](https://github.com/nolotus/bun-nolo/commit/951c183073eda5445681a4e59908dd5757b2f34d))
* **web:** integrate reviewed startup loading into alpha ([890f798](https://github.com/nolotus/bun-nolo/commit/890f798826a811d63ba46500609e34003842e2ba))


## 0.144.0-alpha.2

## 0.144.0-alpha.2 (2026-10-02)

### Bug Fixes

* **deps:** upgrade xlsx to 0.20.3 via SheetJS CDN and echarts to 6.1.0 ([bdce6bb](https://github.com/nolotus/bun-nolo/commit/bdce6bbae3225d027ffa29ea9c24ff7e78e547df))


## 0.144.0-alpha.1

## 0.144.0-alpha.1 (2026-10-01)

### Features

* **connector:** make browser_* the canonical connector tool names, add `nolo browser` ([b577cbf](https://github.com/nolotus/bun-nolo/commit/b577cbf1fab794f518a288d221bf2a6cb2cb6cf8))

### Bug Fixes

* **agent-runtime:** send x-opencode-session header to OpenCode Go endpoints ([cb8a3c8](https://github.com/nolotus/bun-nolo/commit/cb8a3c8638cacedf2ce38bab446f108a25dbbc77))
* **cli:** address review follow-ups in Windows self-update helper ([350668d](https://github.com/nolotus/bun-nolo/commit/350668d4685163f35e4b8a79f69b51b351fb7889))
* **cli:** keep Windows self-update from orphaning launch shims ([5df1532](https://github.com/nolotus/bun-nolo/commit/5df1532b74c8be611ecdfbc284e2db7c2be027cf))
* **cli:** polish Firefox connector advice and --browser parsing ([2cf4d34](https://github.com/nolotus/bun-nolo/commit/2cf4d34b313daf2e7034fe7242992a3ff3c22ee6))
* **cli:** recognize the Firefox connector in `nolo chrome` status and install ([d7ead10](https://github.com/nolotus/bun-nolo/commit/d7ead10b0276c3e5e6bbbf7bf477e9c7a473d417))


## 0.143.0-alpha.1

## 0.143.0-alpha.1 (2026-10-01)

### Features

* **chat:** improve entry transition, recovery UX and default nolo fallback ([9db0357](https://github.com/nolotus/bun-nolo/commit/9db0357e8cf4650d35aa3b799029e32282a10e31))

### Bug Fixes

* **cli:** import readCredentialAvailability and align builtin nolo test ([06ee129](https://github.com/nolotus/bun-nolo/commit/06ee129dda708f04147645850f7545aa89f4445e))


## 0.142.0-alpha.1

## 0.142.0-alpha.1 (2026-10-01)

### Features

* **oauth:** make server the sole refresher for synced credentials and pull access tokens to local ([2512b62](https://github.com/nolotus/bun-nolo/commit/2512b62c9a1617923d27d9afcdfbe4398cfcd30f))


## 0.141.0-alpha.2

## 0.141.0-alpha.2 (2026-10-01)

### Bug Fixes

* **oauth:** treat OpenAI's invalid_refresh_token as a permanent refresh failure ([5cb63b1](https://github.com/nolotus/bun-nolo/commit/5cb63b104dfe55ab0d1249110bfc7ab47ccb2bdc))


## 0.141.0-alpha.1

## 0.141.0-alpha.1 (2026-10-01)

### Features

* **agent:** show 5h/weekly subscription quota in the agent page, list and read ([e586091](https://github.com/nolotus/bun-nolo/commit/e58609184f83fc9a3709e04f44bc385b05b3b721))
* **tui:** optional run title for subagents; drop the queue count from the status line ([c20ba05](https://github.com/nolotus/bun-nolo/commit/c20ba053ddf1db4f7a0450911c3ee1127e109888))

### Bug Fixes

* **cli:** pass allowCredentialConcurrency through the CLI startAgentRun executor ([0115f3f](https://github.com/nolotus/bun-nolo/commit/0115f3f9da34609ad46721157c904e4a11df3701))
* **oauth:** surface server-side token refresh failures and stop retrying dead credentials ([a4a5ce1](https://github.com/nolotus/bun-nolo/commit/a4a5ce1031539be8d45640642b579a377c498b89))


## 0.140.0-alpha.2

## 0.140.0-alpha.2 (2026-10-01)

### Bug Fixes

* **chat:** classify platform busy stream errors as retryable server errors ([ea48f96](https://github.com/nolotus/bun-nolo/commit/ea48f96b2c0c457f57e29fe5371442914e15bbed))


## 0.140.0-alpha.1

## 0.140.0-alpha.1 (2026-10-01)

### Features

* **chat:** admit ask_user on durable Web foreground ([755ffa5](https://github.com/nolotus/bun-nolo/commit/755ffa5785fcbe51de3ff0cff80e13e9084aab8f))
* **chat:** project durable ask_user tool cards ([abe4695](https://github.com/nolotus/bun-nolo/commit/abe46958e41ce28d54e8fb450fcad6942e2cfbe9))
* **chat:** render server-owned ask_user projection ([6060d9e](https://github.com/nolotus/bun-nolo/commit/6060d9e30261871abc3e60636edf98a00a68b687))

### Bug Fixes

* **chat:** repair ask_user durable-slice regressions found in local acceptance ([5ec68b8](https://github.com/nolotus/bun-nolo/commit/5ec68b87b65c8323028c52fefccb459a4b572edf))


## 0.139.0-alpha.1

## 0.139.0-alpha.1 (2026-10-01)

### Features

* **agent-runtime:** add bounded queue capacity and backpressure metrics to observation stream ([179e51a](https://github.com/nolotus/bun-nolo/commit/179e51a55954ed8d6953129a6003848127cd1fea))
* **chat:** add server-owned Web foreground runner ([ab9c75f](https://github.com/nolotus/bun-nolo/commit/ab9c75f901bc164258ee7e61c095d58b3d7e2945))
* **chat:** define server-owned Web foreground eligibility ([7c880cd](https://github.com/nolotus/bun-nolo/commit/7c880cd1567743443f5ac20c100bb694f3b75b7c))
* **chat:** route eligible Web turns to server-owned foreground ([848fcf8](https://github.com/nolotus/bun-nolo/commit/848fcf8b373e17f1769a90c115c34e6afdfd3351))

### Bug Fixes

* **chat:** always clear server-owned transient projection ([92fffb2](https://github.com/nolotus/bun-nolo/commit/92fffb2d6a9949c3535d1d4d55a053b558534e3a))
* **chat:** keep all configured tool surfaces on legacy Web path ([822b382](https://github.com/nolotus/bun-nolo/commit/822b38292797454ffc461fed14e4c277cc7189d9))
* **chat:** keep durable user text separate from browser context ([8c7286a](https://github.com/nolotus/bun-nolo/commit/8c7286ad315fbd5e3b696660d424ccc089d84664))
* **chat:** keep specialized runtime options on legacy path ([f9c515e](https://github.com/nolotus/bun-nolo/commit/f9c515e0207dad80eafdd8f63db68f0dc61bba4c))
* **chat:** keep tool agents on legacy foreground path ([da3171a](https://github.com/nolotus/bun-nolo/commit/da3171a1af31fe6bde43818978721bc3017fbfb3))
* **chat:** pass runtimeContext in foreground stream and clear streaming id on transient remove ([91f9216](https://github.com/nolotus/bun-nolo/commit/91f92168257c0949aaff4150148a47e604cd1523))
* **chat:** use exported message actions in server-owned runner ([0c7075e](https://github.com/nolotus/bun-nolo/commit/0c7075ec4c31c7f082a6605b43459d51fbe3497a))


## 0.138.0-alpha.1

## 0.138.0-alpha.1 (2026-09-30)

### Features

* **chat:** default tool activity to collapsed attention view ([53b9a6b](https://github.com/nolotus/bun-nolo/commit/53b9a6b24f573d6bc71f6a11d4918eb2e658434c))
* **tui:** hide successful edit detail from transcript ([c86d97d](https://github.com/nolotus/bun-nolo/commit/c86d97df86dd6a609827d944a42d6f83ef187426))

### Bug Fixes

* **cli:** keep attention-worthy editFile failures and action gates visible ([5bfeb51](https://github.com/nolotus/bun-nolo/commit/5bfeb51215da5721131e17f1a093ca5fcf77ed9f))


## 0.137.0-alpha.4

## 0.137.0-alpha.4 (2026-09-30)

### Bug Fixes

* **agent:** link desktop 429 cooldowns to credential availability ([a613700](https://github.com/nolotus/bun-nolo/commit/a613700092aa7cfe77c6f9eb23658bafbc4013e3))


## 0.137.0-alpha.3

## 0.137.0-alpha.3 (2026-09-30)

### Bug Fixes

* **open-source:** eliminate private auth import from useRechargeCreditWatch ([f3c50af](https://github.com/nolotus/bun-nolo/commit/f3c50af2a4fe482376e89f62c4b3f434c2241b91))


## 0.137.0-alpha.2

## 0.137.0-alpha.2 (2026-09-30)

### Bug Fixes

* **cli:** pin Windows self-update version and add startup diagnostics ([6806e51](https://github.com/nolotus/bun-nolo/commit/6806e518254091d926669b2dd3543245b513b41c))


## 0.137.0-alpha.1

## 0.137.0-alpha.1 (2026-09-30)

### Features

* **chat:** unify memory-saved display across web, RN and TUI ([7991b10](https://github.com/nolotus/bun-nolo/commit/7991b10441bb5d6961aff226ef16fd2aa77c403b))
* **memory:** M5-R runtime retirement and archive decoupling ([cfca8ea](https://github.com/nolotus/bun-nolo/commit/cfca8eaddfe41e0c4f6d38e885983fdc63107df3))

### Bug Fixes

* **agent-runtime:** refresh OAuth client version pins to current upstream releases ([484f285](https://github.com/nolotus/bun-nolo/commit/484f2854f216a225b37c00d465be701ac0450d76))


## 0.136.0-alpha.1

## 0.136.0-alpha.1 (2026-09-30)

### Features

* **memory:** M4 local vNext recall with coverage suppression behind NOLO_MEMORY_VNEXT_PRIMARY_READ ([340997d](https://github.com/nolotus/bun-nolo/commit/340997dc267bf84ab71452618e797a2517fb9d21))

### Bug Fixes

* **agent-runtime:** default Claude max_tokens from the model table, not a flat 8192 ([bfe7cf6](https://github.com/nolotus/bun-nolo/commit/bfe7cf6355cacd0f31677a120c0a22e178576763))
* **agent-runtime:** unlock gpt-6.1-sol by bumping Codex client version to 0.159.2 ([be23abe](https://github.com/nolotus/bun-nolo/commit/be23abe81f55c594ba1d191b723bbbb1fc4d69e9))
* **agent:** read-only subtasks keep shell and read tools; readOnly is explicit ([22f5c9e](https://github.com/nolotus/bun-nolo/commit/22f5c9ea9bfb0d95dba6126a38b8e16473247023))


## 0.135.0-alpha.1

## 0.135.0-alpha.1 (2026-09-30)

### Features

* **memory:** per-item vNext read authority behind NOLO_MEMORY_VNEXT_PRIMARY_READ ([ad3ae80](https://github.com/nolotus/bun-nolo/commit/ad3ae80893cc0aac1f1de7abb3a123d83190acba))


## 0.134.0-alpha.3

## 0.134.0-alpha.3 (2026-09-30)

### Bug Fixes

* **chat:** add interrupted turn recovery notice ([146c6fa](https://github.com/nolotus/bun-nolo/commit/146c6fa091e06193b317b816a416e6e35680d087))
* **chat:** avoid incomplete state for dialogs without agents ([c44de6e](https://github.com/nolotus/bun-nolo/commit/c44de6ee0a1d02c52bd122a728f79690ca684063))
* **chat:** derive interrupted browser-owned turn ([bb63e34](https://github.com/nolotus/bun-nolo/commit/bb63e34b66c98de949b7b3b42b8c31ba59a81dea))
* **chat:** surface interrupted browser-owned turn ([edfce26](https://github.com/nolotus/bun-nolo/commit/edfce2645e896dcdb4c9c10b9e6c6fb797b4b19a))
* **chat:** surface interrupted browser-owned turns ([18f233d](https://github.com/nolotus/bun-nolo/commit/18f233d190fee4fdca2d5c7ea6e5256caed5a770))


## 0.134.0-alpha.2

## 0.134.0-alpha.2 (2026-09-30)

### Bug Fixes

* **agent:** harden foreground turn admission across immediate refresh ([97f295b](https://github.com/nolotus/bun-nolo/commit/97f295b1a6efd3afee9ad55816dc64f1fb2dfd33))
* **agent:** keepalive admission for runStreamingAgent cross-server handoff ([8fd1ca9](https://github.com/nolotus/bun-nolo/commit/8fd1ca95ee9f5a49b2ba529841c8a7cf4fab385b))
* **agent:** wire keepalive admission into foreground run without re-submitting ([64d42a4](https://github.com/nolotus/bun-nolo/commit/64d42a497ea6f96ced2dc0ee488a31c1e966e9d6))


## 0.134.0-alpha.1

## 0.134.0-alpha.1 (2026-09-30)

### Features

* **agent:** wire the credential broker into the CLI and desktop adapters ([6d3482e](https://github.com/nolotus/bun-nolo/commit/6d3482e95dd8e93f505b0bd1a5349bfb3141b790))


## 0.133.0-alpha.4

## 0.133.0-alpha.4 (2026-09-30)

### Bug Fixes

* **cli:** restore the four secret classes the name-form check excluded ([720d3f7](https://github.com/nolotus/bun-nolo/commit/720d3f77bda3da24cbd57f475745ec855f5e23d9))
* **memory:** stop no_op legacy items from pinning the lazy-promotion head ([60da072](https://github.com/nolotus/bun-nolo/commit/60da0725301415928de8a9de664b8163661b609c))


## 0.133.0-alpha.3

## 0.133.0-alpha.3 (2026-09-30)

### Bug Fixes

* **chat:** keep recovered foreground turns stoppable from the composer ([b318832](https://github.com/nolotus/bun-nolo/commit/b318832970365f4b7b67e7e34c94874357ae25eb))


## 0.133.0-alpha.2

## 0.133.0-alpha.2 (2026-09-30)

### Bug Fixes

* **agent:** close the tool-name normalization gap in the credential-ref guard ([29afcd4](https://github.com/nolotus/bun-nolo/commit/29afcd46f6f26ef95892a3e01eb3ed65e1e7415b))
* **cli:** stop flagging code expressions as secrets while still catching pasted ones ([4547cfb](https://github.com/nolotus/bun-nolo/commit/4547cfbcbfbaadafe49e3afc7fa4ad5404a3a218))


## 0.133.0-alpha.1

## 0.133.0-alpha.1 (2026-09-30)

### Features

* **agent:** isolate inbound credentials and block shell-based exfiltration ([15c7854](https://github.com/nolotus/bun-nolo/commit/15c78542329b372cb89473d71e359de83430aff4))
* **tools:** render readAgent result as a scannable card ([eb1edd1](https://github.com/nolotus/bun-nolo/commit/eb1edd1a0b63e4b7a38a1e61e4f0573e82787092))


## 0.132.0-alpha.1

## 0.132.0-alpha.1 (2026-09-30)

### Features

* **home:** land product positioning v0.3 and streamline landing page ([e195a60](https://github.com/nolotus/bun-nolo/commit/e195a60f5176474bdc567b6ce1b2db45ffd3c468))

### Bug Fixes

* **tui:** remove duration and output tokens summary from turn end ([b86d1e9](https://github.com/nolotus/bun-nolo/commit/b86d1e96cf5406a71f0c22723fa4bce0679d1aee))


## 0.131.0-alpha.2

## 0.131.0-alpha.2 (2026-09-30)

### Bug Fixes

* **ai:** resolve memory vNext lazy promotion starvation and detach shadow read ([bed087d](https://github.com/nolotus/bun-nolo/commit/bed087d97d22c85fee74eeda11213c1100fa50d6))


## 0.131.0-alpha.1

## 0.131.0-alpha.1 (2026-09-30)

### Features

* **agent:** capture foreground execution id from stream ([2e2172a](https://github.com/nolotus/bun-nolo/commit/2e2172a4647ef21bf389139302eb5c81507a84e2))
* **agent:** track foreground execution identity on client ([d3de935](https://github.com/nolotus/bun-nolo/commit/d3de9352bf15a28fd1dbc49ae3bbf7e2af6cab04))
* **chat:** include observed execution id in foreground stop ([423edc1](https://github.com/nolotus/bun-nolo/commit/423edc138565963ed9042d20a4c1494c5127626c))
* **chat:** retain recovered execution identity for stop ([a02cc8c](https://github.com/nolotus/bun-nolo/commit/a02cc8c03b677c92315de890ef0945422de5e5ba))
* **chat:** target foreground stop by execution id ([229dfae](https://github.com/nolotus/bun-nolo/commit/229dfae6b7c50098b6fe41076becdf2092a7396a))

### Bug Fixes

* **chat:** preserve live execution id across recovery cleanup ([13e4c57](https://github.com/nolotus/bun-nolo/commit/13e4c578b1c6286da2b99f2e0b86927a8c8455bc))


## 0.130.0-alpha.1

## 0.130.0-alpha.1 (2026-09-30)

### Features

* **ai:** 新增 auto-review 内置 skill，并把 review 合并细节收敛为指针 ([3d91137](https://github.com/nolotus/bun-nolo/commit/3d91137c77fd77963b1d937e5181073c83e8a366))
* **chat:** 侧边栏类型筛选改用 Phosphor 图标，选中态用 fill ([bc75b2e](https://github.com/nolotus/bun-nolo/commit/bc75b2e896c413c74b23a3c54d59863ca5696a28))


## 0.129.0-alpha.2

## 0.129.0-alpha.2 (2026-09-30)

### Bug Fixes

* **agent:** make foreground turns survive tab lifetime ([#80](https://github.com/nolotus/bun-nolo/issues/80)) ([7a189fb](https://github.com/nolotus/bun-nolo/commit/7a189fbf5bb882cc6496b4f3f945c0a701d8d949))


## 0.129.0-alpha.1

## 0.129.0-alpha.1 (2026-09-30)

### Features

* **chat:** guide guests to login on send and restore their draft afterwards ([9e61371](https://github.com/nolotus/bun-nolo/commit/9e61371c098bc11d0f8aad2cd64639e19def3cab))
* **downloads:** route iOS to the web entry and put the detected platform first ([2d210b8](https://github.com/nolotus/bun-nolo/commit/2d210b8c5928fe97df3c70e27c8fac9cd602f991))

### Bug Fixes

* **guide:** replace internal smoke-test copy with a 3-step quick start ([4a43bf5](https://github.com/nolotus/bun-nolo/commit/4a43bf5c2b68ebc02c964b7e3b7db22f283b6fbe))
* **ui:** converge home page font weights, radii and type scale to UI standard ([1f09edf](https://github.com/nolotus/bun-nolo/commit/1f09edfa36a0320b4e789073cffc5927847f3e25))
* **ui:** raise price-text contrast, label pricing search, keep avatar text >=12px ([3bbae4c](https://github.com/nolotus/bun-nolo/commit/3bbae4c90b0d0f161a3e54bc03acfadd3c54569e))


## 0.128.0-alpha.2

## 0.128.0-alpha.2 (2026-09-30)

### Bug Fixes

* **stylex:** expand last 5 silently-dropped background/border shorthands ([f5f4fa9](https://github.com/nolotus/bun-nolo/commit/f5f4fa968570c4f97ed666a84f4838d89546ba8d))


## 0.128.0-alpha.1

## 0.128.0-alpha.1 (2026-09-30)

### Features

* **agent:** add Claude Sonnet 5.5 to Anthropic presets and OAuth model table ([2ed502d](https://github.com/nolotus/bun-nolo/commit/2ed502d74e62a48dd16a9e895ad37f3b34899889))
* **agent:** add GPT-6.1 Sol to OpenAI presets and reasoning models ([d3a4b6f](https://github.com/nolotus/bun-nolo/commit/d3a4b6f3d057aa5168a115ab3f77502526e20977))
* **agent:** 推理强度入口全面接入模型级真实档位 ([f1dd0a5](https://github.com/nolotus/bun-nolo/commit/f1dd0a5181a3e9480d9c11046872e1e0f2454c98))
* **server:** 订阅制 Coding 套餐（Kimi/GLM）额度主动探测与 /switch 展示 ([619d3a2](https://github.com/nolotus/bun-nolo/commit/619d3a2d92a6ca44af55079387ed9f02d15953d7))

### Bug Fixes

* **cli:** 更新 agent create 测试断言至 claude-sonnet-5-5 ([17e10cf](https://github.com/nolotus/bun-nolo/commit/17e10cf8244560001e21bef97c63d5801bba67e4))


## 0.127.0-alpha.3

## 0.127.0-alpha.3 (2026-09-29)

### Bug Fixes

* **web:** 修复暗色模式下开源可信区块白底浅色字 ([771f9c3](https://github.com/nolotus/bun-nolo/commit/771f9c3b13f44b6045604ccb16ed1a0a65a8ca06))


## 0.127.0-alpha.2

## 0.127.0-alpha.2 (2026-09-29)

### Bug Fixes

* **copy:** unify auth error presentation and recharge currency display ([9596cf9](https://github.com/nolotus/bun-nolo/commit/9596cf9deb578d090c26e6a9ce1703caf60df70e))
* **desktop:** prevent onboarding loss on path click and close only on real completion ([87bc342](https://github.com/nolotus/bun-nolo/commit/87bc342def3c0950260fdf42fe369de7c92e7a43))
* **test:** keep git hook env from rewriting the real repository ([a8808a5](https://github.com/nolotus/bun-nolo/commit/a8808a5413949c750b1950731b002945dea18793))


## 0.127.0-alpha.1

## 0.127.0-alpha.1 (2026-09-29)

### Features

* **chat:** relationship-based vertical rhythm in message list ([ac6238c](https://github.com/nolotus/bun-nolo/commit/ac6238c7020beadd0974c249c1a62083765a39b1))
* **tui:** hierarchical vertical rhythm for transcript spacing ([7e22ebc](https://github.com/nolotus/bun-nolo/commit/7e22ebc9c87ab85dcfa9a503ece78143d325ff95))


## 0.126.0-alpha.2

## 0.126.0-alpha.2 (2026-09-29)

### Bug Fixes

* **agent-runtime:** stop Claude OAuth empty end_turn replies after tool results ([e07e077](https://github.com/nolotus/bun-nolo/commit/e07e077adebe2d42e81f609007ae2eaadd5e132e))


## 0.126.0-alpha.1

## 0.126.0-alpha.1 (2026-09-29)

### Features

* **home:** center quick chat composer on desktop and streamline default widgets ([3cae33f](https://github.com/nolotus/bun-nolo/commit/3cae33f8beadf815fa8eb4f85933b76e5465cdbf))

### Bug Fixes

* **home:** align quick chat greeting with ui scale and sync its source contract ([f904b32](https://github.com/nolotus/bun-nolo/commit/f904b32fae0550a9248d487440e48a22928998ff))
* **test:** stop StyleX runtime crash in full suite and stop pre-push misflagging shared unhandled errors ([f3b794f](https://github.com/nolotus/bun-nolo/commit/f3b794f6aec4382d7cc945ab6297d8a6e96b8aac))


## 0.125.0-alpha.1

## 0.125.0-alpha.1 (2026-09-29)

### Features

* **agent:** support Claude Opus 5.5 OAuth subscription and CLI preset create flow ([b95b3af](https://github.com/nolotus/bun-nolo/commit/b95b3af08266670555bac7c2890e662db6c7a02c))
* **share:** simplify share UX to unified entry with lightweight transparent modal ([f627ec7](https://github.com/nolotus/bun-nolo/commit/f627ec7b70f912e33070deec27f4199460d46357))
* **tui:** polish markdown typography and breathing in terminal assistant output ([8985b85](https://github.com/nolotus/bun-nolo/commit/8985b855a622b31a7c4e9cbb598fcf764b7a49f9))
* **tui:** sharpen live feedback, turn summary, and throttle-like wheel scrolling ([dfe2a9e](https://github.com/nolotus/bun-nolo/commit/dfe2a9e930424113b760bb7bc085e4291dad4592))

### Bug Fixes

* **i18n:** add missing zh-Hant and ja share dialog keys ([1121891](https://github.com/nolotus/bun-nolo/commit/112189199a973881ca05d340b3e0c77fa8e46dfc))


## 0.124.0-alpha.1

## 0.124.0-alpha.1 (2026-09-29)

### Features

* **agent:** add OpenRouter metered API template to create page ([bca3f78](https://github.com/nolotus/bun-nolo/commit/bca3f7875f0d69fbe9efa11d573bffccef4db2de))
* **chat:** add copy button and mermaid auto-preview to message code blocks ([1ec3b4d](https://github.com/nolotus/bun-nolo/commit/1ec3b4d69bfb26f88a301f2edb7ccd8c87d4fba6))

### Bug Fixes

* **i18n:** 补齐首页小组件及全站缺失语言键消除中英文混排 ([fc60933](https://github.com/nolotus/bun-nolo/commit/fc60933f6082418a2fce103779241b0c78867179))


## 0.123.0-alpha.2

## 0.123.0-alpha.2 (2026-09-29)

### Bug Fixes

* **ai:** preserve legacy content-only docs in [@mention](https://github.com/mention) reference injection ([8d7d4a2](https://github.com/nolotus/bun-nolo/commit/8d7d4a2880960012eaf82a401a6de788059e0157)), closes [#74](https://github.com/nolotus/bun-nolo/issues/74)


## 0.123.0-alpha.1

## 0.123.0-alpha.1 (2026-09-29)

### Features

* **agent:** add OpenRouter metered API template to create page ([50153dc](https://github.com/nolotus/bun-nolo/commit/50153dca7574bf4290d263817d5fe09dc18a2d8a))
* **agent:** support exact OpenRouter reasoning effort mapping and fix missing key on web proxy ([5f54851](https://github.com/nolotus/bun-nolo/commit/5f54851a245f3531bb3b9f16365d8f11b455b537))


## 0.122.0-alpha.2

## 0.122.0-alpha.2 (2026-09-29)

### Bug Fixes

* **ai:** preserve legacy document content in read tools ([e234e64](https://github.com/nolotus/bun-nolo/commit/e234e64369365422247106771e988d2bd4e7c5d5))
* **ai:** share document read compatibility resolver ([442728f](https://github.com/nolotus/bun-nolo/commit/442728f5703877df8e139cb1b4f1a18bd677cf0f))


## 0.122.0-alpha.1

## 0.122.0-alpha.1 (2026-09-29)

### Features

* **agent:** add reset-aware economics selection guidance ([f146ead](https://github.com/nolotus/bun-nolo/commit/f146ead78cd5477a2c59a23130efbfeb4d462430)), closes [#75](https://github.com/nolotus/bun-nolo/issues/75) [#75](https://github.com/nolotus/bun-nolo/issues/75)


## 0.121.0-alpha.2

## 0.121.0-alpha.2 (2026-09-29)

### Bug Fixes

* **cli:** guard TUI alt-screen during subprocess handoff, route self-update output through renderer sink ([ac54653](https://github.com/nolotus/bun-nolo/commit/ac5465387bf770c384fb3da06eea6e6a345ea019))


## 0.121.0-alpha.1

## 0.121.0-alpha.1 (2026-09-29)

### Features

* **cli:** TUI diagnostics pipeline — console bridge, structured sinks, single-line error normalization ([22ba692](https://github.com/nolotus/bun-nolo/commit/22ba69206e305e71a2eaa5189e9b1ec710def206))
* **connector:** point users to Chrome/Firefox connector install when offline ([b6ec213](https://github.com/nolotus/bun-nolo/commit/b6ec213c7175bdc6e4f48a57625af58351505515))


## 0.120.0-alpha.1

## 0.120.0-alpha.1 (2026-09-29)

### Features

* **desktop:** add Firefox connector download entry on /downloads ([4c3603d](https://github.com/nolotus/bun-nolo/commit/4c3603dafeef60b059a7ab1f617d4daeefbecf7b))
* **desktop:** trim linux bundle payload and fail-closed trim guards ([1688d17](https://github.com/nolotus/bun-nolo/commit/1688d17a880e5e3f5afdc62c7e5b88875520533f))


## 0.119.0-alpha.2

## 0.119.0-alpha.2 (2026-09-28)

### Bug Fixes

* **cli:** derive credential group for custom API agents to unblock parallel fanout ([4b81147](https://github.com/nolotus/bun-nolo/commit/4b81147ea54e782d68d58ae5d833c0fd2eb4d63e))


## 0.119.0-alpha.1

## 0.119.0-alpha.1 (2026-09-28)

### Features

* **i18n:** rewrite open-and-auditable section as privacy-first plain copy ([4ad88cc](https://github.com/nolotus/bun-nolo/commit/4ad88cc52fef34ce472e434bb8d119e7f70e3e59))
* **ui:** switch light theme primary to sunny azure [#006](https://github.com/nolotus/bun-nolo/issues/006)EDC ([1a7c01a](https://github.com/nolotus/bun-nolo/commit/1a7c01add43740a155c635ae4693d36eec82f3c3)), closes [#006EDC](https://github.com/nolotus/bun-nolo/issues/006EDC)


## 0.118.0-alpha.1

## 0.118.0-alpha.1 (2026-09-28)

### Features

* **ui:** switch light theme primary color to ocean blue ([adcf03e](https://github.com/nolotus/bun-nolo/commit/adcf03e1c0aea68bb4350e87825fdc9da8652cbc))


## 0.117.0-alpha.2

## 0.117.0-alpha.2 (2026-09-28)

### Bug Fixes

* **ui:** keep stylex classes on SearchInput clear button hook ([a264a0b](https://github.com/nolotus/bun-nolo/commit/a264a0b71a3077a989568ff3c0b552226403b6f1))


## 0.117.0-alpha.1

## 0.117.0-alpha.1 (2026-09-28)

### Features

* **ui:** polish homepage, pricing, downloads, community and quick-chat visuals ([d3d85fd](https://github.com/nolotus/bun-nolo/commit/d3d85fd6e54f5949920c4d749541bf4092476781))


## 0.116.0-alpha.2

## 0.116.0-alpha.2 (2026-09-27)

### Bug Fixes

* **redux:** drop three post-freeze boundary violations (recharge hook, retry thunk, table peel) ([723912c](https://github.com/nolotus/bun-nolo/commit/723912c798264619d2f6ec3891835406b1574752))
* **server:** converge same-name app deploys, restore desktop dev orchestrator, harden broker timeout ([f01c37a](https://github.com/nolotus/bun-nolo/commit/f01c37ab29eb393a796d3be257bdd9e8f30184c4))


## 0.116.0-alpha.1

## 0.116.0-alpha.1 (2026-09-27)

### Features

* **agent-runtime:** add OAuth credential account-scoping slice 1 (protocol + pure store) ([b4e30c3](https://github.com/nolotus/bun-nolo/commit/b4e30c3795e89205d4b86d7a489f88f61eb5c3d9))
* **agent-runtime:** add shell task lifecycle contract, reliable background execShell, and launchProcess output capture ([8a75f94](https://github.com/nolotus/bun-nolo/commit/8a75f94ea099a6fc49aec4d682d1a042e19559c1))

### Bug Fixes

* **chat:** surface context-overflow failures with bounded compaction and recovery actions ([4e25d1f](https://github.com/nolotus/bun-nolo/commit/4e25d1fa0b281cd9d5d0610744350232cb565059))


## 0.115.0-alpha.1

## 0.115.0-alpha.1 (2026-09-26)

### Features

* **tui:** add visual hierarchy for tool activity ([d7903fa](https://github.com/nolotus/bun-nolo/commit/d7903fa693f75c1f6e98fb254c83553a07aa9f41))

### Bug Fixes

* **tui:** keep tool hierarchy locale-independent and stream-parity exact ([1d41138](https://github.com/nolotus/bun-nolo/commit/1d4113819007d41f6db10567b71857bbe3048256))
* **tui:** scope activity styling to real tool rows ([748d7b8](https://github.com/nolotus/bun-nolo/commit/748d7b8ae207286a6174e2d9c1f84ef8b64f99fd))


## 0.114.0-alpha.1

## 0.114.0-alpha.1 (2026-09-26)

### Features

* **agent-runtime:** inject delete-safety red line at the top of every system prompt ([57589d2](https://github.com/nolotus/bun-nolo/commit/57589d250e5e8ec52355fe7dba929bf88f7b7de5))


## 0.113.0-alpha.1

## 0.113.0-alpha.1 (2026-09-26)

### Features

* **chat:** add five more view transition patterns and harden wave-1 leftovers ([9ccc240](https://github.com/nolotus/bun-nolo/commit/9ccc240d31b621ee8a9dc52edee7f9a6d343a664))


## 0.112.0-alpha.2

## 0.112.0-alpha.2 (2026-09-26)

### Bug Fixes

* **tui:** keep blank-line narration transient until next event ([1761ae8](https://github.com/nolotus/bun-nolo/commit/1761ae8530dd9951f30e3064c9f208c31155176e))


## 0.112.0-alpha.1

## 0.112.0-alpha.1 (2026-09-26)

### Features

* **chat:** add view transition morph patterns for dialog nav, tabs and sidebar lists ([394c078](https://github.com/nolotus/bun-nolo/commit/394c07885b0c52224b5d0584579f64dbf004b795))


## 0.111.0-alpha.1

## 0.111.0-alpha.1 (2026-09-26)

### Features

* **agent:** support query filter in listAgents and allow credential concurrency ([b7d9999](https://github.com/nolotus/bun-nolo/commit/b7d9999110316b93eee828c28127e9f4df4c38f9))


## 0.110.0-alpha.1

## 0.110.0-alpha.1 (2026-09-26)

### Features

* **tui:** reduce transcript noise and sharpen activity hierarchy ([17667b0](https://github.com/nolotus/bun-nolo/commit/17667b00f1c99d06d161cadd8c092cf6f70f6e70))

### Bug Fixes

* **tui:** separate abort from failure and stop leaking generated identities ([2a1092d](https://github.com/nolotus/bun-nolo/commit/2a1092d1b3be099a2895929b365d1b8f15f50470))


## 0.109.0-alpha.3

## 0.109.0-alpha.3 (2026-09-26)

### Bug Fixes

* **agent:** write back email automation run terminal state to the automation record ([b5bca63](https://github.com/nolotus/bun-nolo/commit/b5bca63403140958005298a186d9d0217fe36945))


## 0.109.0-alpha.2

## 0.109.0-alpha.2 (2026-09-26)

### Bug Fixes

* **agent:** write back email-automation run state and tag its run dialogs ([4fb8cd4](https://github.com/nolotus/bun-nolo/commit/4fb8cd46c664ca0313aa469044280b18ab22cc29))


## 0.109.0-alpha.1

## 0.109.0-alpha.1 (2026-09-26)

### Features

* **agent:** email automation acceptAll filters, update/delete tools, and web management ([dc813b8](https://github.com/nolotus/bun-nolo/commit/dc813b82bf71b6ae1efcc6a27feb1fcf49181e23))


## 0.108.0-alpha.2

## 0.108.0-alpha.2 (2026-09-26)

### Bug Fixes

* **cli:** guide users through the Google one-time verification instead of a dead end ([d5dd2bb](https://github.com/nolotus/bun-nolo/commit/d5dd2bbf93324ee89821efd88c35296a4e868971))


## 0.108.0-alpha.1

## 0.108.0-alpha.1 (2026-09-26)

### Features

* **i18n:** 语言包加固——lint 漏检口修复、繁/日缺键补全 ([9bb17b9](https://github.com/nolotus/bun-nolo/commit/9bb17b9cdd09251585abd88e5d419b54b6a5e98f))

### Bug Fixes

* **web:** 广场卡片价格字号移动端不随 compact 密度缩到 11px ([b800394](https://github.com/nolotus/bun-nolo/commit/b800394d9121fe116c81444606878549b6571a6f))


## 0.107.0-alpha.4

## 0.107.0-alpha.4 (2026-09-26)

### Bug Fixes

* **cli:** keep upstream error.details in antigravity failure message so the Google validation link reaches the TUI ([f09021b](https://github.com/nolotus/bun-nolo/commit/f09021b7dfb8944e64b03ecd148c761297c991f8))


## 0.107.0-alpha.3

## 0.107.0-alpha.3 (2026-09-26)

### Bug Fixes

* **ai:** 广场卡片价格标签标点收敛进 locale，消除中英标点混排 ([8371a1c](https://github.com/nolotus/bun-nolo/commit/8371a1cf0b5528d07302fe084ebaabafafd026b7))
* **web:** 可读性字号 token 化与断点收敛 ([9546623](https://github.com/nolotus/bun-nolo/commit/954662330f7dfc8025c6931459f9502a639363b7))


## 0.107.0-alpha.2

## 0.107.0-alpha.2 (2026-09-26)

### Bug Fixes

* **web:** 修复移动端可访问性与显示问题 ([d6f1e20](https://github.com/nolotus/bun-nolo/commit/d6f1e203a6e690d0f90ac61a1d6fff670d26fd56))
* **web:** 统一品牌口号并修复多语言文案缺陷 ([8656104](https://github.com/nolotus/bun-nolo/commit/8656104f34178ea731424d4a49eec5cbdf3e28c1))


## 0.107.0-alpha.1

## 0.107.0-alpha.1 (2026-09-26)

### Features

* **email:** rebuild attachment ingress on latest alpha ([3a71cb9](https://github.com/nolotus/bun-nolo/commit/3a71cb9ba53e98c622dd75824d66b8dab3c24a60))

### Bug Fixes

* **automation:** require at least one email filter in schema ([b9b12d0](https://github.com/nolotus/bun-nolo/commit/b9b12d0bdf0b73feaa1ceba38ea6b6fec849e24c))
* **email:** tombstone saved attachments on partial persist failure ([79cbbda](https://github.com/nolotus/bun-nolo/commit/79cbbdac78fe691d6a65bb0141010fba92ea75b5))
* **server:** run email_read/email_search and dispatch types in agent mode ([203cf03](https://github.com/nolotus/bun-nolo/commit/203cf03ebb1b94c3662524d3eca1d9969844fbc0))


## 0.106.0-alpha.1

## 0.106.0-alpha.1 (2026-09-26)

### Features

* **home:** add compact FAQ and mobile audit hierarchy ([683f46b](https://github.com/nolotus/bun-nolo/commit/683f46b6fdb19c613566985a28bd677740f31ca5))
* **home:** add compact FAQ and receipt copy ([41f01d4](https://github.com/nolotus/bun-nolo/commit/41f01d460143c7df9a526c7d94fce8bed5e806e1))
* **home:** add outcome-first landing hero copy ([4e1b123](https://github.com/nolotus/bun-nolo/commit/4e1b123de1132f731d8c5c6974b1577e5baac457))
* **home:** add single-ai comparison copy ([a909496](https://github.com/nolotus/bun-nolo/commit/a9094966bbcd9c3c5391ee77e9b90cd095842603))
* **home:** add visual single-ai comparison ([717808a](https://github.com/nolotus/bun-nolo/commit/717808a3c9e1ef9256ec93ccc57fe5eb9f0af773))
* **home:** align hero CTA with task outcome ([7edf4d2](https://github.com/nolotus/bun-nolo/commit/7edf4d2e6a8e55429d9ddb4410949bcc3918a950))
* **home:** compact FAQ and audit proof on mobile ([7834d73](https://github.com/nolotus/bun-nolo/commit/7834d739078a09d426fff955c9291842035a562c))
* **home:** make landing hero outcome-first ([bcbb4c3](https://github.com/nolotus/bun-nolo/commit/bcbb4c3c1e29755596555d26f2a289e1f45dcca4))
* **home:** register landing hero locale ([b5a2b15](https://github.com/nolotus/bun-nolo/commit/b5a2b15b52d07b4a065fd62c48232c1277471b30))
* **home:** shape comparison and outcome sections ([d71a2dd](https://github.com/nolotus/bun-nolo/commit/d71a2dd65a1767055f6c7d7fb3c18ee7aba0b2ba))
* **home:** style task receipt and compact home narrative ([2e1bce1](https://github.com/nolotus/bun-nolo/commit/2e1bce1f555143a7bb158f952fd4aed27860c1ba))
* **home:** wire story styles and task evidence receipt ([daa9b15](https://github.com/nolotus/bun-nolo/commit/daa9b154d5d16c6b2a2ba360f3838208e86cb04b))

### Bug Fixes

* **home:** avoid overstating automatic model routing ([1ed9fc2](https://github.com/nolotus/bun-nolo/commit/1ed9fc29e9e39053a8b58a0f6af9fce0dc5f3926))
* **home:** compress mobile landing layout ([b73927f](https://github.com/nolotus/bun-nolo/commit/b73927fdc6fb9a9b6f0e1f64f76e720e1785e3e5))
* **home:** hide source link reliably on mobile ([efaee97](https://github.com/nolotus/bun-nolo/commit/efaee971045aeb492a060af111079274ca27f574))
* **home:** keep mobile audit source link hidden under StyleX ([28067b6](https://github.com/nolotus/bun-nolo/commit/28067b63582fc1193f45a802eb5c73f25108cca7))
* **home:** make mobile landing outcome-first ([aceeb43](https://github.com/nolotus/bun-nolo/commit/aceeb433ab2d680af19911681a8abd0ebb516ae9))
* **home:** override mobile audit source link display ([755358c](https://github.com/nolotus/bun-nolo/commit/755358ccfb010fe2b677adc2522ec0f055afd916))
* **home:** remove technical kicker from mobile hero ([3f34ede](https://github.com/nolotus/bun-nolo/commit/3f34ede888bcdc78ba7fd77c4716b58202ef5cb4))


## 0.105.0-alpha.3

## 0.105.0-alpha.3 (2026-09-25)

### Bug Fixes

* **cli:** include the in-flight turn when /links reads the transcript ([9aded37](https://github.com/nolotus/bun-nolo/commit/9aded37765a8c85f4c96df60e05a99d18e2a7b06))


## 0.105.0-alpha.2

## 0.105.0-alpha.2 (2026-09-25)

### Bug Fixes

* **cli:** forward the transcript to /links on both paths ([5ac3712](https://github.com/nolotus/bun-nolo/commit/5ac371222b7d21b84179048928ce4666a531e8b9))


## 0.105.0-alpha.1

## 0.105.0-alpha.1 (2026-09-25)

### Features

* **evolution:** add Deep Review evidence loader and agent v0 with claim release ([ef265c9](https://github.com/nolotus/bun-nolo/commit/ef265c996f75161fe6742f69f766614a8427cced))


## 0.104.0-alpha.2

## 0.104.0-alpha.2 (2026-09-25)

### Bug Fixes

* **agent-runtime:** add pre-dispatch tool argument gate for local tool surface ([24d9131](https://github.com/nolotus/bun-nolo/commit/24d913149d30e07d30119ea2de5181c67e85ee6f))
* **agent-runtime:** switch Gemini functionCallingConfig from VALIDATED to AUTO ([1c1a2ad](https://github.com/nolotus/bun-nolo/commit/1c1a2ad6cf63aad440c77eeef9e3828c52aa7f63))
* **chat:** prefer process-task label over opaque taskId in status line ([dde746e](https://github.com/nolotus/bun-nolo/commit/dde746e2a8abe0a5a193f129e7e690589a08827d))


## 0.104.0-alpha.1

## 0.104.0-alpha.1 (2026-09-25)

### Features

* **cli:** make TUI links clickable via OSC 8 with plain-text fallbacks ([dd52ed2](https://github.com/nolotus/bun-nolo/commit/dd52ed2fda79664c4065ac02397a51f3d53506e3))

### Bug Fixes

* **cli:** surface Google account-verification link in local run auth failures ([2d8383d](https://github.com/nolotus/bun-nolo/commit/2d8383d84d9e4db7651a4145f92a1315337fccf3))
* **cli:** surface quota in TUI agent catalog/picker and drop husk-only summaries ([77f872f](https://github.com/nolotus/bun-nolo/commit/77f872f7561a6612848b9b3e3e087a7bd68bba51))
* **core:** normalize validation URLs and keep auth Detail on one line ([610a14a](https://github.com/nolotus/bun-nolo/commit/610a14a65887b3b59c8cf15d3e03ba4ffd53f854))


## 0.103.0-alpha.2

## 0.103.0-alpha.2 (2026-09-25)

### Bug Fixes

* **desktop:** use native window decoration on Linux for reliable resize and maximize ([a050c30](https://github.com/nolotus/bun-nolo/commit/a050c303ba47dc133a045e4e9e28f4c62adf855f))


## 0.103.0-alpha.1

## 0.103.0-alpha.1 (2026-09-25)

### Features

* **ai:** support multi-window agent quota snapshot and CLI list display ([51bceb2](https://github.com/nolotus/bun-nolo/commit/51bceb28164e6d1bf0b25ca311ad9d38b1d65746))
* **ui:** surface agent quota snapshot on web/desktop agent cards and RN agent views ([b42a821](https://github.com/nolotus/bun-nolo/commit/b42a821d8ac7b9d0e4ceda8432364ab2cf6fe947))


## 0.102.0-alpha.1

## 0.102.0-alpha.1 (2026-09-24)

### Features

* **payments:** support partial refunds with proportional clawback and refund quotes ([0cbcf8e](https://github.com/nolotus/bun-nolo/commit/0cbcf8e943fee0cd5e1d3d4596a4876dede11e77))


## 0.101.0-alpha.1

## 0.101.0-alpha.1 (2026-09-24)

### Features

* **admin:** group the life sidebar, add breadcrumbs and localize the admin area ([2dac7f4](https://github.com/nolotus/bun-nolo/commit/2dac7f4b36af8fa7b0a92c88d1fa5dfbd7abea87))
* **recharge:** disclose the refund policy on the checkout page ([2e820bb](https://github.com/nolotus/bun-nolo/commit/2e820bb5093a188c776170ae3a59ad9c6e5be0a0))


## 0.100.0-alpha.1

## 0.100.0-alpha.1 (2026-09-24)

### Features

* **recharge:** preset tiers from pricing entries and guard expired checkout sessions ([50b6dc7](https://github.com/nolotus/bun-nolo/commit/50b6dc72ea415534c6a4c17827e7158ce5788cd0))


## 0.99.0-alpha.1

## 0.99.0-alpha.1 (2026-09-24)

### Features

* **recharge:** make the recharge flow stateful, recoverable and global ([c83b1a8](https://github.com/nolotus/bun-nolo/commit/c83b1a8ec8faa717361861d5fabd507a3b26e319))


## 0.98.0-alpha.4

## 0.98.0-alpha.4 (2026-09-24)

### Bug Fixes

* **cli:** repair drifted agent-store writes, dist inlining and stale test contracts ([68ae5cf](https://github.com/nolotus/bun-nolo/commit/68ae5cffaa15cd5d32eb354397041bb60c8053e2))
* **recharge:** rename transfer channel to Manual payment and stop preferring it ([dc03504](https://github.com/nolotus/bun-nolo/commit/dc0350486cacbd93aa816a55b62546b5c739141b))


## 0.98.0-alpha.3

## 0.98.0-alpha.3 (2026-09-24)

### Bug Fixes

* **cli:** bound terminateRunProcess waits by iteration count ([b29fc5c](https://github.com/nolotus/bun-nolo/commit/b29fc5c34e16de77aafb608167b53ac805be13b5))
* **recharge:** render online payment entries and fix i18n key prefixes ([5fc298a](https://github.com/nolotus/bun-nolo/commit/5fc298aeeb01836a61da14adb8e86ec462d47a76))


## 0.98.0-alpha.2

## 0.98.0-alpha.2 (2026-09-24)

### Bug Fixes

* **agent-runtime:** cap waitForRunTerminal iterations when worker timers degrade ([8185a08](https://github.com/nolotus/bun-nolo/commit/8185a08f07c1111ab96f247be5268b13b33e9c56))
* **ai:** clamp the post-compression retention below the trigger line ([4976860](https://github.com/nolotus/bun-nolo/commit/49768605d20bb83184601fac72b1913a57b05450))


## 0.98.0-alpha.1

## 0.98.0-alpha.1 (2026-09-24)

### Features

* **payments:** support dual-channel Waffo checkout (USD card + CNY WeChat) ([03f2712](https://github.com/nolotus/bun-nolo/commit/03f27126daf8de95e3c16e87dfa01a5660bef9d8)), closes [PKCS#8](https://github.com/nolotus/PKCS/issues/8) [PKCS#1](https://github.com/nolotus/PKCS/issues/1)


## 0.97.0-alpha.2

## 0.97.0-alpha.2 (2026-09-24)

### Bug Fixes

* **agent-runtime:** run the in-loop compaction decision every round and bound the first turn ([1ccaeae](https://github.com/nolotus/bun-nolo/commit/1ccaeaed2fece7b1c4d605a09924e3f129f39095))
* **agent-runtime:** stop waitForRunTerminal from spinning when sleep resolves synchronously ([2a16985](https://github.com/nolotus/bun-nolo/commit/2a169851076f60e4093bc7e0427c7ab60bc55e5d))


## 0.97.0-alpha.1

## 0.97.0-alpha.1 (2026-09-24)

### Features

* **agent:** harden the dispatch discipline with guards, failure classes and latching ([6544163](https://github.com/nolotus/bun-nolo/commit/65441636189cb9a253282a280e4b7e688b79b868))

### Bug Fixes

* **ai:** fix circular-payload serialization cost and refresh stale pricing assertions ([6735c5c](https://github.com/nolotus/bun-nolo/commit/6735c5c40a9a014222e8918b9773e6cd868a0b49))


## 0.96.0-alpha.1

## 0.96.0-alpha.1 (2026-09-24)

### Features

* **security:** add AIGC output moderation, blocklist and audit retention ([a554683](https://github.com/nolotus/bun-nolo/commit/a5546839906e892eed45e1986daf26f4ed34948f))


## 0.95.0-alpha.6

## 0.95.0-alpha.6 (2026-09-24)

### Bug Fixes

* **ai:** guard reset-time parsing against trace-id noise; review followups ([c0d20a4](https://github.com/nolotus/bun-nolo/commit/c0d20a49825f9873cc10c92b4c99d493dbffa5b0))


## 0.95.0-alpha.5

## 0.95.0-alpha.5 (2026-09-24)

### Bug Fixes

* **agent:** close availability wiring for gemini-native and cursor transports ([0cd6d2d](https://github.com/nolotus/bun-nolo/commit/0cd6d2d034268e58271f2d6fa43d9f5162a27f8a))


## 0.95.0-alpha.4

## 0.95.0-alpha.4 (2026-09-24)

### Bug Fixes

* **cli:** clear local credential cooldown after successful HTTP dispatch ([ca74be8](https://github.com/nolotus/bun-nolo/commit/ca74be869d02d7ae0dc834a38c563e7e210fd055))


## 0.95.0-alpha.3

## 0.95.0-alpha.3 (2026-09-24)

### Bug Fixes

* **devin:** sync the credential cooldown with transport outcomes ([adfdf4c](https://github.com/nolotus/bun-nolo/commit/adfdf4ce915a793da6df73e8dcd3e92c22ae9750))


## 0.95.0-alpha.2

## 0.95.0-alpha.2 (2026-09-24)

### Bug Fixes

* **scripts:** repair three operator-tooling papercuts that misled debugging ([0da1f2e](https://github.com/nolotus/bun-nolo/commit/0da1f2ef56aae4502550ee03e98b8d39874c81f7))


## 0.95.0-alpha.1

## 0.95.0-alpha.1 (2026-09-24)

### Features

* **home:** reposition brand landing around subscriptions + APIs as one workspace ([043e3cf](https://github.com/nolotus/bun-nolo/commit/043e3cfda03ae2ccb426b8291616f5dd7f25392b))


## 0.94.0-alpha.1

## 0.94.0-alpha.1 (2026-09-24)

### Features

* **agent:** make catalog+seed the single truth for platform agent presets ([e6ba2c6](https://github.com/nolotus/bun-nolo/commit/e6ba2c65e0dfe3b1e0ab4c715ffb576da7e4158c))


## 0.93.0-alpha.1

## 0.93.0-alpha.1 (2026-09-24)

### Features

* **llm:** add Artificial Analysis snapshot to modelAbility ([6fb5234](https://github.com/nolotus/bun-nolo/commit/6fb52346c5500af4267eddbbb49efe3b8c36145d))
* **llm:** add long_context and science quality domains from AA ([fee9312](https://github.com/nolotus/bun-nolo/commit/fee931236eb7560e7424d3a47b5124d9d2c35613))


## 0.92.0-alpha.1

## 0.92.0-alpha.1 (2026-09-24)

### Features

* **agent:** refresh Claude catalog on DeepInfra and close the orphan-record hole ([96863d5](https://github.com/nolotus/bun-nolo/commit/96863d53205e6b73d82868ceeb2d0978c5b6924f))
* **chrome:** add file upload capability to the Chrome connector ([c63bd3a](https://github.com/nolotus/bun-nolo/commit/c63bd3ab3ff3e2e07ee26e1fbe47d8a7f72f2397))
* **server:** add dev-only cross-dialog full-text search endpoint ([017132a](https://github.com/nolotus/bun-nolo/commit/017132ad173188b53d264ece7d94b1a6e88567b5))

### Bug Fixes

* **chat:** land desktop dialog-remediation leftovers ([586c72d](https://github.com/nolotus/bun-nolo/commit/586c72db077dc4bd3fc967c5d51cb0a8dc014a00))


## 0.91.0-alpha.1

## 0.91.0-alpha.1 (2026-09-24)

### Features

* **agent:** converge platform agent lifecycle onto stable ids and the nolo provider ([d1946eb](https://github.com/nolotus/bun-nolo/commit/d1946eba4841ffd27b144ee205d08833dc2b237f))

### Bug Fixes

* **billing:** correct three platform pricing defects found by official-price audit ([b399e93](https://github.com/nolotus/bun-nolo/commit/b399e9390226427699efa48af2883a9423ea2030))


## 0.90.0-alpha.1

## 0.90.0-alpha.1 (2026-09-24)

### Features

* **agent-runtime:** add execution observation collector ([3697221](https://github.com/nolotus/bun-nolo/commit/3697221e11fa19debc0a178a0e37f2ed997602cf))
* **agent:** add cognitive delegation value policy ([51fcb59](https://github.com/nolotus/bun-nolo/commit/51fcb5936be4cbeab7008b7a81397752288a90ae))
* **agent:** add shared human-centered working philosophy ([7bf20f8](https://github.com/nolotus/bun-nolo/commit/7bf20f87250bfb88d00737b90e82ec179f3a5066))
* **agent:** support platform-hosted MiMo models and switch builtin dialog LLM ([8438721](https://github.com/nolotus/bun-nolo/commit/8438721398668321a67d11090552371f150bc73c))
* **app:** surface cost routing on the landing page and localize the OG card ([09c0207](https://github.com/nolotus/bun-nolo/commit/09c0207d8d3cf8cfa8fffb2b43888791bd1fa82e))
* **cli:** ask once on login whether to sync OAuth credential, remember per provider ([b67e71e](https://github.com/nolotus/bun-nolo/commit/b67e71e982166674faf75966184430f8dd9afeb1))
* **evolution:** add all-run baseline sink ([59660d5](https://github.com/nolotus/bun-nolo/commit/59660d5a63a3b55bcf913b6b8bfbfc510b5c9c6f))
* **evolution:** add all-run baseline writer ([5f6bef1](https://github.com/nolotus/bun-nolo/commit/5f6bef1bf996a52789560b178f676283d26341da))
* **evolution:** add bounded historical baseline reader + resolver ([6896cd8](https://github.com/nolotus/bun-nolo/commit/6896cd8f2d00b425109fa1a01850ba8e63756853))
* **evolution:** add bounded investigation queue + claim/complete lifecycle ([e02794a](https://github.com/nolotus/bun-nolo/commit/e02794aaac40dfa7c6fd166b8361fe902191661f))
* **evolution:** add candidate writer ([bacf33c](https://github.com/nolotus/bun-nolo/commit/bacf33c0410a91026aa7931870ce125770f0ba84))
* **evolution:** add case writer ([bd1ab6b](https://github.com/nolotus/bun-nolo/commit/bd1ab6b0f23fe5e2efe07bdbb4581a611f7cfead))
* **evolution:** add compact all-run baseline record ([5cdea5f](https://github.com/nolotus/bun-nolo/commit/5cdea5ffaea5a17bf120e3eaa37960684220edae))
* **evolution:** add compact candidate record ([ed77cc9](https://github.com/nolotus/bun-nolo/commit/ed77cc90b0922b2478449908380a4a13309686b8))
* **evolution:** add deterministic comparable run baseline ([7a48ad8](https://github.com/nolotus/bun-nolo/commit/7a48ad87af64952e236eb6a33a77272df8db4885))
* **evolution:** add ephemeral case materialization ([fb674ef](https://github.com/nolotus/bun-nolo/commit/fb674efbbc6c245306b73ea9594e484e43df46e3))
* **evolution:** add host-provided Jev configuration ([738f495](https://github.com/nolotus/bun-nolo/commit/738f495b2f416ff3ee80202300ba96535279b817))
* **evolution:** add interesting candidate sink ([44c1ae0](https://github.com/nolotus/bun-nolo/commit/44c1ae0786e02205079e76b04f16b479b1104396))
* **evolution:** add Jev triage decision adapter ([f3b8edc](https://github.com/nolotus/bun-nolo/commit/f3b8edc2ce0714ced02e387f6f589dde4ac0c5d4))
* **evolution:** add minimal case record ([1d6e0c2](https://github.com/nolotus/bun-nolo/commit/1d6e0c2b149834e3ec68c0ac8bd63af815b300b2))
* **evolution:** add run snapshot and signal contracts ([3340424](https://github.com/nolotus/bun-nolo/commit/33404245a737c6281f542af1e3613ff2fb1984b6))
* **evolution:** add runtime-neutral completion seam ([a9142f9](https://github.com/nolotus/bun-nolo/commit/a9142f9d0023f968a8a3cf6bc94ef081c8eb03fe))
* **evolution:** add structural trajectory projection ([7bfbff9](https://github.com/nolotus/bun-nolo/commit/7bfbff9781962c7eacf52b8229cfef134cc1698d))
* **evolution:** add transition-based first divergence ([e401079](https://github.com/nolotus/bun-nolo/commit/e4010792bc2fa73b1991ec7a7628039e8862778e))
* **evolution:** add triage decision contracts ([f8af647](https://github.com/nolotus/bun-nolo/commit/f8af6470f2022284f18d6afc6d6c73e3b737f196))
* **evolution:** add triage policy gate ([49a69f2](https://github.com/nolotus/bun-nolo/commit/49a69f273d134baf00e581f20db5f9888e93fe8f))
* **evolution:** derive snapshots from runtime observations ([af32b63](https://github.com/nolotus/bun-nolo/commit/af32b631d35ad4ece1998ceaef1679a3b38555cc))
* **evolution:** detect deterministic run signals ([1e68fda](https://github.com/nolotus/bun-nolo/commit/1e68fda21721490a335e5804ff9efdfb6a97c0a8))
* **evolution:** export all-run baseline pipeline ([ebf98f0](https://github.com/nolotus/bun-nolo/commit/ebf98f085465807aeb4bfae1a97e879365f21979))
* **evolution:** export candidate pipeline ([4ff86bd](https://github.com/nolotus/bun-nolo/commit/4ff86bded684b10e44e916103010f4ae3c7a2773))
* **evolution:** export case materialization ([b97b503](https://github.com/nolotus/bun-nolo/commit/b97b503149101e2b8f3c52ba9431bc5ea0db416e))
* **evolution:** export case pipeline ([b9b665b](https://github.com/nolotus/bun-nolo/commit/b9b665ba32a28351072aa80695baf039367f441b))
* **evolution:** export comparable runs ([de5d466](https://github.com/nolotus/bun-nolo/commit/de5d466409def8f8e6f2a682202783033a03ab10))
* **evolution:** export completion analysis seam ([087c543](https://github.com/nolotus/bun-nolo/commit/087c54318276ed952fa0d2f1f0d9f21a5f3d66d7))
* **evolution:** export decision layer ([b73ae9f](https://github.com/nolotus/bun-nolo/commit/b73ae9f75ba700ddfc1013fc4e952bff31d624de))
* **evolution:** export decision layer ([876f578](https://github.com/nolotus/bun-nolo/commit/876f578ea885a6de9d0c231b746f20f1462cca8e))
* **evolution:** export observation primitives ([d334f62](https://github.com/nolotus/bun-nolo/commit/d334f62f1a4449ffd560974855c69c905a1892d7))
* **evolution:** export trajectory divergence primitives ([8ef91ee](https://github.com/nolotus/bun-nolo/commit/8ef91ee2ea644c4a1054fa8898b0175fbc806bcb))
* **evolution:** harden tool identity and triage evidence ([ab308e1](https://github.com/nolotus/bun-nolo/commit/ab308e1ed593bd5e44161ed0f4e6b7006c907efd))
* **evolution:** merge observation, triage, and investigation queue into alpha ([0914bc5](https://github.com/nolotus/bun-nolo/commit/0914bc5285cef4510d1ed8253e49bf10283b60e8))
* **evolution:** persist compact interesting candidates ([dff36c2](https://github.com/nolotus/bun-nolo/commit/dff36c2a7a16419e45ebc6f135ae7188a5c5db83))
* **home:** add human-centered Nolo brand landing ([b929f33](https://github.com/nolotus/bun-nolo/commit/b929f33f0990939485787717b65e424261423fc4))
* **home:** end the homepage on human agency after open proof ([a15694e](https://github.com/nolotus/bun-nolo/commit/a15694eb70295df6d87239632fce76afba53e47d)), closes [#64](https://github.com/nolotus/bun-nolo/issues/64)
* **home:** lead with Nolo human-centered brand story ([9478816](https://github.com/nolotus/bun-nolo/commit/9478816e8743bc3315bd478d7862059434ae0465))
* **home:** put product proof directly under brand hero ([2584353](https://github.com/nolotus/bun-nolo/commit/2584353c88fc7aa1610f08aa14a33488a97282a7)), closes [#64](https://github.com/nolotus/bun-nolo/issues/64)
* **memory:** add best-effort vNext lazy promotion ([8e25b2f](https://github.com/nolotus/bun-nolo/commit/8e25b2f1be125f9f14c189b6989d6d001dc6f2e5))
* **memory:** add best-effort vNext lazy promotion ([e1671a8](https://github.com/nolotus/bun-nolo/commit/e1671a8d9beec0c0929206a06ec92a5ad3d46550))
* **pricing:** expand FAQ, add tier bestFor tags and header trust badges ([e23bf06](https://github.com/nolotus/bun-nolo/commit/e23bf06484dde5da5f67dd60eb09865706299a84))
* **providers:** add Opus 5.5 and GPT-6 Sol/Luna selectors to devin-oauth catalog ([5f81a48](https://github.com/nolotus/bun-nolo/commit/5f81a483460593655df1ecf7051bafeafbfb27b9))
* **render:** rebuild the site footer as a layered riverbank camping scene ([1e4e648](https://github.com/nolotus/bun-nolo/commit/1e4e648300bfaf8a766531ecaa2a56af89b98729)), closes [#8482AD](https://github.com/nolotus/bun-nolo/issues/8482AD) [#d5eed2](https://github.com/nolotus/bun-nolo/issues/d5eed2) [#a5cba5](https://github.com/nolotus/bun-nolo/issues/a5cba5)
* **skills:** make recommended skills actionable discovery ([d117215](https://github.com/nolotus/bun-nolo/commit/d1172156b3ba25e8d6a39dece4784c79c0e3d257))

### Bug Fixes

* **agent:** classify owner subscription channels ([db7f497](https://github.com/nolotus/bun-nolo/commit/db7f497d5925cd0096615441195099ea8d205572))
* **agent:** correct devin context windows to the live-catalog values ([8282ebe](https://github.com/nolotus/bun-nolo/commit/8282ebe83663280552125aabcbaf01e785eb66ed)), closes [#18](https://github.com/nolotus/bun-nolo/issues/18) [#7](https://github.com/nolotus/bun-nolo/issues/7)
* **agent:** decode Devin usage tokens and correct SWE context window ([a33694c](https://github.com/nolotus/bun-nolo/commit/a33694c142fd9c55cb3f3cbda073a6ed1322b687)), closes [#7](https://github.com/nolotus/bun-nolo/issues/7) [#7](https://github.com/nolotus/bun-nolo/issues/7)
* **agent:** hoist delegation-value policy ahead of tiering, add executor escalation gate ([c17eeec](https://github.com/nolotus/bun-nolo/commit/c17eeec9d3995c9e7ead72f7a83e013df4e228a0)), closes [#63](https://github.com/nolotus/bun-nolo/issues/63)
* **agent:** isolate pure devin oauth predicate from node builtins ([c2fc3df](https://github.com/nolotus/bun-nolo/commit/c2fc3dfe67579d8b88186b019dba9f7066c312b0))
* **agent:** make cognitive delegation override explicit ([ebbfcb6](https://github.com/nolotus/bun-nolo/commit/ebbfcb68f057479d5a07d8aa3679365fed4a768f))
* **agent:** preserve shared agent keys ([c36a945](https://github.com/nolotus/bun-nolo/commit/c36a9455b0311794fd56f5dec966fae0b97ce34e))
* **agent:** sync devin registry with the live catalog and drop dead selectors ([9ab3f2a](https://github.com/nolotus/bun-nolo/commit/9ab3f2a9ca5313ae3435db8dd10e02e32f68f2db))
* **chat:** align settled message typography with streaming state ([324d009](https://github.com/nolotus/bun-nolo/commit/324d00964ce894caeed741e9a81ff52c448cf270))
* **cli:** classify upstream rate-limit/quota errors without HTTP status ([453c0f5](https://github.com/nolotus/bun-nolo/commit/453c0f57c1135ecf59493cd9d43826b439727faf))
* **cli:** Ctrl+C while generating copies selection instead of aborting ([ccfdeac](https://github.com/nolotus/bun-nolo/commit/ccfdeacd7d4ce52db3d894b940e9a3748623402f))
* **cli:** keep background runs provably alive before their first loop event ([fcfcdd1](https://github.com/nolotus/bun-nolo/commit/fcfcdd1ad792b7537e3e8f11e98c6d887aa1df79))
* **cli:** stop /switch hanging on "loading agents" ([00d0c78](https://github.com/nolotus/bun-nolo/commit/00d0c78996b777cce26b737088d894a29b6558e7))
* **cli:** treat undici `terminated` as transient; expose shared favorite agentKey ([5b68ed1](https://github.com/nolotus/bun-nolo/commit/5b68ed1089904a07855db84c18575133e3894aa9))
* **desktop:** ship a real Inno installer as the stable Windows download ([776bf66](https://github.com/nolotus/bun-nolo/commit/776bf663940c280f1cdce5971c19b94803727dc5))
* **evolution:** bound materialized trajectory to selected task ([0579918](https://github.com/nolotus/bun-nolo/commit/0579918a9f4eda6f3f9d1bc47aa716c4872096cc))
* **evolution:** correct baseline import path + add writer tests ([e009437](https://github.com/nolotus/bun-nolo/commit/e00943705c4c79fcf50adea868d4f8fcab6ed5f6))
* **evolution:** dedupe optional distribution calls + float-safe p95 assert ([52a53d4](https://github.com/nolotus/bun-nolo/commit/52a53d45cbfe5241c0df68600d0a0ae9416cb86b))
* **evolution:** include run failures in triage evidence ([431b9ff](https://github.com/nolotus/bun-nolo/commit/431b9ff2d3fed3269d37c8c37b978ebebaee33c0))
* **evolution:** keep hard failures in candidate funnel ([9aa4762](https://github.com/nolotus/bun-nolo/commit/9aa4762158e39867ab689bea6ff549c572b8a649))
* **evolution:** keep partial observations from undercounting aggregates ([8de6d45](https://github.com/nolotus/bun-nolo/commit/8de6d45a37045e59c53a172db2a6d5a0293757c5))
* **evolution:** merge trace and observation tool evidence ([06d06ff](https://github.com/nolotus/bun-nolo/commit/06d06ff8f85a31661bbd4af106d48a4b4c73508d))
* **evolution:** prefer runtime identity in run snapshot precedence ([1d0aad5](https://github.com/nolotus/bun-nolo/commit/1d0aad5ba9af6c17a3e734bb07761058125d8a39))
* **evolution:** surface hard run failures as signals ([edfaea3](https://github.com/nolotus/bun-nolo/commit/edfaea343d9f2d9f2bb84e71cb530ac8166651c8))
* **home:** carry orchestration motion tokens with brand host ([9c2bcf5](https://github.com/nolotus/bun-nolo/commit/9c2bcf52f216f8234bf1524ed219e3d1812d60de))
* **home:** hide legacy hero after brand intro ([f5dbcb8](https://github.com/nolotus/bun-nolo/commit/f5dbcb84c0153228edc4b08a5fda4acb4e470c5b))
* **home:** land brand proof page without i18n hacks or duplicate mounts ([fd17d82](https://github.com/nolotus/bun-nolo/commit/fd17d82b0ded95145a956e742ba3e0f99ab66fef))
* **home:** restore orchestration svg theme variables ([cacafe7](https://github.com/nolotus/bun-nolo/commit/cacafe7659457c107371e61b1e47f182c3f5c95e))
* **i18n:** add open auditable homepage translations ([eca5af3](https://github.com/nolotus/bun-nolo/commit/eca5af310f485e5da1d6bc0820afc8b01af20fc6))
* **i18n:** register open auditable translations ([3f7fc02](https://github.com/nolotus/bun-nolo/commit/3f7fc02f933429b888f982c8b35b82046abb479c))
* **memory:** harden vNext lazy promotion ([d52429e](https://github.com/nolotus/bun-nolo/commit/d52429efc956974faa7bd5f8241250a2924eddfd))
* **memory:** harden vNext lazy promotion ([93003f6](https://github.com/nolotus/bun-nolo/commit/93003f6c064eb6a2654c43e53e768519c8392c82))
* **prompt:** rewrite agent-run wait rules into three explicit environment cases ([287e4fa](https://github.com/nolotus/bun-nolo/commit/287e4fa4f42f9278de23f073fdd3d5347f5b96da))
* **prompt:** rewrite agent-run wait rules into three explicit environment cases ([8cd3f6f](https://github.com/nolotus/bun-nolo/commit/8cd3f6ff1cfdc13194132939c6a3c622e4324bc8))
* **release:** audit main in maintenance and realign alpha version files ([0f41848](https://github.com/nolotus/bun-nolo/commit/0f41848e49d34ba723457678fbc6ecafbbaffda7))
* **render:** correct footer river geometry ([e4e32fb](https://github.com/nolotus/bun-nolo/commit/e4e32fba76446f5091a6f99c9bcc039683c6d770))


## 0.77.0

## 0.77.0 (2026-09-22)

### Features

* **agent:** add cognitive delegation value policy ([51fcb59](https://github.com/nolotus/bun-nolo/commit/51fcb5936be4cbeab7008b7a81397752288a90ae))
* **agent:** add shared human-centered working philosophy ([7bf20f8](https://github.com/nolotus/bun-nolo/commit/7bf20f87250bfb88d00737b90e82ec179f3a5066))
* **agent:** support platform-hosted MiMo models and switch builtin dialog LLM ([8438721](https://github.com/nolotus/bun-nolo/commit/8438721398668321a67d11090552371f150bc73c))
* **home:** add human-centered Nolo brand landing ([b929f33](https://github.com/nolotus/bun-nolo/commit/b929f33f0990939485787717b65e424261423fc4))
* **home:** end the homepage on human agency after open proof ([a15694e](https://github.com/nolotus/bun-nolo/commit/a15694eb70295df6d87239632fce76afba53e47d)), closes [#64](https://github.com/nolotus/bun-nolo/issues/64)
* **home:** lead with Nolo human-centered brand story ([9478816](https://github.com/nolotus/bun-nolo/commit/9478816e8743bc3315bd478d7862059434ae0465))
* **home:** put product proof directly under brand hero ([2584353](https://github.com/nolotus/bun-nolo/commit/2584353c88fc7aa1610f08aa14a33488a97282a7)), closes [#64](https://github.com/nolotus/bun-nolo/issues/64)
* **memory:** add best-effort vNext lazy promotion ([8e25b2f](https://github.com/nolotus/bun-nolo/commit/8e25b2f1be125f9f14c189b6989d6d001dc6f2e5))
* **skills:** make recommended skills actionable discovery ([d117215](https://github.com/nolotus/bun-nolo/commit/d1172156b3ba25e8d6a39dece4784c79c0e3d257))

### Bug Fixes

* **agent:** correct devin context windows to the live-catalog values ([8282ebe](https://github.com/nolotus/bun-nolo/commit/8282ebe83663280552125aabcbaf01e785eb66ed)), closes [#18](https://github.com/nolotus/bun-nolo/issues/18) [#7](https://github.com/nolotus/bun-nolo/issues/7)
* **agent:** decode Devin usage tokens and correct SWE context window ([a33694c](https://github.com/nolotus/bun-nolo/commit/a33694c142fd9c55cb3f3cbda073a6ed1322b687)), closes [#7](https://github.com/nolotus/bun-nolo/issues/7) [#7](https://github.com/nolotus/bun-nolo/issues/7)
* **agent:** hoist delegation-value policy ahead of tiering, add executor escalation gate ([c17eeec](https://github.com/nolotus/bun-nolo/commit/c17eeec9d3995c9e7ead72f7a83e013df4e228a0)), closes [#63](https://github.com/nolotus/bun-nolo/issues/63)
* **agent:** isolate pure devin oauth predicate from node builtins ([c2fc3df](https://github.com/nolotus/bun-nolo/commit/c2fc3dfe67579d8b88186b019dba9f7066c312b0))
* **agent:** make cognitive delegation override explicit ([ebbfcb6](https://github.com/nolotus/bun-nolo/commit/ebbfcb68f057479d5a07d8aa3679365fed4a768f))
* **agent:** sync devin registry with the live catalog and drop dead selectors ([9ab3f2a](https://github.com/nolotus/bun-nolo/commit/9ab3f2a9ca5313ae3435db8dd10e02e32f68f2db))
* **home:** carry orchestration motion tokens with brand host ([9c2bcf5](https://github.com/nolotus/bun-nolo/commit/9c2bcf52f216f8234bf1524ed219e3d1812d60de))
* **home:** hide legacy hero after brand intro ([f5dbcb8](https://github.com/nolotus/bun-nolo/commit/f5dbcb84c0153228edc4b08a5fda4acb4e470c5b))
* **home:** land brand proof page without i18n hacks or duplicate mounts ([fd17d82](https://github.com/nolotus/bun-nolo/commit/fd17d82b0ded95145a956e742ba3e0f99ab66fef))
* **home:** restore orchestration svg theme variables ([cacafe7](https://github.com/nolotus/bun-nolo/commit/cacafe7659457c107371e61b1e47f182c3f5c95e))
* **i18n:** add open auditable homepage translations ([eca5af3](https://github.com/nolotus/bun-nolo/commit/eca5af310f485e5da1d6bc0820afc8b01af20fc6))
* **i18n:** register open auditable translations ([3f7fc02](https://github.com/nolotus/bun-nolo/commit/3f7fc02f933429b888f982c8b35b82046abb479c))
* **memory:** harden vNext lazy promotion ([d52429e](https://github.com/nolotus/bun-nolo/commit/d52429efc956974faa7bd5f8241250a2924eddfd))


## 0.76.0

## 0.76.0 (2026-09-22)

### Features

* **memory:** add best-effort vNext lazy promotion ([e1671a8](https://github.com/nolotus/bun-nolo/commit/e1671a8d9beec0c0929206a06ec92a5ad3d46550))

### Bug Fixes

* **memory:** harden vNext lazy promotion ([93003f6](https://github.com/nolotus/bun-nolo/commit/93003f6c064eb6a2654c43e53e768519c8392c82))


## 0.75.0

## 0.75.0 (2026-09-21)

### Features

* **ai:** promote 4 generic skills to builtin registry and drop repo copies ([46ac415](https://github.com/nolotus/bun-nolo/commit/46ac415b428f2246566c752129d53960d549e278))
* **ai:** ship worktree-isolation builtin skill with default recommended hint ([397f17d](https://github.com/nolotus/bun-nolo/commit/397f17d2f8b042ca2e5c28848c27e329d033e63f))
* **cli:** data-driven provider preset onboarding for custom/subscription agents ([cbd221d](https://github.com/nolotus/bun-nolo/commit/cbd221d66395b4169ac782a8c273b18655fb5957))
* **memory:** add atomic applyMemoryInterpreterMutation for vNext store ([3508b22](https://github.com/nolotus/bun-nolo/commit/3508b22c0595c0c5d32f0c8b3c65a74d6ddd7dde))
* **memory:** add controlled legacy Evidence apply seam ([4c07efd](https://github.com/nolotus/bun-nolo/commit/4c07efd311b91a3870daf4ddca4be42ed53e97e1))
* **memory:** add vNext shadow read with minimal comparison telemetry ([c7fae57](https://github.com/nolotus/bun-nolo/commit/c7fae573833087d3ff43b719be66ef2f4e64ace0))
* **memory:** migrate legacy records through vNext shadow path ([ba13b05](https://github.com/nolotus/bun-nolo/commit/ba13b05f54cfc6c8649a232dedfd4897738a10cf))
* **trust:** expose auditable desktop release provenance ([25960f5](https://github.com/nolotus/bun-nolo/commit/25960f551333e4cd42ce9548495789f26a136958))

### Bug Fixes

* **agent:** stop naming taskWait in the tool-round-economy prompt ([431eaf2](https://github.com/nolotus/bun-nolo/commit/431eaf269004b5b86b0f8b3f56144d6b83d44a76))
* **cli:** record the post-expansion tool list in the runtime checkpoint ([5cdd277](https://github.com/nolotus/bun-nolo/commit/5cdd277dc1e76c1786c9f2ea315433bfbec4780d))
* **devin:** align the temperature default with the upstream client ([c01ec6c](https://github.com/nolotus/bun-nolo/commit/c01ec6c42b81cbf76428e513a5ea7974eec87518))
* **devin:** hand the host tool bundle and temperature to the Connect wire ([d5300f1](https://github.com/nolotus/bun-nolo/commit/d5300f11307063073c2e675c6eee36f0431b4356))
* **devin:** keep the upstream finish reason on tool-call turns ([512caac](https://github.com/nolotus/bun-nolo/commit/512caac988d2acd3f93401cace90e396001b8320))
* **devin:** speak the tool-calling protocol on the Connect wire ([513d0d5](https://github.com/nolotus/bun-nolo/commit/513d0d520cd22997005096c8c15eb9f2cc33ab89))


## 0.74.0

## 0.74.0 (2026-09-20)

### Features

* **agent-runtime:** attach bounded result capsule to promoted execShell terminals ([4d6b00a](https://github.com/nolotus/bun-nolo/commit/4d6b00ada6fd80e3932add701bf11481e27dd14c))
* **agent:** add DeepSeek official API preset and brand logos in provider pickers ([1760676](https://github.com/nolotus/bun-nolo/commit/1760676d2fda8a7387289124de5d409614248fde))
* **ai:** integrate StepFun Step Plan subscription and metered API providers ([f3b31f7](https://github.com/nolotus/bun-nolo/commit/f3b31f714f298a125b740bb8bfa035a6e012309e))
* **app:** surface cost routing on the landing page and localize the OG card ([412a6ca](https://github.com/nolotus/bun-nolo/commit/412a6ca87417f413a05259cd5b0193ca19f36766))
* **auth:** support Devin Pro subscription with native ConnectRPC and SWE-2 ([4236e6f](https://github.com/nolotus/bun-nolo/commit/4236e6f2c9eefc07a3cccce7ceab6e79ec8cdb59))
* **cli:** auto-resume agent when owned background process reaches terminal state ([7804cd6](https://github.com/nolotus/bun-nolo/commit/7804cd6fd41b217571d98341d1141c11e2fcbb32))
* **devin:** promote swe-2-max as default model and refine auth flow ([73a8d98](https://github.com/nolotus/bun-nolo/commit/73a8d98e0990c1fe3cdcd3ae14f375220f1dbfdd))
* **memory:** add adaptive recall context ([8cc022b](https://github.com/nolotus/bun-nolo/commit/8cc022b699f500c83bcc4b98870a95f8f42567fd))
* **memory:** add lifetime benchmark runner protocol ([6ed8a4f](https://github.com/nolotus/bun-nolo/commit/6ed8a4fba55b3b4c22dcc09c23b7b6b492e244b5))
* **memory:** add lifetime benchmark scale generator ([2c5ab5c](https://github.com/nolotus/bun-nolo/commit/2c5ab5c0e9f1e9d2c5dc76da656254709f911e59))
* **memory:** add LLM checkpoint evaluator ([d2ebd64](https://github.com/nolotus/bun-nolo/commit/d2ebd643ff4665e357c53210a4c02df629292032))
* **memory:** add one-hop memory inspect ([21e95d4](https://github.com/nolotus/bun-nolo/commit/21e95d499e8cbf101d2044882368d6e2ed882466))
* **memory:** add provider-backed shadow interpreter ([49d76dd](https://github.com/nolotus/bun-nolo/commit/49d76ddc01480b579f33f3994681cbb41db11327))
* **memory:** add semantic interpreter wire protocol ([91d2e2d](https://github.com/nolotus/bun-nolo/commit/91d2e2d41f9ee700f8d50d45eabf28d45a652dde))
* **memory:** add structure health metrics ([77d28b1](https://github.com/nolotus/bun-nolo/commit/77d28b1e8b7bb0bae75f910f457822e549d1ad8d))
* **memory:** add validated shadow interpreter protocol ([b5f06ee](https://github.com/nolotus/bun-nolo/commit/b5f06ee6c0b888108f23cd5ba5d18aef0e19687a))
* **memory:** add vnext core memory types ([e231004](https://github.com/nolotus/bun-nolo/commit/e23100413a6a6a554674ae7cc84471cba3ca7b23))
* **memory:** add vnext interpreter entity contract ([000952d](https://github.com/nolotus/bun-nolo/commit/000952dec41da71e6b3c633c8a68dfc62a177443))
* **memory:** add vnext shadow store ([59a24d4](https://github.com/nolotus/bun-nolo/commit/59a24d41d6eef23a82240461c6ef479aeb7eb245))
* **memory:** add vNext state recall ([3fe0737](https://github.com/nolotus/bun-nolo/commit/3fe07376f61843e4948a196075d8dd0ceb7da912))
* **memory:** adopt user-world relevance contract ([1a731c6](https://github.com/nolotus/bun-nolo/commit/1a731c67164a53ebea9dcb99766efd2be7a98c42))
* **memory:** allow adaptive checkpoint context ([c589aeb](https://github.com/nolotus/bun-nolo/commit/c589aebe4c53b7c8582ecf797d03fe65c44ce215))
* **memory:** define lifetime benchmark judge contract ([bdcc8cf](https://github.com/nolotus/bun-nolo/commit/bdcc8cff21e7dbd8b6e37d4e8104f830ccd5f64c))
* **memory:** expose benchmark checkpoint artifacts ([5b4bb01](https://github.com/nolotus/bun-nolo/commit/5b4bb01661b95b52980cd9c35940d80aec432c9e))
* **memory:** expose benchmark memory context trace ([dadb693](https://github.com/nolotus/bun-nolo/commit/dadb693400e1cac4fae8cb1784830aeba3023506))
* **memory:** expose benchmark provider usage ([3a7e973](https://github.com/nolotus/bun-nolo/commit/3a7e973e3b0776dea194359f0b689d2c08d705ef))
* **memory:** include strict interpreter output contract ([c0649b4](https://github.com/nolotus/bun-nolo/commit/c0649b4c4ff4d3f63df831a8c6f0f5dcff4c3241))
* **memory:** meter benchmark provider calls ([b435538](https://github.com/nolotus/bun-nolo/commit/b435538204a907fd6f38868f72db0c794207d432))
* **memory:** require user-world relevance for third-party facts ([636fa5f](https://github.com/nolotus/bun-nolo/commit/636fa5f3282f7d37ed2b494c75a4e5b862a4f620))
* **memory:** retain checkpoint debug artifacts ([0648e91](https://github.com/nolotus/bun-nolo/commit/0648e918a7deb08ce6ab2ff340550c22d824385f))
* **memory:** summarize lifetime benchmark metrics ([63fbe35](https://github.com/nolotus/bun-nolo/commit/63fbe3568e41fcf8db322a16638ad3e593588ad3))
* **render:** rebuild the site footer as a layered riverbank camping scene ([15083f9](https://github.com/nolotus/bun-nolo/commit/15083f907a7beacd90b7bbcfb67d8dbe8478ad16)), closes [#8482AD](https://github.com/nolotus/bun-nolo/issues/8482AD) [#d5eed2](https://github.com/nolotus/bun-nolo/issues/d5eed2) [#a5cba5](https://github.com/nolotus/bun-nolo/issues/a5cba5)
* **runtime:** wire devinProvider in desktop and CLI local runtime adapters ([d9da46e](https://github.com/nolotus/bun-nolo/commit/d9da46e376008ec6218d7465afe4b54f76e8f59a))

### Bug Fixes

* **agent-runtime:** align host adapter context usage contract and explicit test notice types ([805cdbc](https://github.com/nolotus/bun-nolo/commit/805cdbcdee6257209f1f6b0977e01ea21f5a5740))
* **agent-runtime:** keep a retrievable ref for every lossy task capsule ([2aa19eb](https://github.com/nolotus/bun-nolo/commit/2aa19eb860dfc81cf598109d6deac0c1aea4ccfc))
* **agent-runtime:** restrict process terminal auto-resume to promoted execShell tasks ([c651395](https://github.com/nolotus/bun-nolo/commit/c65139521785c625007a08e44da989705efc490f))
* **agent-runtime:** spill whenever result capsule truncates inline output ([28a5575](https://github.com/nolotus/bun-nolo/commit/28a55759859db4599692fcfc748a80434e79b4a4))
* **agent:** classify owner subscription channels ([f27320d](https://github.com/nolotus/bun-nolo/commit/f27320d1b5160ea831dcace3f8f2afa8ae83903e))
* **agent:** keep accent chips at AA contrast in every theme ([85c8845](https://github.com/nolotus/bun-nolo/commit/85c8845402d15185da644e794e1b517e65bb0605))
* **agent:** preserve shared agent keys ([2936fce](https://github.com/nolotus/bun-nolo/commit/2936fce4b9ba8f6ee90ab29a4708d9882600c7f5))
* **auth:** point Devin auth URLs and token extraction directly to app.devin.ai ([f3310c4](https://github.com/nolotus/bun-nolo/commit/f3310c477bd1722f5c9e2b5ca3670682b34d3a15))
* **cli:** color user message text and fix invisible light-mode bubble ([28ba1a9](https://github.com/nolotus/bun-nolo/commit/28ba1a9818320da07ddf32ec2c5cbbbcec35ad9f)), closes [#F2F2F3](https://github.com/nolotus/bun-nolo/issues/F2F2F3) [#DDEAFA](https://github.com/nolotus/bun-nolo/issues/DDEAFA)
* **cli:** read auth tokens from the modern profile.tokens[] shape ([3137aa0](https://github.com/nolotus/bun-nolo/commit/3137aa08d177f87b2e7446f3fe19d2151e8ffffb))
* **devin:** calibrate GetChatMessage request schema with double-precision completion config ([20b435b](https://github.com/nolotus/bun-nolo/commit/20b435b118d896a6743e601cdbc7f79f7636eaee)), closes [#15](https://github.com/nolotus/bun-nolo/issues/15) [#21](https://github.com/nolotus/bun-nolo/issues/21)
* **devin:** fail closed on incomplete streams and preserve wire-order deltas ([d924ae1](https://github.com/nolotus/bun-nolo/commit/d924ae1155cba7bc7fde61ad22c15a46169ee6ee))
* **devin:** harden local transport tests and remove dead sync flag ([aded2f6](https://github.com/nolotus/bun-nolo/commit/aded2f666cbebf952febe2d4e8050ac9ec0c7db5))
* **devin:** reject frames after terminal ConnectRPC trailer ([f85d130](https://github.com/nolotus/bun-nolo/commit/f85d130978d8ce4bafe346716caa2fbc8b6795f8))
* **home:** align landing-page spacing scale, surface radii and copy ([5ba9383](https://github.com/nolotus/bun-nolo/commit/5ba93835a8e34fe03b8b7d579a705e47632b4c3e))
* **home:** close residual reduced-motion and contrast gaps ([042f104](https://github.com/nolotus/bun-nolo/commit/042f104d8078290674511adfadd052172b9e89e4))
* **home:** normalize diagram icons, bind z-index tiers and drop dead CSS ([5cce984](https://github.com/nolotus/bun-nolo/commit/5cce984b95aaa3bc43163ddf13babf5d878c476d))
* **home:** put the remaining visible icons back on the 16/20/24 grid ([0b45d01](https://github.com/nolotus/bun-nolo/commit/0b45d014260ed17d04b1e2b05f4ceb6edc0c5434))
* **home:** repair landing-page a11y, SSR hydration and copy issues ([2e46dbe](https://github.com/nolotus/bun-nolo/commit/2e46dbe7f56c12859e2dcfdd296a53c7ca1d9bd3))
* **i18n:** gloss the zh Terms of Service entry like its siblings ([6a63f62](https://github.com/nolotus/bun-nolo/commit/6a63f628f463ba2e0a34aa762ade3445e2e7c3a5))
* **memory:** close the first-round review findings in memory vNext ([d1c7ba0](https://github.com/nolotus/bun-nolo/commit/d1c7ba0a8c5a8ad49399ceed6bdea8f29da3838e))
* **memory:** harden vNext mutation references ([9485160](https://github.com/nolotus/bun-nolo/commit/948516053fee9eee12cd1afda15e855fb39810cf))
* **memory:** preserve state provenance during materialization ([24df7b0](https://github.com/nolotus/bun-nolo/commit/24df7b0603de8a2414bee0939e2b3f01efc6ef21))
* **memory:** refuse to update or supersede an already retired State ([3bf77d6](https://github.com/nolotus/bun-nolo/commit/3bf77d65391d06417b4d22d74f40c39b0dd57eee))
* **memory:** retain prior state evidence in LLM adapter ([4ef5a1e](https://github.com/nolotus/bun-nolo/commit/4ef5a1ece1657329ee4c0681dd6f8de3d2d82f26))
* **oauth:** allow devin provider in createOAuthApiKeyRefResolver ([a4179f5](https://github.com/nolotus/bun-nolo/commit/a4179f542bb9ffef28aa9dff75bbe78ec3c4814e))
* **render:** correct footer river geometry ([ca700c5](https://github.com/nolotus/bun-nolo/commit/ca700c57c17a75345942f1d7728947ab51c6e067))
* **security:** do not auto-sync sensitive OAuth credentials to server by default ([408ea2e](https://github.com/nolotus/bun-nolo/commit/408ea2ec466c3dcb5357e3fc0bd8c11b667d65d6))
* **tui:** describe taskLogs as lifecycle-only in process notices ([c92e01f](https://github.com/nolotus/bun-nolo/commit/c92e01ff7c23fe4df82efaa7dbdf4ecc64a1ddff))
* **tui:** make paste and drag intuitive across terminals ([a09a546](https://github.com/nolotus/bun-nolo/commit/a09a5464c9a7e09b128483df1fc8a6d3674424b0))
* **tui:** preserve user message contrast ([f958013](https://github.com/nolotus/bun-nolo/commit/f9580138ccc8964105dbaa96f7cb939f7501d72e))
* **tui:** stop a duplicate OSC 52 write from restoring stale clipboard content ([76cb5aa](https://github.com/nolotus/bun-nolo/commit/76cb5aae5018185ddce4c414df1ed2e34e396927))


## 0.73.0

## 0.73.0 (2026-09-18)

### Features

* **render:** rebuild the site footer as a layered riverbank camping scene ([1e4e648](https://github.com/nolotus/bun-nolo/commit/1e4e648300bfaf8a766531ecaa2a56af89b98729)), closes [#8482AD](https://github.com/nolotus/bun-nolo/issues/8482AD) [#d5eed2](https://github.com/nolotus/bun-nolo/issues/d5eed2) [#a5cba5](https://github.com/nolotus/bun-nolo/issues/a5cba5)

### Bug Fixes

* **agent:** classify owner subscription channels ([db7f497](https://github.com/nolotus/bun-nolo/commit/db7f497d5925cd0096615441195099ea8d205572))
* **agent:** preserve shared agent keys ([c36a945](https://github.com/nolotus/bun-nolo/commit/c36a9455b0311794fd56f5dec966fae0b97ce34e))
* **render:** correct footer river geometry ([e4e32fb](https://github.com/nolotus/bun-nolo/commit/e4e32fba76446f5091a6f99c9bcc039683c6d770))


## 0.72.0

## 0.72.0 (2026-09-18)

### Features

* **agent-runtime:** guide agents to render mermaid for structured explanations ([87d0fd4](https://github.com/nolotus/bun-nolo/commit/87d0fd4b676f8358b1a5af697cf1a36f80147281))
* **app:** surface cost routing on the landing page and localize the OG card ([09c0207](https://github.com/nolotus/bun-nolo/commit/09c0207d8d3cf8cfa8fffb2b43888791bd1fa82e))
* **cli:** let the TUI drive the user's Chrome through the Nolo connector ([9ada25d](https://github.com/nolotus/bun-nolo/commit/9ada25dcb536022ae09132e0f295785b95d440b6))
* **cli:** nolo chrome 组补充操作子命令（读页面/点击/输入等 11 个） ([d44444e](https://github.com/nolotus/bun-nolo/commit/d44444e772b95984842d80c18093838b5ed82ac0))
* **cli:** render mermaid diagrams via lovely-mermaid ([249d944](https://github.com/nolotus/bun-nolo/commit/249d9440b0dc8a7ac8be17d572fa05bffd0835b5))
* **desktop:** add Chrome connector tab lifecycle and debugger release ([f601aae](https://github.com/nolotus/bun-nolo/commit/f601aae7a9de84b30225e0716a3002f3a7d4d6e1))
* **desktop:** add compact Chrome observation protocol ([dae7f9d](https://github.com/nolotus/bun-nolo/commit/dae7f9d8b8b5fca28fdecbb845b4f16625ffd9da))
* **desktop:** add the Chrome Web Store publishing kit ([00315ea](https://github.com/nolotus/bun-nolo/commit/00315ea16e33920b463e403a02887e26718b4aa6))
* **desktop:** refuse irreversible Chrome actions before acting ([e12f159](https://github.com/nolotus/bun-nolo/commit/e12f1595be0030fcd8892e8148534706711e5ff3))

### Bug Fixes

* **agent-runtime:** 工具参数尾截断可无损补全时直接执行，不再白跑一轮重试 ([da894d4](https://github.com/nolotus/bun-nolo/commit/da894d4decb97beeaad476f3796faf093637dc4a))
* **ask-user:** reduce choice interaction steps ([1c7b631](https://github.com/nolotus/bun-nolo/commit/1c7b6316ab0f9c955055e599f71610bdae31cddd))
* **cli:** consume git stderr in connector runGit to avoid hang ([f0d1b28](https://github.com/nolotus/bun-nolo/commit/f0d1b2839efe025deb531d0092c033bba39ff6fe))
* **cli:** fuse runGit with a timeout and tidy post-incident leftovers ([4d9e245](https://github.com/nolotus/bun-nolo/commit/4d9e245539c6eb5d11f80c5cee05b1c7e6b49b41))
* **desktop:** Linux 官方安装器发布到 R2 并作为推荐下载 ([f24a7e9](https://github.com/nolotus/bun-nolo/commit/f24a7e9a36fba0431cebdb1a7a36f54a50546c33))
* **desktop:** 更新面板文案人话化（保留原文可查） ([38164e4](https://github.com/nolotus/bun-nolo/commit/38164e4129eae98cb4b44b25d091d81f38a26f5b))
* **desktop:** 非受管理安装不再给必然失败的「下载更新」按钮 ([caceedc](https://github.com/nolotus/bun-nolo/commit/caceedc9020a0523e6c6d33ca738b2ecec8d3a93))
* **table:** 修正重命名列显示名/重命名表的命令参数名 ([9cfc459](https://github.com/nolotus/bun-nolo/commit/9cfc4595cc08eeaffcf36d9840c70ce85e1ecb67))
* **table:** 去掉 setTableFocusContext 的 dispatch 包装，修复表格页渲染崩溃 ([8586fa9](https://github.com/nolotus/bun-nolo/commit/8586fa99a0017f50952c1319fb66cb62fe7347af)), closes [#7](https://github.com/nolotus/bun-nolo/issues/7)
* **table:** 给 listTableRows 的服务器读取加 5s 超时，修复表格加载可卡 60s+ ([66afa8a](https://github.com/nolotus/bun-nolo/commit/66afa8a883833abe1e1e9b547a52455a88b9b659))
* **tui:** reduce wheel scrolling backlog with adaptive catch-up ([bba6016](https://github.com/nolotus/bun-nolo/commit/bba601658622dba14169705901da0d259569532c))
* **tui:** soften user messages on light backgrounds ([50d80c3](https://github.com/nolotus/bun-nolo/commit/50d80c3d0a8f7cc602861b3d0bea8325d806f482))

### Performance Improvements

* **cli:** avoid pathological Bun JSON.stringify on cyclic delegation payloads ([aea5535](https://github.com/nolotus/bun-nolo/commit/aea553559629a2397fb48e6659a48fa2f0d6ad09))


## 0.71.0

## 0.71.0 (2026-09-15)

### Features

* **server:** add watchCompletion — business-task terminal subscription with parent-dialog wake ([321a930](https://github.com/nolotus/bun-nolo/commit/321a93048ecbb6d0c7d6d39cb855f34fa3bbd163))


## 0.70.1

## 0.70.1 (2026-09-15)

### Bug Fixes

* **llm:** replace dead crof upstream with baseten; restore real Claude & add GPT-5.6/6 hosted models ([4e28ad6](https://github.com/nolotus/bun-nolo/commit/4e28ad6ccedb33989f15ebd020c894f5bbc903f6))


## 0.70.0

## 0.70.0 (2026-09-15)

### Features

* **ai:** 会商模式注入提示词补齐实战决策纪律 ([3031da4](https://github.com/nolotus/bun-nolo/commit/3031da4f85d0e27c8f8e6e75b35e22584afdeea4))
* **memory:** 常驻偏好集——跨话题用户偏好无条件进入注入层 ([43ead3a](https://github.com/nolotus/bun-nolo/commit/43ead3ad18c930f3c756f11c796a7dbdb7cb109a))

### Bug Fixes

* **ask-user:** unify explicit multi-question interaction ([3afbef9](https://github.com/nolotus/bun-nolo/commit/3afbef9361b51b705b0f6ddca050ec93ffea9162))
* **tui:** distinguish user messages from AI output ([8dac8fc](https://github.com/nolotus/bun-nolo/commit/8dac8fc8dc774782d20b1e1497ef87deacd56473))


## 0.69.0-alpha.2

## 0.69.0-alpha.2 (2026-09-15)

### Bug Fixes

* **ask-user:** unify explicit multi-question interaction ([3afbef9](https://github.com/nolotus/bun-nolo/commit/3afbef9361b51b705b0f6ddca050ec93ffea9162))
* **tui:** distinguish user messages from AI output ([8dac8fc](https://github.com/nolotus/bun-nolo/commit/8dac8fc8dc774782d20b1e1497ef87deacd56473))


## 0.69.0-alpha.1

## 0.69.0-alpha.1 (2026-09-15)

### Features

* **ai:** 会商模式注入提示词补齐实战决策纪律 ([3031da4](https://github.com/nolotus/bun-nolo/commit/3031da4f85d0e27c8f8e6e75b35e22584afdeea4))
* **memory:** 常驻偏好集——跨话题用户偏好无条件进入注入层 ([43ead3a](https://github.com/nolotus/bun-nolo/commit/43ead3ad18c930f3c756f11c796a7dbdb7cb109a))


## 0.68.0-alpha.2

## 0.68.0-alpha.2 (2026-09-15)

### Bug Fixes

* **desktop:** ship hutch's Setup zip as the stable Windows download ([3342bde](https://github.com/nolotus/bun-nolo/commit/3342bde7f98798b4039267da4f8d31ee305a6be2))


## 0.68.0-alpha.1

## 0.68.0-alpha.1 (2026-09-15)

### Features

* **agent-runtime:** 上下文压缩重构：轮内真实遥测主防线 + 触发收敛 ([4dadecf](https://github.com/nolotus/bun-nolo/commit/4dadecf4eaa9480c2d9df3d3c50f703d0c1d0cca))
* **chat:** 压缩决策接入真实遥测 + 压缩结果 toast 可见性 ([e4fc9d4](https://github.com/nolotus/bun-nolo/commit/e4fc9d4cbbf766897669117925fdee1306f518a1))


## 0.67.0-alpha.1

## 0.67.0-alpha.1 (2026-09-15)

### Features

* **agent:** add tool-use discipline guidance section ([7125503](https://github.com/nolotus/bun-nolo/commit/7125503840709a1ba496d43eafe0fd554d75dba6))

### Bug Fixes

* **agent:** expand a leading ~/ in workspace tool paths ([2f5e0ed](https://github.com/nolotus/bun-nolo/commit/2f5e0ed8c0ebe2f61fc07a590d85e20321bba874))
* **agent:** make thread admission fail closed ([382864f](https://github.com/nolotus/bun-nolo/commit/382864fdccff591c039784195e66fdd92bda521d))


## 0.66.0-alpha.5

## 0.66.0-alpha.5 (2026-09-14)

### Bug Fixes

* **read-dialog:** bound agent readDialog responses with a shared projection seam ([55cfd65](https://github.com/nolotus/bun-nolo/commit/55cfd6544ba10d827e44c52b4c73c34a3659ccb7))


## 0.66.0-alpha.4

## 0.66.0-alpha.4 (2026-09-14)

### Bug Fixes

* **ai:** keep node:crypto out of the browser bundle (credential group hash) ([7f5ef12](https://github.com/nolotus/bun-nolo/commit/7f5ef12ae107da8d844842bae8bfa760f3fc3297))


## 0.66.0-alpha.3

## 0.66.0-alpha.3 (2026-09-14)

### Bug Fixes

* **agent:** keep key decision context with the orchestrator ([ea246ce](https://github.com/nolotus/bun-nolo/commit/ea246cefc31f30d135edddaacd089055ee40e7c7))


## 0.66.0-alpha.2

## 0.66.0-alpha.2 (2026-09-14)

### Bug Fixes

* **cli:** restore agent availability helper export ([0ca1648](https://github.com/nolotus/bun-nolo/commit/0ca1648e69b2ebe09bff98fe603ef9c678df7dfb))
* **tui:** bold user message body so input stands out from AI output ([e65426e](https://github.com/nolotus/bun-nolo/commit/e65426e4d15f948674a66b7491d24ada97275b42))


## 0.66.0-alpha.1

## 0.66.0-alpha.1 (2026-09-14)

### Features

* **ai:** restore deepseek-v4-pro as platform-hosted model ([20351be](https://github.com/nolotus/bun-nolo/commit/20351be1ca6f1d8ea9557f520558ba8e432b5af4))


## 0.65.0-alpha.1

## 0.65.0-alpha.1 (2026-09-14)

### Features

* **agents:** handle credentials as the routing unit and stop teaching ephemeral ([f1cfc83](https://github.com/nolotus/bun-nolo/commit/f1cfc83c9d8376ba8398f3fdcf066b562220a2fa))


## 0.64.0-alpha.1

## 0.64.0-alpha.1 (2026-09-14)

### Features

* **tui:** smooth wheel scrolling via paced scroll animation ([5e2471d](https://github.com/nolotus/bun-nolo/commit/5e2471df9fb7cc0ed8efababcf50baef91c4e3ab))


## 0.63.0-alpha.3

## 0.63.0-alpha.3 (2026-09-14)

### Bug Fixes

* **cli:** put nolo on PATH from the installer for bash and zsh ([e34f3f8](https://github.com/nolotus/bun-nolo/commit/e34f3f812c787be330f1ee85456ed3d4408b1a3d))


## 0.63.0-alpha.2

## 0.63.0-alpha.2 (2026-09-14)

### Bug Fixes

* **agent-runtime:** 自动压缩改用真实上下文占用触发 ([e390c57](https://github.com/nolotus/bun-nolo/commit/e390c579cfea57dada94ced12743e402794bd6f2))
* **cli:** 修复 /compact 全链路并补全进度、本地化与超限友好提示 ([14651c4](https://github.com/nolotus/bun-nolo/commit/14651c45e45aaf06f38d8ef0319b6b4cbb2430e8))


## 0.63.0-alpha.1

## 0.63.0-alpha.1 (2026-09-14)

### Features

* **desktop:** ship a real desktop account edition and a release capability gate ([a1c6e5e](https://github.com/nolotus/bun-nolo/commit/a1c6e5e0acea52ae643301c78859048cc8e29cc0))

### Bug Fixes

* **ledger:** make offline repair survive a still-locked database ([97eefb0](https://github.com/nolotus/bun-nolo/commit/97eefb024559239e4a186b95476589ebf4385ade))


## 0.62.0-alpha.1

## 0.62.0-alpha.1 (2026-09-14)

### Features

* **ledger:** repair tx-consistent entry hashes and add a guarded compensation endpoint ([7670b52](https://github.com/nolotus/bun-nolo/commit/7670b52cfaad4c6ae5eeb59dcea5159d2119710a))

### Bug Fixes

* **billing:** converge ledger idempotency keys without weakening the marker gate ([9b64c9d](https://github.com/nolotus/bun-nolo/commit/9b64c9d93cc341de1ac10348c844fd5b5f36aa88))
* **desktop:** harden updates and release truth ([39b1472](https://github.com/nolotus/bun-nolo/commit/39b147291f3e0735b607130d18b6a5e98aeb8f52))
* **ledger:** adapt the authority store so ledger repair and adjustments can actually write ([1c954dd](https://github.com/nolotus/bun-nolo/commit/1c954ddd901cf5e9b46e94a66ed313478d058a87))


## 0.61.0-alpha.4

## 0.61.0-alpha.4 (2026-09-14)

### Bug Fixes

* **desktop:** handle win32 process termination and optimistic process stop ([f2b8e40](https://github.com/nolotus/bun-nolo/commit/f2b8e404168edaf354b890ddf30503831df24108))


## 0.61.0-alpha.3

## 0.61.0-alpha.3 (2026-09-13)

### Performance Improvements

* **test:** lazy @babel/core in stylexBunPlugin + test:light for pure-logic packages ([bceb211](https://github.com/nolotus/bun-nolo/commit/bceb21143127bbd69b5f9ff6c8f5b00edc37a344))


## 0.61.0-alpha.1

## 0.61.0-alpha.1 (2026-09-13)

### Features

* **agent:** add privilege escalation guidance section ([dd7878c](https://github.com/nolotus/bun-nolo/commit/dd7878c0ea7173ee0a8210d0b7e418612a8f8915))


## 0.60.0-alpha.5

## 0.60.0-alpha.5 (2026-09-13)

### Bug Fixes

* **welcome:** repair mobile horizontal overflow on guest homepage ([ee329f0](https://github.com/nolotus/bun-nolo/commit/ee329f0fbff6679d82423479fe21ee0dfacca235))


## 0.60.0-alpha.4

## 0.60.0-alpha.4 (2026-09-13)

### Bug Fixes

* **i18n:** guard double init so SSR language negotiation survives ([f81825e](https://github.com/nolotus/bun-nolo/commit/f81825efa690f16856d56316d19e811453cd98d6))


## 0.60.0-alpha.3

## 0.60.0-alpha.3 (2026-09-13)

### Bug Fixes

* **agent:** bump Codex client version to 0.154.0 for gpt-6-astra ([5ffd65b](https://github.com/nolotus/bun-nolo/commit/5ffd65b26ca2a687853a99c6c3000e20efdc5ee8))


## 0.60.0-alpha.2

## 0.60.0-alpha.2 (2026-09-13)

### Bug Fixes

* **release:** pass version and projection_sha to cli-publish dispatch ([34847f2](https://github.com/nolotus/bun-nolo/commit/34847f2b62894434b1dffcf58f73ceb782c7f02a))


## 0.60.0-alpha.1

## 0.60.0-alpha.1 (2026-09-13)

### Features

* **agent:** recommend GPT-6 Astra and add OpenAI prompt cache key ([4854f1d](https://github.com/nolotus/bun-nolo/commit/4854f1dfb1cee32684e7d98302e13ce4c34629a3))

### Bug Fixes

* **pricing:** drop zero-markup promise from FAQ copy ([0cda539](https://github.com/nolotus/bun-nolo/commit/0cda539ac113a9c8e4b1b23a5527941a5596c669))


## 0.59.0-alpha.1

## 0.59.0-alpha.1 (2026-09-13)

### Features

* **agent:** add Antigravity semantic and credential seams ([07fe166](https://github.com/nolotus/bun-nolo/commit/07fe166376616ed13f4d1fbbc381ebe646473365))
* **agent:** add CommandCode subscription preset ([e512ab2](https://github.com/nolotus/bun-nolo/commit/e512ab2adb1961e6ba9236a4434f5de6c852bdfe))
* **agent:** add GPT-6 Astra model to OpenAI catalog and agent creation pickers ([5e6ac2e](https://github.com/nolotus/bun-nolo/commit/5e6ac2ebc1488981f96ecd5c0a7a274355a646f4))
* **agent:** add platform-wide response behavior guidelines ([73d02f2](https://github.com/nolotus/bun-nolo/commit/73d02f24b82e83b9a909cd367c9b515326b2f6a2))
* **agent:** consolidate DeepSeek catalog to deepseek-flash with legacy migration ([f0d9a24](https://github.com/nolotus/bun-nolo/commit/f0d9a24ed1ec70f827d0a79ed0e53ed21e956114))
* **agent:** consume Antigravity semantic runtime results ([7950d11](https://github.com/nolotus/bun-nolo/commit/7950d11f361a9d4e1221c71a29bbbb36f83a8801))
* **agent:** record observed provider timing facts ([945735b](https://github.com/nolotus/bun-nolo/commit/945735b73444ce09b7b7ecafed727c2c72b108c2))
* **ai:** add dimension-aware quality evidence and writing.creative domain ([98c451c](https://github.com/nolotus/bun-nolo/commit/98c451cc5a81e3e5e2c2a7a885da4000362e970f))
* **ai:** 编排注入新增「任务分型与收工预算」段，纪律从项目 skill 上移产品级 ([3f82cd4](https://github.com/nolotus/bun-nolo/commit/3f82cd4d5d4bbcf0dab4ea4f13f006c50d6793c0))
* **auth:** complete account session phase 3 ([655ae70](https://github.com/nolotus/bun-nolo/commit/655ae7060d8831115ac97b2834401f343ff474cd))
* **auth:** introduce cross-platform AccountSessionCore for session read truth (Phase 1) ([2bde302](https://github.com/nolotus/bun-nolo/commit/2bde302a2fe50ed1e79a566a1b7f02e91232d1cb))
* **auth:** make account session service the lifecycle owner ([13159cd](https://github.com/nolotus/bun-nolo/commit/13159cd08589891d1dc4da606601041b2180995c))
* **auth:** purify Redux reducer and establish unidirectional AccountSessionReduxBridge (Phase 1.1) ([25213e2](https://github.com/nolotus/bun-nolo/commit/25213e296125f452c19480bd5b956a8842bfcff2))
* **auth:** remove redux account session compatibility ([31c0a00](https://github.com/nolotus/bun-nolo/commit/31c0a00a383369617070c43347007de7b13d698b))
* **browser:** add minimal browser workbench ([8c64326](https://github.com/nolotus/bun-nolo/commit/8c64326d484beb6e8209193ba4b2cabad36710e7))
* **chat:** explain context reprocessing ([a631508](https://github.com/nolotus/bun-nolo/commit/a63150862d5caa83526c190cba4256ddc6ca7234))
* **chat:** fold execShell/readFile tool rows by default with TUI-style summaries ([e982f3f](https://github.com/nolotus/bun-nolo/commit/e982f3f308749f84f23c8969db023957f9f19c4d))
* **chat:** remove quick-chat tiers and switch default nolo agent to deepseek-flash ([e9b21a2](https://github.com/nolotus/bun-nolo/commit/e9b21a22f32797e7f2d014595a58e7ed4c6d677d))
* **chat:** sidebar 虚拟化列表接入 fluid hover 连续高亮 ([7e22c56](https://github.com/nolotus/bun-nolo/commit/7e22c569f0744d7a37f33eebf0c4ffee16f8559d))
* **cli:** box and bold device-code display in nolo auth flows ([a322a14](https://github.com/nolotus/bun-nolo/commit/a322a14354e56876871101eb45da735bfb235a33))
* **cli:** execute machine-routed read-only tool invocations in connector daemon ([4779c28](https://github.com/nolotus/bun-nolo/commit/4779c288299c5f153ed288a357a21806abc5c740))
* **cli:** in-TUI /login device-code auth + accurate not-logged-in 401 hint ([21280ed](https://github.com/nolotus/bun-nolo/commit/21280edf1967bf4e86da958db10a922a31502769))
* **cli:** integrate TUI account sessions ([62a2ffd](https://github.com/nolotus/bun-nolo/commit/62a2ffde42bb363c97c32a80ee0046d07daa2c02))
* **cli:** refresh welcome screen — daily tips, neutral daylight sky, non-blocking sweep animation ([0045c83](https://github.com/nolotus/bun-nolo/commit/0045c8335b6e179cb6439e5c45e6737806e3a122))
* **desktop:** clarify first-run onboarding choices ([f17eb79](https://github.com/nolotus/bun-nolo/commit/f17eb793142c5242e7c5430efb1c01b17b71a761))
* **desktop:** 迁移 electrobun 1.18.4-beta.6 → 2.0.1（Hutch 工具链） ([50f92ee](https://github.com/nolotus/bun-nolo/commit/50f92eec7f77ae905f18049e945e25d3a4522733))
* **desktop:** 重做更新设置页并修正更新状态机语义 ([15bf1cd](https://github.com/nolotus/bun-nolo/commit/15bf1cd59479386682f84f078158875cb62d5168))
* **layout:** add companion placement preference ([3ab7b23](https://github.com/nolotus/bun-nolo/commit/3ab7b2340a7ca660e3a554a10a84d1489db80e19))
* **layout:** add navigation placement preference ([f6d153f](https://github.com/nolotus/bun-nolo/commit/f6d153f2df118ba83da33c2dc58a4ffef73d6665))
* **layout:** add responsive workbench presentation ([54b5628](https://github.com/nolotus/bun-nolo/commit/54b562800bfd937592361be4fb31ce68ccb21c99))
* **layout:** add WorkbenchSplit dual-surface split primitive ([2599726](https://github.com/nolotus/bun-nolo/commit/2599726556f48a0b3dbd5df030e0498435f8def0))
* **layout:** use WorkbenchSplit for AppEditor chat mode ([6d5b8e7](https://github.com/nolotus/bun-nolo/commit/6d5b8e7d6b51ae3ccf7f279dd9572f34928edccc))
* **observability:** 合并 chat-proxy 流生命周期事件与 stale sweep TypeError 修复 ([f5febf9](https://github.com/nolotus/bun-nolo/commit/f5febf99f763883b26efbb38e94dc6fcdb270c9f))
* **observability:** 补齐 chat-proxy 流生命周期事件并修复 stale dialog sweep TypeError ([50b0e29](https://github.com/nolotus/bun-nolo/commit/50b0e291f443220efed179f92f445be29a2aa9ad))
* **onboarding:** add local CLI option to desktop first-run guide ([d6e6856](https://github.com/nolotus/bun-nolo/commit/d6e6856bb60287f69172b737a2c12fd2817480de))
* **payments:** add CNY WeChat channel with per-channel minimums ([e7e3189](https://github.com/nolotus/bun-nolo/commit/e7e31891b9c3fc6f875296a8864cce7476269f8f))
* **payments:** rework Waffo CNY recharge with shared quote module ([8ccc3a4](https://github.com/nolotus/bun-nolo/commit/8ccc3a41892dd915a85d01b4e1be46e78cadb45e))
* **tui:** notify agent when background OS tasks reach terminal state ([3e1254e](https://github.com/nolotus/bun-nolo/commit/3e1254e1e1c35d61190b09af4a14b782476d0d28))
* **tui:** show platform credits live during a turn instead of only at turn end ([5b0daf7](https://github.com/nolotus/bun-nolo/commit/5b0daf779c92848a1bea5b087afea9617d0a054c))
* **web:** drop new-chat from create menu, rename manual agent create ([39cea16](https://github.com/nolotus/bun-nolo/commit/39cea168cfb1ae7dcd83cf27df2487b63f6cd8cc))

### Bug Fixes

* **agent:** align Codex timing with logical invocations ([aad5790](https://github.com/nolotus/bun-nolo/commit/aad5790a311a9b1659f2097a893ba96d8fab0b3c))
* **agent:** default new-agent model to nolo-hosted deepseek-v4-flash ([0854198](https://github.com/nolotus/bun-nolo/commit/08541986db7db24f774d45d4b037aa324a55d816))
* **agent:** finalize Antigravity invocation timeout semantics ([c471c6f](https://github.com/nolotus/bun-nolo/commit/c471c6f994c51e1ea7a7976b394c53848e371aaf))
* **agent:** inherit provider configuration when creating agents ([b99fa0c](https://github.com/nolotus/bun-nolo/commit/b99fa0c2d0ead5d2a277299def2cd12b4fe7e5a6))
* **agent:** keep local Antigravity credential refresh semantic ([e7f3e0b](https://github.com/nolotus/bun-nolo/commit/e7f3e0b41c8b85572ad4bb065d88530f9d77f616))
* **agent:** only prune stale public-agent cache on authoritative results ([c7ff520](https://github.com/nolotus/bun-nolo/commit/c7ff520c03b4264fadad2fee041038576c09c0cb))
* **agent:** pin declared-tool boundary in empty-turn repair prompt ([fa50c85](https://github.com/nolotus/bun-nolo/commit/fa50c8507d7c3abe4dc922f6fbe4324cd568b5fd))
* **agent:** restore Gemini semantic type boundaries ([c1f9589](https://github.com/nolotus/bun-nolo/commit/c1f958924aa3abf27c5f899ed5e036ea16face4b))
* **ai:** judge creative-writing code context structurally ([11db185](https://github.com/nolotus/bun-nolo/commit/11db185a4d34558fed9aa84cb53c9e06aa490acc))
* **ai:** keep code-context tasks out of writing.creative ([18a2b4d](https://github.com/nolotus/bun-nolo/commit/18a2b4dbfe493ca0706c5c5024f9c670296174b1))
* **app:** freeze redux consumer entry points ([737a88b](https://github.com/nolotus/bun-nolo/commit/737a88b365fd7458d432fe753fc86844303abf98))
* **app:** isolate browser probe routes from production ([37061bb](https://github.com/nolotus/bun-nolo/commit/37061bbd517323ca02bdccc1b101900283633c2a)), closes [app/utils/env#isDevelopment](https://github.com/app/utils/env/issues/isDevelopment)
* **app:** narrow redux boundary to canonical app/store entry ([436f68d](https://github.com/nolotus/bun-nolo/commit/436f68dce6be293dfc02264daa8b32ef6835f5d8))
* **auth:** compose legacy credential migration explicitly ([b95f32b](https://github.com/nolotus/bun-nolo/commit/b95f32bbcbbae8ea2f470e08662b1c46fb3cd1fa))
* **auth:** enforce atomic session transition and explicit sign-out state ([e010ce9](https://github.com/nolotus/bun-nolo/commit/e010ce968f6b0634e4b0d1f39f606017687b9c8f))
* **auth:** harden session migration boundary ([f7c2d17](https://github.com/nolotus/bun-nolo/commit/f7c2d17d27a49288cb01214b0b448436d711d5b0))
* **auth:** make credential migration fail-closed ([3b70b6c](https://github.com/nolotus/bun-nolo/commit/3b70b6ca68639f82a763b7664976cbe9b7dfda9e))
* **auth:** migrate credentials into NOLO_HOME ([a50507a](https://github.com/nolotus/bun-nolo/commit/a50507a650819750097932d5b96204cfff94ab50))
* **auth:** restore multi-account session consistency ([7f5474e](https://github.com/nolotus/bun-nolo/commit/7f5474e3c1c69f54b9a99032db6abc734cd0584c))
* **billing:** sync DeepSeek Flash peak/off-peak prices with 2026-09-10 official cut ([b988331](https://github.com/nolotus/bun-nolo/commit/b98833128999c60d7051c93ea82cc561b540ac70))
* **chat:** fluid hover enabled=false 契约与 rowSize 几何推导 ([1fb5382](https://github.com/nolotus/bun-nolo/commit/1fb53824370790ea4c4d5e90c28f54321c1ece4a))
* **chat:** hide mid-turn empty-reply placeholder and settle tool UI after turn ends ([0d6793a](https://github.com/nolotus/bun-nolo/commit/0d6793a1104335b626d36a07d67b79c0fb308f8f))
* **chat:** merge fix/sidebar-scroll-chain → alpha ([75489ba](https://github.com/nolotus/bun-nolo/commit/75489ba5c6a478f58013d724b157bfb0b4f5fef2))
* **chat:** 侧边栏嵌套滚轮被 overscroll contain 吞掉，恢复 scroll chaining ([d6e448d](https://github.com/nolotus/bun-nolo/commit/d6e448d0f413395547e6dae157ad254022cf83ed))
* **chat:** 折叠 exec 工具卡片中的超长 shell 命令 ([87dfffc](https://github.com/nolotus/bun-nolo/commit/87dfffcbd3a164ef08858db20f2492460795afc9))
* **ci:** move cli-binary-publish back to GitHub-hosted ubuntu-latest ([ebce7a0](https://github.com/nolotus/bun-nolo/commit/ebce7a0b4549c5d329e8c864b26dec9eace4b902))
* **cli:** close ANSI formatting after user message gutter to prevent accent color leak ([12013c2](https://github.com/nolotus/bun-nolo/commit/12013c25c3211cac71290572cf142470e84b3ce0))
* **cli:** complete legacy credential migration for auth sync-only ([189cce1](https://github.com/nolotus/bun-nolo/commit/189cce1d2c668f7e6dd3dcbff25855db1bb007cc))
* **cli:** expose process task tools in CODE pack so prompt and gate agree ([cbf25eb](https://github.com/nolotus/bun-nolo/commit/cbf25ebf5530e8a16165462795150ecb3c7da626))
* **cli:** fix TUI Ollama context tracking, stream usage and truncation ([33e4461](https://github.com/nolotus/bun-nolo/commit/33e4461beae687a05188aeeb76e3ff09a0939837))
* **cli:** platform agents with runtimeBinding route to machine connector instead of CLI misdispatch ([ab02c60](https://github.com/nolotus/bun-nolo/commit/ab02c608c10c84946d76eb2f1898cd6e464fdf5b))
* **cli:** preserve image input for Kimi Code models ([02277bb](https://github.com/nolotus/bun-nolo/commit/02277bb6ee7630c9197d305464ef1971977d8094))
* **cli:** upgrade dark mode accent ansi fallback to bright blue and modernize status icon ([4d2c7d9](https://github.com/nolotus/bun-nolo/commit/4d2c7d9c8ae6f5f3b2f8a02d0287ac1c585e08c2))
* **desktop:** show onboarding for local users ([34690c6](https://github.com/nolotus/bun-nolo/commit/34690c66c0fa1d700fc8abc95acbf761a035be67))
* **desktop:** 桌面端交互 agent 默认补齐 exa_search/fetchWebpage ([4163f9f](https://github.com/nolotus/bun-nolo/commit/4163f9fc55eb434c647ccd0eb19e3d2b5e5ae3d1))
* **desktop:** 消除 dev 启动的 web 资源复制竞态（黑屏根因） ([3ecbbe3](https://github.com/nolotus/bun-nolo/commit/3ecbbe3a58de143d6717ace6faab827c38db68cb))
* **layout:** clamp companion below preferred min on narrow stages ([d6edaa5](https://github.com/nolotus/bun-nolo/commit/d6edaa56789b8af0342b9514ddfea25352916cd2))
* **layout:** LocalPreviewSplit must fill MainLayout__main height ([df6a2ad](https://github.com/nolotus/bun-nolo/commit/df6a2ad062c0feab22e79cc1021c37e5ba79cd9d))
* **layout:** normalize workbench active surface control ([39453dc](https://github.com/nolotus/bun-nolo/commit/39453dc4f5e32506c72c09bcac241de6d0805256))
* **layout:** polish WorkbenchSplit interaction and accessibility ([dd4694d](https://github.com/nolotus/bun-nolo/commit/dd4694d8addaad879f73790b29465a5579f28f83))
* **layout:** restore dialog page height chain in LocalPreviewSplit ([27398ea](https://github.com/nolotus/bun-nolo/commit/27398ea7a00a27724fb57f98e26643900868e7e0))
* **layout:** restore dialog page height chain in LocalPreviewSplit ([0bf855c](https://github.com/nolotus/bun-nolo/commit/0bf855cbd6e426cc419ec5e7d2919747e5479d7e))
* **layout:** WorkbenchSplit drag follows pointer in real time ([32e75b8](https://github.com/nolotus/bun-nolo/commit/32e75b879a83ffba186c31d5b1eca8fb50107dbd))
* **open-source:** decouple auth imports from public packages via identity edition injection ([ed46fb8](https://github.com/nolotus/bun-nolo/commit/ed46fb8527099624d4666a657c71d0024bd2c5de))
* **release:** CLI publish 断链修复——tweetnacl manifest 一致性断言 + 投影 intent 诊断 ([8c1e660](https://github.com/nolotus/bun-nolo/commit/8c1e6604ccea4a2bee2aa956fb11f91ef0f57f7b))
* **release:** make tweetnacl assertion truly bidirectional, add curl timeouts ([2ec73e8](https://github.com/nolotus/bun-nolo/commit/2ec73e8d5b641acc658163c9b9c6a64f1bc084b7))
* **search:** finalize workspace search phase 2 ([215e19b](https://github.com/nolotus/bun-nolo/commit/215e19b2db76dbc334b819c17f859cec28a85719))
* **search:** restore fast lexical search fallback ([d486659](https://github.com/nolotus/bun-nolo/commit/d486659534f120860d5716b1fdd1a8913974ada8))
* **search:** separate lexical mechanism from policies ([29b0a80](https://github.com/nolotus/bun-nolo/commit/29b0a805ff7cff138fc0c8c21eebdc9dfe77234a))
* **search:** separate workspace and source search semantics ([21dacef](https://github.com/nolotus/bun-nolo/commit/21dacefabe4730d45f8f9c877f0ff0e85d6e9d6d))
* **tui:** make /cd take effect end-to-end across runtime, git status and notice lifecycle ([d03ae65](https://github.com/nolotus/bun-nolo/commit/d03ae654a785a2377370b92f06c3e5fc5e6aea28))
* **tui:** preserve text paste when clipboard has no image ([58e7e9a](https://github.com/nolotus/bun-nolo/commit/58e7e9a79353f5ec423c849a4b3f1af4a18847ab))
* **tui:** prevent stale mouse selection clipboard writes ([d310532](https://github.com/nolotus/bun-nolo/commit/d310532552e0df99677017a1c7f82707ec6be2d3))
* **webview:** 消除 stable 客户端 bundle 模块顶层裸 process.env 引用 ([6526ba3](https://github.com/nolotus/bun-nolo/commit/6526ba3e61815b93564220d4bbdf837686ae644a)), closes [#root](https://github.com/nolotus/bun-nolo/issues/root)

### Performance Improvements

* **tui:** bound cross-server agent catalog fetch with deadline and circuit breaker ([1b6f50c](https://github.com/nolotus/bun-nolo/commit/1b6f50c9926174ce8541d9561a39b3ea003517e6))


## 0.48.0

## 0.48.0 (2026-08-31)

### Features

* **cli:** 402 余额原因行按 locale 渲染（解析 details 数字走 i18n 模板） ([41b19d3](https://github.com/nolotus/bun-nolo/commit/41b19d318d0bcede800e50ee5586ccb31b1de403))
* **plaza:** 上架 Grok 4.6 公开 agent 并校准 xai 官方定价 ([2add273](https://github.com/nolotus/bun-nolo/commit/2add2735016d18723df852e8f81c5fbb42c40fc9))
* **plaza:** 公开 seed 用户文案守门 + 清理上游渠道词 ([15632a3](https://github.com/nolotus/bun-nolo/commit/15632a31eb3620c7c69a98d7d0db7fbebdc5af03))
* **plaza:** 平台聊天端点表补 xai，桌面/CLI 本地 runtime 直跑 Grok 4.6 ([e93abe0](https://github.com/nolotus/bun-nolo/commit/e93abe0b8acf55cd508061e111dfe2ba1800996c))
* **prompt:** 询问/执行平衡再平衡——日常小事不打扰，规模化开工先确认 ([e5ebac2](https://github.com/nolotus/bun-nolo/commit/e5ebac2f32adf9d2fd712362d468230988578a70))
* **tui:** add normal and pro transcript display ([6df9aea](https://github.com/nolotus/bun-nolo/commit/6df9aea074fec7f40daee9caecb8389c455ef8db))

### Bug Fixes

* **chat:** messages 组 73 处 StyleX shorthand 转 longhand，修复消息 hover 按钮无背景 ([0c9d7e7](https://github.com/nolotus/bun-nolo/commit/0c9d7e7ff9d70950af338e38b8bd2f638c1824ac))
* **chat:** 内置 object assistants 私有存量记录价格自愈（ensure-and-repair） ([f11155b](https://github.com/nolotus/bun-nolo/commit/f11155b88f8e6c9e03f212c9519a937f0f53047a))
* **cli:** 402 余额失败行只留一句人话，充值指引交给本地化提示 ([402d1d6](https://github.com/nolotus/bun-nolo/commit/402d1d69cc10b2b6069794714725e5cfbcc42e0c))
* **cli:** agent run 失败文案降噪与 402 余额提示可读化 ([d8e6cde](https://github.com/nolotus/bun-nolo/commit/d8e6cde2a06fa9ed65d6c723ca98fdcb4c5e9d41))
* **cli:** 补齐 runDock normal 模式安全投影缺失的 sanitizeRunSnapshotForNormal ([19448fa](https://github.com/nolotus/bun-nolo/commit/19448fa7c93205ec6db4e61d7156fca0257a5e49))
* **deploy:** revert the stray origin-sync reapply (restores v0.51.0-alpha.1 release files) ([d72604e](https://github.com/nolotus/bun-nolo/commit/d72604e4a8e28b3a38e54389920046aab2e246a4))
* **tui:** run 面板只显示当前对话相关 run，并去噪双时长与机器级计数 ([92e580f](https://github.com/nolotus/bun-nolo/commit/92e580f297f486464b60d90967bfe4113587b9b5))


## 0.47.0

## 0.47.0 (2026-08-31)

### Features

* **ai:** deepseek-v4-pro 上游切换到 RunInfra 并统一美元计价口径 ([f53be0c](https://github.com/nolotus/bun-nolo/commit/f53be0c998b603c1351c728682e1e707f5a2aedf))
* **cli:** controlAgentRun 支持运行中入队（文件队列 + 跨进程锁） ([be4f8f6](https://github.com/nolotus/bun-nolo/commit/be4f8f6c0f5bc3babac68a0b335425322e5e870b))

### Bug Fixes

* **agent-runtime:** recognize SSE done as terminal evidence ([e9a8952](https://github.com/nolotus/bun-nolo/commit/e9a895238e955b3f76db4db7035570328eaf6d31))
* **agents:** 平台公共 agent 记录价格清零，让位目录价（D1/D4 对齐） ([0789e07](https://github.com/nolotus/bun-nolo/commit/0789e070c93b7679e5d3fb9ad8e5f5942ab6ae87))
* **agents:** 阻塞等待仅限三条例外，多分钟 run 一律异步派发靠 wake 接力 ([4022aa4](https://github.com/nolotus/bun-nolo/commit/4022aa4f890affa5e73b10a5747dc8edd513bf55))
* **billing:** prevent charges for failed chat streams ([76ce585](https://github.com/nolotus/bun-nolo/commit/76ce585eba3f559db73449738df78d72a2dbc8b4))
* **chat:** 修复聊天输入框工具栏纵向堆叠为横向布局 ([2a48514](https://github.com/nolotus/bun-nolo/commit/2a4851488bec7680701c437d3409b2200fb440b7))
* **cli:** drain 窗口重试保护下沉共享层，读对话/查状态路径不再裸奔 ([5026bec](https://github.com/nolotus/bun-nolo/commit/5026bec175d21c927b2d728a199b436b1b2020b0))
* **cli:** ephemeral run 不再对外暴露读不到的合成 dialogId ([10db7c0](https://github.com/nolotus/bun-nolo/commit/10db7c06a0bd89481f7d5c3166d134438975978c))
* **dialog:** 修复标题 LLM 链路超时静默降级并切换到 RunInfra glm-5-3-flash ([b755765](https://github.com/nolotus/bun-nolo/commit/b7557652b1e447b66fb3c6bdd74bf89eff4078bb))
* **stylex:** dialog 面白底收尾——68 条 shorthand 转 longhand + 未知属性闸门 ([84133da](https://github.com/nolotus/bun-nolo/commit/84133dabd668833dead6d2608e2766a6ae031df6))
* **stylex:** 清除 shorthand 静默丢弃引发的聊天面白底回归（150 条转换 + 条件态守护） ([350ceff](https://github.com/nolotus/bun-nolo/commit/350ceff6836d4d35a512f3663d03cfcd17a2af61))
* **tui:** ensure parentDialogId injection, unowned run dock fallback, and agent runs in status bar ([aeb30d6](https://github.com/nolotus/bun-nolo/commit/aeb30d604350fa8d21ac66c034ab12e5b2be3917))
* **tui:** throttle agent run status line count and annotate unassigned multi-run rows ([90b6703](https://github.com/nolotus/bun-nolo/commit/90b67037076fbb21a25d04fe8ff92d1c753def3c))


## 0.46.0

## 0.46.0 (2026-08-30)

### Features

* **admin:** failure report for usage management (管理后台失败统计) ([0f00ad4](https://github.com/nolotus/bun-nolo/commit/0f00ad41641fab2baade80a780401d8c6669d47d))
* **agent-form:** publish settings as collapsible section instead of tab ([61fc981](https://github.com/nolotus/bun-nolo/commit/61fc9814c37f8dd5171afd51aac3d127b7ede851))
* **agent-form:** publish settings as collapsible section instead of tab ([31b91ef](https://github.com/nolotus/bun-nolo/commit/31b91ef5ef5d7becee2a3aa05fd39b029c34e69c))
* **agent-run:** add Effect execution kernel for background runs ([dff3608](https://github.com/nolotus/bun-nolo/commit/dff360862604dd7a292301e19420a53565c2890e))
* **agent-runtime:** add local PTC capability sdk spike harness ([3faa5ad](https://github.com/nolotus/bun-nolo/commit/3faa5addf7fa0a84ce9c7727ac54dfe50a06abd4))
* **agent-runtime:** add PTC fail-closed context and QuickJS feasibility spike ([1b60773](https://github.com/nolotus/bun-nolo/commit/1b60773620c1c7117c6db214fe9c05abb58faa97))
* **agent-runtime:** construct local capability sdk for host reachability ([6a7e468](https://github.com/nolotus/bun-nolo/commit/6a7e46887487e2768f901acc48b0d569a7556b85))
* **agent-runtime:** cross-wire history sanitize layer for /switch replay ([b49af71](https://github.com/nolotus/bun-nolo/commit/b49af71b29ba8a91b850be87b77cdf8ff4d8b645))
* **agent-runtime:** implement tool prune and spill with recoverable overflow metadata ([5ca025a](https://github.com/nolotus/bun-nolo/commit/5ca025a88373d65c7cd77fb1bfa20e66176dae29))
* **agent-runtime:** localLoop 无进展熔断，止住模型复读空转 ([0c27832](https://github.com/nolotus/bun-nolo/commit/0c27832d027f9b44b660ec09e8ac7de55b51c753))
* **agent-runtime:** ProcessTask 层 Envelope 预登记与追加式事件表 ([436cecf](https://github.com/nolotus/bun-nolo/commit/436cecf64e9e9af172a8d05e5e05574036ba8c18))
* **agent-runtime:** ProcessTask 工具层四件套（异步任务 Phase 1） ([edf5e3d](https://github.com/nolotus/bun-nolo/commit/edf5e3d3cc9ccb6ca01696123117746f8e529a0c))
* **agent-runtime:** readDialog 增加 status 模式与 run 场景导航 ([1a4ed49](https://github.com/nolotus/bun-nolo/commit/1a4ed49899f49edf23b2468d16f4bc2983813d01))
* **agent-runtime:** readDialog 增加 status 模式与 run 场景导航 ([b858e9e](https://github.com/nolotus/bun-nolo/commit/b858e9e12e1ecb8f3afe4c4231fbade5878bf9d6))
* **agent-runtime:** share execution observation vocabulary between server and local loops ([d2577e2](https://github.com/nolotus/bun-nolo/commit/d2577e24a3939ac8b2880c8850bd4bc707c1d296))
* **agent-runtime:** wire live CapabilitySdk and PTC v0 program validation ([d44c6f7](https://github.com/nolotus/bun-nolo/commit/d44c6f76de911201504835b7f7647f2679688f2a))
* **agent-runtime:** wire real local PTC vertical slice through runLocalAgentTurn ([a3d7ab7](https://github.com/nolotus/bun-nolo/commit/a3d7ab7c1a5c1abff223bab542697458280c1e52))
* **agent-runtime:** 事件表保留策略与 killed 归属裁决固化 ([e5553e8](https://github.com/nolotus/bun-nolo/commit/e5553e83ef63a4b8290c0e6e16508c8c839083d6))
* **agent:** add deepseek-v4-pro:cloud to ollama-cloud subscription preset ([b8ffad3](https://github.com/nolotus/bun-nolo/commit/b8ffad313581597c459094279befe2e6114a9fde))
* **agent:** flip collaboration tier to prefer dispatch over self-execution ([ca4e7e5](https://github.com/nolotus/bun-nolo/commit/ca4e7e51e0571032c1a15ee2645532a48cbcb2ae))
* **agent:** inject handoff execution discipline via toolGuidedSections ([c0344a6](https://github.com/nolotus/bun-nolo/commit/c0344a67ada9f1ae60415eaf47a0cbd21c63efe2))
* **agent:** provider key auto-remember + edit-mode shared key display + runtime provider-key resolution ([7070881](https://github.com/nolotus/bun-nolo/commit/7070881fc9f512082c2591e810c94359010449b9))
* **agent:** spike live model PTC dispatch ([c1b2971](https://github.com/nolotus/bun-nolo/commit/c1b2971414b6a474f7701805f8c6cf4b9ab842a6))
* **agent:** support Z.AI and BigModel GLM coding plan subscriptions in create agent presets ([fa14fda](https://github.com/nolotus/bun-nolo/commit/fa14fdac850302bebafd6b35e295b24a5d7a662a))
* **agent:** support Z.AI and BigModel GLM coding plan subscriptions in create agent presets ([cde351f](https://github.com/nolotus/bun-nolo/commit/cde351ff91751165d0d778ec3f4b8a29e0548a34))
* **agent:** unify platform response language context ([ba72c53](https://github.com/nolotus/bun-nolo/commit/ba72c53232d5b8e94e0a897a15e948cfd2e04e38))
* **agent:** upgrade platform Claude opus to 5, add fable 5 (coeff x8) ([fc23503](https://github.com/nolotus/bun-nolo/commit/fc2350369447d9dd28677d974abe1d39788e588c))
* **ai:** add token analytics tool + Life/Usage cache tab + pricing simulator UI ([8acc39a](https://github.com/nolotus/bun-nolo/commit/8acc39a69f0a38dd9367619c015b11b871125555))
* **ai:** add writingScore ability and Gemini 3.7 Flash routing guide ([4303e2d](https://github.com/nolotus/bun-nolo/commit/4303e2de7e43beb383853ffcef0863160eba92af))
* **ai:** Claude 全系统一 ×9 ([196ca40](https://github.com/nolotus/bun-nolo/commit/196ca409a32fa60766f9b0432181580074c08340))
* **ai:** enhance cross-platform response layout guidelines for TUI/Web/RN ([bfc0fc5](https://github.com/nolotus/bun-nolo/commit/bfc0fc58bb46e042000bd8b8edd0e4c00b659d30))
* **ai:** extend token pre-aggregation with cache fields and pricing simulator ([1aab6f1](https://github.com/nolotus/bun-nolo/commit/1aab6f13a19e9c18fdc3a8936d368efc8e97b3a1))
* **ai:** optimize responsive layout prompt guidelines for TUI and narrow viewports ([e189424](https://github.com/nolotus/bun-nolo/commit/e1894241ae56eb7b58136d0ee297e959285e1628))
* **ai:** optimize responsive layout prompt guidelines for TUI and narrow viewports ([b0e473e](https://github.com/nolotus/bun-nolo/commit/b0e473e6166a967da490ad2a1dd8f7718efabedb))
* **ai:** support viewport and isMobile context passthrough for TUI and narrow-screen guidelines ([589aa57](https://github.com/nolotus/bun-nolo/commit/589aa578509fbb0b0e6544a109490a7dd5265210))
* **ai:** 计费系数收敛，消除负毛利档位 ([57bc1a8](https://github.com/nolotus/bun-nolo/commit/57bc1a87f56de03cac73730983dfdd109c029f18))
* **ai:** 通用派发纪律上移注入层（基线钉数字 + 同家族降级 reviewer） ([4da0f39](https://github.com/nolotus/bun-nolo/commit/4da0f39c66c20b6c9f059b910b577a60ac53f38b))
* **app:** 充值页重做并按通道费重算档位 ([2750b45](https://github.com/nolotus/bun-nolo/commit/2750b4594ce75874c70c8b298c6f263dafd38c41))
* **app:** 冲浪 widget M1——明日浪况卡（双月湾三时段浪/风/潮） ([26e2eb8](https://github.com/nolotus/bun-nolo/commit/26e2eb8a54438e955b2c4e7c991b804ab8dd566d))
* **app:** 增加明日冲浪决策信息 ([60b1fa6](https://github.com/nolotus/bun-nolo/commit/60b1fa615b4298e777332864f379bc3453aa6cb5))
* **app:** 增加浪点海岸方向与风况关系 ([49e2614](https://github.com/nolotus/bun-nolo/commit/49e261416743ac535401e40a6df7545f3cf8655f))
* **app:** 增加首页 widget 添加目录 ([68f2972](https://github.com/nolotus/bun-nolo/commit/68f29722be67cd8553abc723c461f5e6aee8487a))
* **app:** 支持冲浪 widget 配置个人浪点 ([dd7e2ef](https://github.com/nolotus/bun-nolo/commit/dd7e2ef750212b1c83b471149e726542bf5e1348))
* **app:** 站内补齐服务条款/隐私政策/AUP 入口 ([960a08e](https://github.com/nolotus/bun-nolo/commit/960a08e3ada9fdde8e14c4a6edbacf0ad0d4f735))
* **app:** 让冲浪 widget 由用户主动添加 ([11dc8e5](https://github.com/nolotus/bun-nolo/commit/11dc8e55e93c7aab2e75d8ab864ce4e8ef9289f7))
* **ask-user:** Web/TUI 默认启用 ask_user ([ee4c0f3](https://github.com/nolotus/bun-nolo/commit/ee4c0f3b3c9971cebd84fc87df389c9b7558335f))
* **ask-user:** 新增 header 短标签用于多问题 tab 栏 ([79baa1b](https://github.com/nolotus/bun-nolo/commit/79baa1b64c66172ffd9d5b882f11da7513c209a2))
* **auth:** gate Kimi K3 behind GPT Pro 199 recharge tier, add fable to tier ([814d5fa](https://github.com/nolotus/bun-nolo/commit/814d5fadf84f4afebab974382a9d7e6af4076bb8))
* **auth:** 鉴权失败分钟级计数，让部署窗口的 401 第一次可见 ([5593d75](https://github.com/nolotus/bun-nolo/commit/5593d754b7b361bbdd9a0e15e8d03c3a59b961ef))
* **billing:** 新增 ledger hash-chain 修复端点（服务内执行，绕开 LevelDB 独占锁） ([3bd174e](https://github.com/nolotus/bun-nolo/commit/3bd174e154cb1abecaebb09405ab6c0494c08240))
* **catalog:** incorporate all public agents into builtin catalog (P1) ([3d99329](https://github.com/nolotus/bun-nolo/commit/3d9932981d15f1f6df5ee852ebfe0dd6ebfe8402))
* **chat-queue:** support steer, draft recall on up-key and aborted draft refill ([e1c1ba5](https://github.com/nolotus/bun-nolo/commit/e1c1ba5e2c70742fc40db85507417f106c01093e))
* **chat:** add append instruction control UI to child run observer panel ([957fc82](https://github.com/nolotus/bun-nolo/commit/957fc828502dec97130c9f7ffbfe01bd6268270e))
* **chat:** switch web TUI default nolo agent to glm-5-3-flash ([b706e41](https://github.com/nolotus/bun-nolo/commit/b706e4170ee2c77249d7b7dcfa6622782e8cc9e9))
* **cli-tui:** 图片附件超阈值时自动等比压缩 ([3ee1797](https://github.com/nolotus/bun-nolo/commit/3ee179750d90d221bf56380552d12293c3117b9a))
* **cli-tui:** 支持剪贴板截图粘贴与 file://、WSL 路径拖拽 ([696a502](https://github.com/nolotus/bun-nolo/commit/696a502cdc9e3dccb8deecdd5c76906a1bc9e9ea))
* **cli:** add thinking display toggle ([83fac87](https://github.com/nolotus/bun-nolo/commit/83fac873ddc5898cc2b4c3e33b91469c502a95cb))
* **cli:** controlAgentRun 补上 append action（终态续跑） ([4af854b](https://github.com/nolotus/bun-nolo/commit/4af854bf1216746dcf9451617df243533d05f153))
* **cli:** enhance TUI diff display with dynamic width and expanded lines budget ([0d08cb7](https://github.com/nolotus/bun-nolo/commit/0d08cb711a4e1ed97f1d1bf654027781719b3672))
* **cli:** faster custom-provider agent creation (models + create --verify + api-key alias) ([d91018d](https://github.com/nolotus/bun-nolo/commit/d91018d5c2dd30a979da22b627da64f307969837))
* **cli:** fuse syntax highlighting with Zed-style surface wash in TUI diff ([81af71b](https://github.com/nolotus/bun-nolo/commit/81af71b33a3c7f8ff2fafa6c08fd31906af227c8))
* **cli:** mark startup rate-limit cooldown for agent runs ([8461e17](https://github.com/nolotus/bun-nolo/commit/8461e17a743794a48b7d8e90df2dbcb83e0a385e))
* **cli:** PLATFORM_LLM_BUSY(服务器紧张) 自动重试与 busy 文案瘦身 ([17055c4](https://github.com/nolotus/bun-nolo/commit/17055c482034c1427f6e050aefef6cc04cb98e9e))
* **cli:** render mermaid flowchart as box-drawing diagram in TUI ([6891ad7](https://github.com/nolotus/bun-nolo/commit/6891ad724502ccd3646c3b78113cc12982c7a2ee))
* **cli:** render mermaid flowchart as box-drawing diagram in TUI ([e32aae8](https://github.com/nolotus/bun-nolo/commit/e32aae8ab2b395a5c0ce778afcb5b0e272b3447a))
* **cli:** support native terminal scrollback and direct turn commit ([8356782](https://github.com/nolotus/bun-nolo/commit/8356782cde1e3d0a0400915c2cd74b3a8ec202f6))
* **cli:** support native terminal scrollback and direct turn commit ([3fabc6d](https://github.com/nolotus/bun-nolo/commit/3fabc6d455226c2336e7a1987c3b6aa2cad14ff2))
* **cli:** 工程化 agent supervise 无人值守监督器 ([5502be2](https://github.com/nolotus/bun-nolo/commit/5502be227e2dccd5b17b9a79f4c222ae93f9da7c))
* **cli:** 本地 run 终态自动生成验收报告 ([57b1b01](https://github.com/nolotus/bun-nolo/commit/57b1b0156cb2495b0e00f91c3403416b13ab0ac0))
* **context:** add compaction metrics for observability (P1-8) ([2096018](https://github.com/nolotus/bun-nolo/commit/2096018fdd5f30ce7b120510891af4ee37c09be1))
* **context:** add old tool-output stub tier for local auto-compaction ([f939b24](https://github.com/nolotus/bun-nolo/commit/f939b247cadf690ed038ad6b6271091856463895))
* **context:** emit compaction observation event with TUI summary line ([466570e](https://github.com/nolotus/bun-nolo/commit/466570ebadc17ce60a1cfc9354ff7d9a56523e30))
* **context:** enhance compaction prompt with first-person handoff (P0-3) ([12fd86d](https://github.com/nolotus/bun-nolo/commit/12fd86dcc37de9001de8fe562b0c71d02d52a89e))
* **context:** validate dialog summary with source hash ([aaaab24](https://github.com/nolotus/bun-nolo/commit/aaaab24c03b60d2a9f5d04524e83a12ad2a8835e))
* **context:** version dialog summary records for invalidation ([2241683](https://github.com/nolotus/bun-nolo/commit/2241683544acd04e057fe6fcf48256bc7194c84f))
* **explore:** catalog overlay for fetchPublicAgents (P3) ([efc3788](https://github.com/nolotus/bun-nolo/commit/efc37886bdef24b8e918dcd9371e89685c5f3a4b))
* **form:** add valibot + useForm hook, migrate auth & rn forms (phase 1) ([82498c2](https://github.com/nolotus/bun-nolo/commit/82498c2abdc2b04c40eea80800e902804bbd4ad9))
* **form:** add valibot + useForm hook, migrate auth & rn forms (phase 1) ([cc1f443](https://github.com/nolotus/bun-nolo/commit/cc1f443f623017a6bff763f61d40f0ea6d2cfc3b))
* **home:** remove compliance footer entirely from landing page ([5f2c058](https://github.com/nolotus/bun-nolo/commit/5f2c058ea6bc01861b00bc63027b0eeee99d7224))
* **identity:** add isCloudEdition flag for conditional cloud-only module loading ([caec82f](https://github.com/nolotus/bun-nolo/commit/caec82f904c5d8e85608bd307b833fb17c6d868a))
* **legal:** add aup page and home compliance footer for waffo compliance ([a056d7f](https://github.com/nolotus/bun-nolo/commit/a056d7f05f24c2add860ddc78f40aac8a11766db))
* **legal:** add content safety, disclaimer and breach sections to terms ([5ff1223](https://github.com/nolotus/bun-nolo/commit/5ff1223318d883832be30efa37f38753da448b30))
* **legal:** refine brand name to nolo and clarify points refund policy ([89026d2](https://github.com/nolotus/bun-nolo/commit/89026d2f8771e9ed5b90e91af49f0cf34c6486a3))
* **life:** billing detail per record with cache price snapshot (US-3.2) ([6d973b0](https://github.com/nolotus/bun-nolo/commit/6d973b0af36b0380c3639f385cd7f4681e8222ab))
* **life:** export usage records to CSV (US-3.5) ([affb2d2](https://github.com/nolotus/bun-nolo/commit/affb2d218e4442ee3d8082e568b33da595a64bac))
* **life:** mark abnormal usage spikes on the chart (US-3.1) ([4f238f0](https://github.com/nolotus/bun-nolo/commit/4f238f0e0947e89f6bca679c95eede41053e89c7))
* **life:** mark failed calls as not charged with reason (US-3.3) ([cc901d3](https://github.com/nolotus/bun-nolo/commit/cc901d31a7dc49c7221b4751e04a39f4298d0ce0))
* **life:** monthly budget threshold alert (US-4.2) ([102434e](https://github.com/nolotus/bun-nolo/commit/102434ea1aa295f6bb5f4dbd3dd7275bbaf05c17))
* **life:** paginate usage records by cursor instead of pulling everything ([d26efcd](https://github.com/nolotus/bun-nolo/commit/d26efcd0898793c3dc279cc54d8cf836f9d32909))
* **life:** rank dialogs by usage with drill-in (US-2.2) ([55b8cea](https://github.com/nolotus/bun-nolo/commit/55b8cea3acda86337446e4a6cc106e55fee9141c))
* **life:** rebuild usage dashboard with balance, prediction and linked ranges ([669e168](https://github.com/nolotus/bun-nolo/commit/669e168f78fefc95ba5db01ffe7d65cfedf880ab))
* **life:** show cache savings from real billing records (US-3.4) ([7850f75](https://github.com/nolotus/bun-nolo/commit/7850f75ecc728164b149b472adf8fe8b67d00c6b))
* **life:** switch usage dashboard and records to server-authoritative API ([f7a793f](https://github.com/nolotus/bun-nolo/commit/f7a793f6808db5059bfc726415953a98dee408a9))
* **life:** switch usage dashboard and records to server-authoritative API ([a4288e0](https://github.com/nolotus/bun-nolo/commit/a4288e0aec0e4fefad73e038f3500281b5ac3188))
* **llm:** switch GLM 5.3/5.2 hosted upstream from OpenRouter to crof ([467bde9](https://github.com/nolotus/bun-nolo/commit/467bde9307aed37c36551566248ec0e270605523))
* **memory:** add contentKey for cross-instance deduplication ([38712b0](https://github.com/nolotus/bun-nolo/commit/38712b075059031e8df6ef2e65106d371be1d26c))
* **memory:** add token budget to memory overlay injection ([5ccaf6f](https://github.com/nolotus/bun-nolo/commit/5ccaf6f75b51f4327404df08df581e2591efd3c2))
* **memory:** support user-scoped memory deletion with two-stage confirmation ([83d59cd](https://github.com/nolotus/bun-nolo/commit/83d59cd7a9cf369a2d1d569937972f560a04e0a6))
* **models:** add GLM 5.3 preset, delist Kimi, and deduplicate Gemini ([b8bd7b6](https://github.com/nolotus/bun-nolo/commit/b8bd7b694e3d50b2ff243870435d24264eb7288c))
* **nolo-connector:** channel-agnostic IM bridge to bun-nolo agents ([3f4d2e6](https://github.com/nolotus/bun-nolo/commit/3f4d2e6b7e8d806498d090ce4cdcc7a04c3edc51))
* **nolo:** switch defaults to DeepSeek vision model ([700e9b3](https://github.com/nolotus/bun-nolo/commit/700e9b34accd4aa6e64cf7e10c18df5bd757aa1a))
* **nolo:** 内置 agent 运行时字段由代码托管，各端默认档统一指向 nolo ([5e23793](https://github.com/nolotus/bun-nolo/commit/5e2379334a368e5ba4a006b4e0f573765f86426a))
* **orchestration:** promote multi-agent deliberation to system layer and clean up redundant presets ([3e37d6a](https://github.com/nolotus/bun-nolo/commit/3e37d6a924fa214f2c9e4ed477452b72f8268a3d))
* **payments:** integrate waffo tier packages and server amount mapping ([a9472f1](https://github.com/nolotus/bun-nolo/commit/a9472f115d39d97d1032d6e3edc2db834a61c415))
* **platform:** launch GLM 5.3 Flash on nolo provider (RunInfra upstream) ([18dbeb2](https://github.com/nolotus/bun-nolo/commit/18dbeb221c119a000540db38521b7dbd4296c9c9))
* **release:** add CLI publish + version-bump workflows to public repo ([5345626](https://github.com/nolotus/bun-nolo/commit/5345626651a0f5d1c1306d66e1fc69e4233bc90f))
* **release:** append-only mirror sync, dual-repo audit reconciliation, publish gate ([4410e8d](https://github.com/nolotus/bun-nolo/commit/4410e8d51b66bf6fd0cd9347823659ae433d12b5))
* **release:** desktop build auto-triggers on push, full GitHub Releases flow ([de6d3f4](https://github.com/nolotus/bun-nolo/commit/de6d3f46a0a09df50376ccdad56be982f88f30dd))
* **release:** desktop build uploads to R2 (CF CDN) + GitHub Releases backup ([0a2401e](https://github.com/nolotus/bun-nolo/commit/0a2401eaa92b1f47c86593bf6d2ff8274d83c30d))
* **routing:** add RunInfra fallback channel for hosted glm-5.3 and deepseek-v4-flash ([f10ea01](https://github.com/nolotus/bun-nolo/commit/f10ea011519b16a6c68a023ac0630de4f095bd7c))
* **routing:** add RunInfra fallback channel for hosted glm-5.3 and deepseek-v4-flash ([ce61ba2](https://github.com/nolotus/bun-nolo/commit/ce61ba2db35f7d4203eb4f3afe789b73d1a3027d))
* **routing:** route kimi/glm to openrouter, restore deepseek responses, and update prices ([2bdd6f7](https://github.com/nolotus/bun-nolo/commit/2bdd6f7ef5e0fbad2c86522bb5960f1d3b5181f2))
* **routing:** switch platform DeepSeek V4 Flash/Pro from official Responses API to DeepInfra chat.completions ([3da71b3](https://github.com/nolotus/bun-nolo/commit/3da71b3c3eb7f25c25d877f58229af3e42e81dda))
* **seo:** enhance internationalization, entity knowledge graph, and site focus pages ([c66ec5c](https://github.com/nolotus/bun-nolo/commit/c66ec5ce0fb775b0857fa3cee30b9e67280f2266))
* **server:** add /api/v1/usage/stats and /api/v1/usage/records read endpoints ([0110a0a](https://github.com/nolotus/bun-nolo/commit/0110a0ab79fdaa1f16f06bf7c8b6faaa080a3fbf))
* **server:** add cross-end append instruction endpoint and queue storage ([584be24](https://github.com/nolotus/bun-nolo/commit/584be24b9f85f79c76e8056c2417914ec4971868))
* **server:** add dialogCacheHealth per-dialog cache-hit analysis ([b18d191](https://github.com/nolotus/bun-nolo/commit/b18d1912013589525faa5ccd07919d22da24e6e5))
* **server:** add provider dynamic model discovery v1 ([821b799](https://github.com/nolotus/bun-nolo/commit/821b799108cd5ec386a9bab8b7bcd02895eb9b48))
* **server:** realtime events SSE resume with Last-Event-ID ([7fd3de6](https://github.com/nolotus/bun-nolo/commit/7fd3de64319383ad68c81409eabf2c4f2bb97449))
* **server:** wire queryModelUsage prefixChurn diagnostic ([9201132](https://github.com/nolotus/bun-nolo/commit/9201132970bc8dbd89393960c6641a2f29a721ef))
* **stylex:** add @stylexjs/stylex and @stylexjs/unplugin 0.19.0 deps ([7a16e31](https://github.com/nolotus/bun-nolo/commit/7a16e31c44c0342e93ad6d600c96e13fab16ea1f))
* **stylex:** 政策页三页试点迁移至 policyPageStyles ([f0cccfa](https://github.com/nolotus/bun-nolo/commit/f0cccfa9995d4d26b7e711d6d4bd595151e74a38))
* **tui:** add /auto <on|off> session switch to skip permission confirms ([a332e85](https://github.com/nolotus/bun-nolo/commit/a332e8506f9e63a1f2e536e691247e5ac3646d77))
* **tui:** add ctrl+c copy/clear/exit safety, /copy command and accelerated scrolling ([330954a](https://github.com/nolotus/bun-nolo/commit/330954aed01544459609598fad720881b2d75a0f))
* **tui:** add native-feeling drag selection ([73ccc9c](https://github.com/nolotus/bun-nolo/commit/73ccc9ce6099bf9bc3841238cabcbc30d8dc5fd8))
* **tui:** add native-feeling drag selection ([b59e0f8](https://github.com/nolotus/bun-nolo/commit/b59e0f8bedb5fac35d61c713052717aa8bed78ff))
* **tui:** follow terminal-native colors ([6c0dfa4](https://github.com/nolotus/bun-nolo/commit/6c0dfa4419d23e23d8f34201df4d554322013179))
* **tui:** local turn rendering for slash command echo ([202e71a](https://github.com/nolotus/bun-nolo/commit/202e71a076f8ca13feb3ffcf31d552de569cf9d9))
* **tui:** markdown 表格改为真实终端表格渲染 ([e340736](https://github.com/nolotus/bun-nolo/commit/e3407368cdad592df41d8ec2726f7514f97e7c48))
* **tui:** smooth terminal window resize with coalescing and line-count caching ([e780d02](https://github.com/nolotus/bun-nolo/commit/e780d029c9ed3bbf753596f5cf08ed1142035dda))
* **tui:** 增加 Markdown 数学公式终端渲染 ([61762b9](https://github.com/nolotus/bun-nolo/commit/61762b97e07f64949c494a2f6cd24dfbf2e3d221))
* **usage:** split usage stats by billing category (platform vs subscription) ([6a6ed41](https://github.com/nolotus/bun-nolo/commit/6a6ed41ff04d43d17dac9f03d784d46d465d3dcc))
* **verify:** add Linux desktop artifact and CLI bundle verification ([a950f54](https://github.com/nolotus/bun-nolo/commit/a950f54e8823b54af3e13d0ed91f7a7afa9fe4b8))
* **vision:** add image preprocessing pipeline for text-only LLMs ([9018fa0](https://github.com/nolotus/bun-nolo/commit/9018fa0e7ab0eefcfdccc03894d1dcdf40eccbb3))
* **vision:** add image preprocessing pipeline for text-only LLMs ([0ca3383](https://github.com/nolotus/bun-nolo/commit/0ca33833248188385ed3fb615c0fc5eb89fe3922))
* **vision:** switch image preprocessor to Qwen 3.7 Flash via OpenRouter ([131a9e4](https://github.com/nolotus/bun-nolo/commit/131a9e4b94c5b1681ab286196236996dc990544b))

### Bug Fixes

* **agent-form:** i18n for knowledgeTools tab + subscription preset restore on edit ([f430c71](https://github.com/nolotus/bun-nolo/commit/f430c71e1e1f6b292f82d82c052420c618341643))
* **agent-form:** i18n for knowledgeTools tab + subscription preset restore on edit ([367a38f](https://github.com/nolotus/bun-nolo/commit/367a38fe24c8398fd89f16a60c68902b146541f7))
* **agent-form:** use existing AgentPublishDialog + fix source contract tests ([46b7fef](https://github.com/nolotus/bun-nolo/commit/46b7fef9d9ac4aeddf08e49f5d7bfdb603ff161c))
* **agent-runtime:** bridge abort signal and enforce runtime module isolation in quickjs spike ([ef6d17f](https://github.com/nolotus/bun-nolo/commit/ef6d17fde8ee177264c018acc00806b1340a77d9))
* **agent-runtime:** content-address spill filenames to restore prefix caching ([4667976](https://github.com/nolotus/bun-nolo/commit/46679769a5b5ee69e76bde4a2e297bd8888ba044))
* **agent-runtime:** evaluate destructive shell guard in executeLocalToolWithPolicy ([8b8bea2](https://github.com/nolotus/bun-nolo/commit/8b8bea2a5d52347c8f7880dc3ff71ab49e050e82))
* **agent-runtime:** guarantee user turn prefix before Gemini function calls ([3198c6a](https://github.com/nolotus/bun-nolo/commit/3198c6a44ba8698d41bd95e72b01416773aeb882))
* **agent-runtime:** handle CRLF line endings in SSE frame boundary ([5c8011f](https://github.com/nolotus/bun-nolo/commit/5c8011fb7f429cc6b7a7d4dc7fe03869f40f93f9))
* **agent-runtime:** isolate cursor workspace primitives ([ab81bfa](https://github.com/nolotus/bun-nolo/commit/ab81bfa811627d8a4244e401a856fca93d7d1dd6))
* **agent-runtime:** keep upstream Codex error structure so 429 cooldown is accurate ([52fbb1f](https://github.com/nolotus/bun-nolo/commit/52fbb1ffe5e46a03716f39805db6de3e93f5febb))
* **agent-runtime:** merge cursor workspace boundary ([6fc95be](https://github.com/nolotus/bun-nolo/commit/6fc95be87cef410a3bd6a90db4ce536984331a28))
* **agent-runtime:** normalize Gemini tool turns and hoist image preprocessing ([fc2c267](https://github.com/nolotus/bun-nolo/commit/fc2c26737e553ca7bb7a4760edea96f245b22461))
* **agent-runtime:** normalize Gemini tool turns and hoist image preprocessing ([3bdf3c9](https://github.com/nolotus/bun-nolo/commit/3bdf3c95567353b381e73ae51e589ead5d620c88))
* **agent-runtime:** normalize Responses tool call arguments ([9a1420e](https://github.com/nolotus/bun-nolo/commit/9a1420e6ce767f5469b62d12d151399954b6c859))
* **agent-runtime:** parse platform chat completion body and SSE chunks by payload shape ([d8e52b3](https://github.com/nolotus/bun-nolo/commit/d8e52b3b83541c9bc52a923ba65f8ff773393e09))
* **agent-runtime:** preserve local run results and streaming output ([4165aa2](https://github.com/nolotus/bun-nolo/commit/4165aa205025840fa0dcca681f509e1eabc15184))
* **agent-runtime:** replace Buffer.from with atob/btoa for browser compat ([5baef5f](https://github.com/nolotus/bun-nolo/commit/5baef5ff9c29eaf41b574e701ab6f18816fe7c56))
* **agent-runtime:** restore internal workspace primitives for cursor exec and app search ([5871fd2](https://github.com/nolotus/bun-nolo/commit/5871fd2c9ebfd2a3f4f8351650deb7e81d838c6c))
* **agent-runtime:** split base64 constants to avoid GitHub secret scanning ([574b427](https://github.com/nolotus/bun-nolo/commit/574b4279c163d77827b70d031a69f7aac81fada1))
* **agent-runtime:** stream Gemini OAuth responses in TUI without full-batch delay ([21a2657](https://github.com/nolotus/bun-nolo/commit/21a265740570394d7989e72b2f909049535089e2))
* **agent-runtime:** support custom provider OpenAI Responses wire and endpoint resolution ([ac34a10](https://github.com/nolotus/bun-nolo/commit/ac34a109cb6b021298a61c7aea79b90ae76c52d8))
* **agent-runtime:** surface SKILL.md frontmatter YAML failures and repair nolo-plan indentation ([38e1427](https://github.com/nolotus/bun-nolo/commit/38e1427cd9d29091e45551937615ce42b2ea3b5f))
* **agent-runtime:** transient 守卫下沉进 processRegistry.kill() ([53556fb](https://github.com/nolotus/bun-nolo/commit/53556fbf44d596c1073fe231c653b4b9a709ae1a))
* **agent-runtime:** 平台 Responses 线误发 stream_options.include_usage 致上游 400 ([86c2d6a](https://github.com/nolotus/bun-nolo/commit/86c2d6abdec191c19521d4a2392f3f6dd90fd459))
* **agent-runtime:** 收紧 ask_user 触发判据，止住把执行决策推给用户 ([de76b79](https://github.com/nolotus/bun-nolo/commit/de76b79de1c9cc2a9c23effd7190d7c97161b1a0))
* **agent:** allow reasoning-only empty turns to repair up to cap ([aab9037](https://github.com/nolotus/bun-nolo/commit/aab9037cb8fc3dba6b74db59f7cae404eaf0a855))
* **agent:** expose 429-unavailable agents via unavailableAgents in listAgents ([cd74892](https://github.com/nolotus/bun-nolo/commit/cd748920850221603307cc5c3df81d97a1bd1a56))
* **agent:** follow-ups 两卡——loop.test 考古修绿 + 版本闸门三层 detail 贯通 ([57da67d](https://github.com/nolotus/bun-nolo/commit/57da67d7922d9a9b111039fc01cd002e853228e2))
* **agent:** glm-5.3-flash 托管线补 minClientVersion 客户端版本闸门 ([938a017](https://github.com/nolotus/bun-nolo/commit/938a0178182b202d8730577511672d86b50abf1f))
* **agent:** include private agents in expert discovery ([bbfeeec](https://github.com/nolotus/bun-nolo/commit/bbfeeec0649e907dc56d050086c40af8a25ab354))
* **agent:** listAgents 默认精简投影，防止 agentKey 被截断丢失 ([7b40454](https://github.com/nolotus/bun-nolo/commit/7b4045444bc7bdbc4738a2b6a66b93b648e9732f))
* **agent:** read dialog in-process to bypass LevelDB lock in TUI mode ([a5806b5](https://github.com/nolotus/bun-nolo/commit/a5806b50254c1ef92222a3e959453a9e82d6d77b))
* **agent:** stream reasoning deltas to TUI on direct openai-compatible path ([fe5e3ba](https://github.com/nolotus/bun-nolo/commit/fe5e3bae5651980cd2a34f0118b46be1f381541b))
* **agent:** subscription agent create/edit — cliProvider schema rejection + key configured state + ollama key format hint ([3549cbc](https://github.com/nolotus/bun-nolo/commit/3549cbc17495353ad4b107362b2b0fe93c03a6ef))
* **agent:** support images for text-only models across web, desktop, rn and tui ([47ce781](https://github.com/nolotus/bun-nolo/commit/47ce781cfaa320a06eb32d40cb08ab0981b0d112))
* **agent:** 客户端版本闸门——旧客户端用不了的新模型明确拒绝并提示升级 ([35b29cb](https://github.com/nolotus/bun-nolo/commit/35b29cbfa10a8fa30035d102ec2fcd661c708a77))
* **agent:** 平台托管 K3 本地直连 quirk 缺失与 usage provider 双出口统一 ([853dbdd](https://github.com/nolotus/bun-nolo/commit/853dbdd5ec477c39a39816319c3f2a833181f7e7))
* **agent:** 流截断语义三分——reasoning 落盘、失败轮可观测、半截输出告警 ([f870afb](https://github.com/nolotus/bun-nolo/commit/f870afb3cb82d4f76864e9d7f32992f5ac0e1d7c))
* **agent:** 自建 agent 在 CLI --safe 输出中丢失 agentKey ([99eba46](https://github.com/nolotus/bun-nolo/commit/99eba461867486a1d8fe895ddeabda58ce7deb85))
* **ai:** align DeepSeek peak/off-peak billing with weekend all-day off-peak ([e947ba1](https://github.com/nolotus/bun-nolo/commit/e947ba14dbed4cc4bb206f9c0d84a9ff2fc2d06a))
* **ai:** mark GLM 5.3 and GLM 5.3 Flash as vision-capable and normalize aliases ([d27cdb4](https://github.com/nolotus/bun-nolo/commit/d27cdb40aa925937b77fe5614f359ea836776c03))
* **ai:** show provider reasoning effort options ([49ae066](https://github.com/nolotus/bun-nolo/commit/49ae066dfbd2cb508b645b1163c6b01c3e868e89))
* **ai:** unify provider lookup map and support opencode catalog models ([0335a90](https://github.com/nolotus/bun-nolo/commit/0335a90fc359a363e3f8ecb1ddc50ff735d055d2))
* **ai:** unify provider lookup map and support opencode catalog models ([b20dea8](https://github.com/nolotus/bun-nolo/commit/b20dea81bdbbf96042b30f977499ed18c2b20fba))
* **ai:** 修复 listAgents 大量 agent 缺失 agentKey 导致无法派发 ([aa32f1e](https://github.com/nolotus/bun-nolo/commit/aa32f1e7a35fce851ba0a3fb12501e4734c71716))
* **ai:** 修复 listAgents 大量 agent 缺失 agentKey 导致无法派发 ([5867f46](https://github.com/nolotus/bun-nolo/commit/5867f46184de71ab98758f74590f4770b4d7ab52))
* **app:** bypass identity re-export for useDeleteOwnAccountFlow ([80887e6](https://github.com/nolotus/bun-nolo/commit/80887e6f8ff549a272d805e6e33e1cc47fc6651e))
* **app:** bypass identity re-export for useDeleteOwnAccountFlow ([1ab7fc7](https://github.com/nolotus/bun-nolo/commit/1ab7fc719e488e8e1324ee67205d8b955e4ea7c6))
* **app:** guard against circular import TDZ in reducer map ([6cd159d](https://github.com/nolotus/bun-nolo/commit/6cd159d4ed0c71dee2d1112b3bdfb0613fa80547))
* **app:** guard against circular import TDZ in reducer map ([120342c](https://github.com/nolotus/bun-nolo/commit/120342cd96c9734c31f9631be3cb10dbf5289f8f))
* **app:** 修复冲浪 widget 永远加载问题 ([e1ec894](https://github.com/nolotus/bun-nolo/commit/e1ec89438beca06b33d3664afc76005a1434be70))
* **auth:** make ledger hash canonicalization deterministic across hosts ([1d94211](https://github.com/nolotus/bun-nolo/commit/1d94211044618bf24b8ccc22cf994f2f76c398d9))
* **auth:** reorganize usage management page with tabs and fix table height clipping ([3db6a1e](https://github.com/nolotus/bun-nolo/commit/3db6a1e730acd1e12d43817485ca9b60cb95ec00))
* **auth:** 欠费账号不再被鉴权层拦截，只读查询对欠费用户开放 ([741a8a4](https://github.com/nolotus/bun-nolo/commit/741a8a4fc1255e43f66926e5c549a2c33ee2ae90))
* **billing:** dedupe dialog usage projection ([e1cd922](https://github.com/nolotus/bun-nolo/commit/e1cd922e3931aebfcd3dec0b140df74722a4d999))
* **billing:** resolve [Failed to save message] on quick-chat by falling back agentId to dbKey ([ee51916](https://github.com/nolotus/bun-nolo/commit/ee51916d9dc0eb0da1ead05cb47a68929dc8e0ac))
* **billing:** unify multiplier to 8, guard stats idempotency, and filter 429 agents ([5e292ab](https://github.com/nolotus/bun-nolo/commit/5e292abaf31c03e1f06880c272ec3d06b1624438))
* **billing:** unify streaming usage requests across providers ([ab759af](https://github.com/nolotus/bun-nolo/commit/ab759af00af31778e2fae58a5f593d3091920fd3))
* **billing:** 分离 SSE billing 帧与 usage 帧，修复 TUI context chip 不更新 ([93ea92b](https://github.com/nolotus/bun-nolo/commit/93ea92b306893c827c7887ae46e3344b67ccda78))
* **billing:** 分离 usage provider 与计费 provider，修复平台 hosted 计费漏记 ([5705bde](https://github.com/nolotus/bun-nolo/commit/5705bde5fd3484c81f6e0f71061ba2b698d8ab0f))
* **billing:** 平台 chat proxy 下发 usage.cost 供 TUI 显示实时积分 ([c9bb88a](https://github.com/nolotus/bun-nolo/commit/c9bb88aa33aa471055d802e6ceddee2fdbdacc7c))
* **billing:** 账本 append 加 CAS 校验防并发断链 + 断裂修复脚本 ([49e53f5](https://github.com/nolotus/bun-nolo/commit/49e53f515e63bc8a8f82d2dd6bb38284c2583fa8))
* **chat-proxy:** 内置 agent 路由由服务端定夺，删掉 provider=nolo 的兜底 key ([619c390](https://github.com/nolotus/bun-nolo/commit/619c390288a81d57fd2bd3abd0eaeac426763d79))
* **chat:** accept either wire format on the chat.completions proxy path ([94d3fd3](https://github.com/nolotus/bun-nolo/commit/94d3fd31276613cfa480619540bcc7d4dc8923ee))
* **chat:** accept either wire format on the chat.completions proxy path ([865bc69](https://github.com/nolotus/bun-nolo/commit/865bc697e31213b33f3fba251475426ea7be4417))
* **chat:** ensure stop button always visible during generation and soften compliance footer ([00e1a66](https://github.com/nolotus/bun-nolo/commit/00e1a665808f84ae0245d70bafc991aede628dcb))
* **chat:** preserve upstream error structure across providers and read gRPC retryDelay ([9d06752](https://github.com/nolotus/bun-nolo/commit/9d06752ada105bd40fb83f646b92f6efb688aafb))
* **chat:** remove duplicate activeControllers variable declaration ([ff75c0e](https://github.com/nolotus/bun-nolo/commit/ff75c0eccda0c14899b6880dd4bca152112eaa3b))
* **chat:** renest Responses-wire tools for chat.completions upstreams ([2b407b7](https://github.com/nolotus/bun-nolo/commit/2b407b7bafed16ecc90e48f6720b3466dfa4bddb))
* **chat:** renest Responses-wire tools for chat.completions upstreams ([0ee241a](https://github.com/nolotus/bun-nolo/commit/0ee241a886084dc66d3eb5000180bc5ed8fb0d50))
* **chat:** sanitize outbound text content to prevent UPSTREAM_400 ([82bcb09](https://github.com/nolotus/bun-nolo/commit/82bcb0960b1dae8bc9b5145e324ad64dacc2067f))
* **chat:** stabilize platform proxy critical path ([ac58f2c](https://github.com/nolotus/bun-nolo/commit/ac58f2c798ae130750bebd954e93f648ef309050))
* **chat:** stabilize platform proxy critical path ([dd89d84](https://github.com/nolotus/bun-nolo/commit/dd89d84bf541650511b55cbae173242521c2dbb9))
* **chat:** support deepseek legacy provider pricing and inline model switcher on error ([7c5d734](https://github.com/nolotus/bun-nolo/commit/7c5d7346ac37fd92021536aef394bc91042ec27c))
* **chat:** suppress composer enter on active modal and restore focus on turn finish ([e5716aa](https://github.com/nolotus/bun-nolo/commit/e5716aa5116bf4764e10b9180b16704684d53ec7))
* **chat:** surface real upstream cause in PLATFORM_LLM_BUSY errors ([4a61d73](https://github.com/nolotus/bun-nolo/commit/4a61d7355dca1e53de976e8802eb84813ad022ef))
* **chat:** wire history sanitizer into responsesAdapter for /switch replay ([4c26ea7](https://github.com/nolotus/bun-nolo/commit/4c26ea70eec2f95cfb04cf1a2a5d0168b3f383c8))
* **chat:** 历史截断轮归一化 trim 加固与半截正文轮边界沉淀 ([651d0f9](https://github.com/nolotus/bun-nolo/commit/651d0f9d156de11d8353bf820148984948247005))
* **chat:** 历史截断轮的 reasoning_content 装载期归一化，打通思考折叠展示 ([c4c71a5](https://github.com/nolotus/bun-nolo/commit/c4c71a57dcad9ff23cdea890f22164b947d139ae))
* **cli:** audit and guard agent-selection writes ([bc74b90](https://github.com/nolotus/bun-nolo/commit/bc74b9018ff86f343db4b37d0d3179f8ade6bbf8))
* **cli:** classify provider HTTP failures by status instead of generic credential hint ([8b31067](https://github.com/nolotus/bun-nolo/commit/8b31067504e4b08272d9d61a6231c0d6e2a2c002))
* **cli:** classify provider HTTP failures by status instead of generic credential hint ([a366e41](https://github.com/nolotus/bun-nolo/commit/a366e41aa2b9b4d5e2d7bb56bc8f5e6b18deff03))
* **cli:** complete resetHistoryFrameDiffCache import in readlineWorkspace ([a46aa15](https://github.com/nolotus/bun-nolo/commit/a46aa15e2d441058630778420c2defda28fc5ca9))
* **cli:** custom agent 无 credentialRef 时 429 冷却落盘，恢复 cooldown gate ([8b80c64](https://github.com/nolotus/bun-nolo/commit/8b80c64b0cbc48853fe852ec25997dcc69f568a5))
* **cli:** dialog read falls back to NOLO_HOME data dir, lock errors stay distinct ([793e38d](https://github.com/nolotus/bun-nolo/commit/793e38d5f57a671a0a5f8a2c6f25d51ec7780c71))
* **cli:** guard TTY-only reset sequence in restoreAltScreen ([b2e58c5](https://github.com/nolotus/bun-nolo/commit/b2e58c565a41acc50a83dd114ed0fcf0832e5f8b))
* **cli:** guard TTY-only reset sequence in restoreAltScreen ([2921b8d](https://github.com/nolotus/bun-nolo/commit/2921b8d3b34c3f0374cd817d73836776cfa38e66))
* **cli:** include manifest-less relative sources in publish artifacts ([e5a66be](https://github.com/nolotus/bun-nolo/commit/e5a66be93f155e8b69d99342f6b4cb2c9865e341))
* **cli:** key 429 cooldown by credential so it actually persists ([da0d70a](https://github.com/nolotus/bun-nolo/commit/da0d70ab046a85120f0a6d7ebe65700643f3dd61))
* **cli:** make Windows self-update safe ([1694ac2](https://github.com/nolotus/bun-nolo/commit/1694ac29a84593e9b57437a239d6dd343687dcef))
* **cli:** migrate compactDialog to shared compaction module (P0.5 cleanup) ([50f2929](https://github.com/nolotus/bun-nolo/commit/50f2929bfe6bf56cd1207ed58db877b76216a27b))
* **cli:** oversample picker dialog query before scheduled filter ([7e89e38](https://github.com/nolotus/bun-nolo/commit/7e89e38c7453d2d1a07e2b9592b4506ecf4b79ef))
* **cli:** pass dialogKey to getConvMsgs and cap dialog list query ([01dff1e](https://github.com/nolotus/bun-nolo/commit/01dff1e1ebd2ab51c8290b021a560da41e311e25))
* **cli:** pass through usage for claude/antigravity OAuth branches ([6c4dc7a](https://github.com/nolotus/bun-nolo/commit/6c4dc7a5f94c2716991535b4a8586229af80607d))
* **cli:** persist 429 cooldown on the openai-compatible and platform-proxy paths ([803cb94](https://github.com/nolotus/bun-nolo/commit/803cb94c7bb583e78638957cfef1831c1ee3f6d0))
* **cli:** persist 429 cooldown on the openai-compatible and platform-proxy paths ([5cec9b9](https://github.com/nolotus/bun-nolo/commit/5cec9b99f8c97e5943280b23c4d8f3cdfe9da878))
* **cli:** prevent history line overlap by isolating renderHistory to alternate screen ([0d17677](https://github.com/nolotus/bun-nolo/commit/0d17677b35cfe251c1f31ea8bb3834aeb83e2c87))
* **cli:** prevent history line overlap by isolating renderHistory to alternate screen ([502de4b](https://github.com/nolotus/bun-nolo/commit/502de4bdb5ee1f049cae66fef93338cef304d3ba))
* **cli:** re-resolve antigravity oauth token per request and retry once on 401 ([dbd4b48](https://github.com/nolotus/bun-nolo/commit/dbd4b48164c3e5f5cebabc0b74e7efd3ebc74574))
* **cli:** readDialog 失败输出 attempts 明细与 next-step，读路径候选补本地 origin ([068a328](https://github.com/nolotus/bun-nolo/commit/068a328bbcb79c155bc237689354e5b86dd1daa2))
* **cli:** readDialog 本地命中不再因冗余 dbKey 偏差被丢弃 ([339a3b0](https://github.com/nolotus/bun-nolo/commit/339a3b079314b142fd46ea9189446a7eb7bdeff3))
* **cli:** remove incorrect PKCE from antigravity OAuth flow ([9e273ed](https://github.com/nolotus/bun-nolo/commit/9e273ed77e13e076ce9b1ca5182763e102fea29a))
* **cli:** run 报告默认不写盘，supervise/环境变量按需生成 ([7e4b560](https://github.com/nolotus/bun-nolo/commit/7e4b5609fd0569d0f68f071f7a5365d688abd6c1))
* **cli:** run 验收报告补子 agent 产出与结果指引，门控误导性 git 摘要 ([ccccb0d](https://github.com/nolotus/bun-nolo/commit/ccccb0d4e267dfb61c566c22cef4b189c046b9af))
* **cli:** self-heal mid-stream upstream deaths instead of failing the turn ([a1173b7](https://github.com/nolotus/bun-nolo/commit/a1173b73aae2429c588038eda06c3ec1b142a9e9))
* **cli:** self-heal mid-stream upstream deaths instead of failing the turn ([b0c6169](https://github.com/nolotus/bun-nolo/commit/b0c6169b8978010dca0188a5160807c7dad77258))
* **cli:** terminate agent-run process group and confirm exit before marking killed ([eb0c93f](https://github.com/nolotus/bun-nolo/commit/eb0c93f012526aa13218336a21ac85d70ba5f85b))
* **cli:** 修复 429 冷却把可用凭证锁死的三个缺陷 ([2208486](https://github.com/nolotus/bun-nolo/commit/220848659a8061e24f41644873c6e19e1f749ce3))
* **cli:** 后台 run 输出被截断时结算为 failed，不再假成功 ([95b33be](https://github.com/nolotus/bun-nolo/commit/95b33bea0fc8950eaf6197c9c5ca0544ea61ab78))
* **cli:** 后台子进程入口存在性校验，坏入口回退默认解析 ([53b0b11](https://github.com/nolotus/bun-nolo/commit/53b0b11b74b86edc68126798ef8ace0bd6539c5c))
* **cli:** 移除 TUI auto→flash 档位显示残留 ([44118e9](https://github.com/nolotus/bun-nolo/commit/44118e99d656d4789468527d145d682c86b37817))
* **cli:** 移除从未生效的 native optionalDependency，修复 alpha 部署阻塞 ([0290dc7](https://github.com/nolotus/bun-nolo/commit/0290dc713c755987c28ad00690e47368a037bffd))
* **cloud:** resolve cloudLazy bare specifiers via static import map ([723a24e](https://github.com/nolotus/bun-nolo/commit/723a24ed7dab79b0a3e044402c9a36f2815d1022))
* **context:** add lastCompactedTokenCount guard against compaction death spiral (P0-1) ([d5f8718](https://github.com/nolotus/bun-nolo/commit/d5f8718b14fb7cda8a55e8d5a79980625309e6e5))
* **context:** add staleReplayGuard to server-side summary injection + inherit compression state in web fork ([7740840](https://github.com/nolotus/bun-nolo/commit/7740840f859e6654768eca28eb8943f601b53122))
* **context:** estimate message tokens from content + tool_calls, not completion_tokens ([625c583](https://github.com/nolotus/bun-nolo/commit/625c5838977174448203d858e9c4e6e4fbff5580))
* **context:** fix TypeScript type error from C2+D1 interaction (review BLOCK fix) ([8aef384](https://github.com/nolotus/bun-nolo/commit/8aef384c7d561505e40fb2b02e2ea1f65cc46e14))
* **context:** honor persisted stub across non-compaction turns and stop double-counting stubbed savings ([98ecf26](https://github.com/nolotus/bun-nolo/commit/98ecf262390ab688ab81f2392814d07ea93c8651))
* **context:** treat malformed schema version as invalid summary ([7f2573d](https://github.com/nolotus/bun-nolo/commit/7f2573d43712330fbb920e8a3385ab2dc4972b29))
* **context:** wire invalid_summary reason and event-only token numbers ([a92840f](https://github.com/nolotus/bun-nolo/commit/a92840f1ed95e4563a26c7c115ecd8d1d6df1c5c))
* **core:** Qwen 预处理器归为 internal，修复 catalog↔seed 一致性红测试 ([4964f9b](https://github.com/nolotus/bun-nolo/commit/4964f9b46f41cf8dbe9afc1758edb5b58fc37356))
* **database:** fail fast when the LevelDB lock is still held ([70e12dc](https://github.com/nolotus/bun-nolo/commit/70e12dc5ca299201fdcbe7328e652cbc2eaf910f))
* **db:** add DataType.AGENT and AUTOMATION to write VALID_TYPES ([08d6c4e](https://github.com/nolotus/bun-nolo/commit/08d6c4e74e9637f3f308b9717122b135b457ffbf))
* **db:** narrow preset-agent ownership exemption to single-field userId patch ([87287b7](https://github.com/nolotus/bun-nolo/commit/87287b7f3892417efb2a4f910e04944c6014f323))
* **db:** narrow preset-agent ownership exemption to single-field userId patch ([1fb356d](https://github.com/nolotus/bun-nolo/commit/1fb356dcce4cde65793b125bad55dca53cb6648a))
* **deploy:** 部署窗口不再把「存储不可用」判成「账号无效」，并消灭 canary 提前进场 ([e198fa7](https://github.com/nolotus/bun-nolo/commit/e198fa7f1628a676def5f4c069f1f5922ce181eb))
* **desktop:** extract empty assistant repair constants to isolate web bundle dependencies ([d3673b9](https://github.com/nolotus/bun-nolo/commit/d3673b9b10fb9a8ce80f855d4a2fd328d3f06a93))
* **form:** react-aria TextField controlled value/onChange + Playwright e2e matrix ([55fd747](https://github.com/nolotus/bun-nolo/commit/55fd7474fdc378935d5389079473e105a2fb5b14))
* **identity:** authReducer local returns {} not null — fixes SSR hydration ([e8804e8](https://github.com/nolotus/bun-nolo/commit/e8804e8e902b34df290d92b5080fa1d13cfb1e87))
* **identity:** preserve latest identity seam during integration ([8d05990](https://github.com/nolotus/bun-nolo/commit/8d05990047a303a3a4130e6fb90cfbbe480a0203))
* **identity:** route app store token read through identity public contract ([2901fa8](https://github.com/nolotus/bun-nolo/commit/2901fa80a7c4a81b96f4ec0bffe36b81ebcd3f6e))
* **life:** exclude non-billable usage from cache savings (US-3.4) ([193b1ed](https://github.com/nolotus/bun-nolo/commit/193b1ede9de073eca54b30041e4b65c7a53f4924))
* **memory:** CLI local/auto mode now queries remote memory first ([36dbd9d](https://github.com/nolotus/bun-nolo/commit/36dbd9d3372c8ca0129fc831470581abeb9db316))
* **memory:** inject memory overlay into TUI dialog ([355a22b](https://github.com/nolotus/bun-nolo/commit/355a22b6ef397b1a0bd1dc02b3a86f1eade50cb4))
* **memory:** stale comments + migration script uses contentKeyInput helper ([90da1b8](https://github.com/nolotus/bun-nolo/commit/90da1b806d3e427bae2c114db5f28e435ada94b9))
* **memory:** stale comments + migration script uses contentKeyInput helper ([0dd4ae1](https://github.com/nolotus/bun-nolo/commit/0dd4ae1763b227fb1c7e5315986d5ea05bb84e48))
* **mirror:** rewrite auth imports to identity public contract in open-source projection ([1437bde](https://github.com/nolotus/bun-nolo/commit/1437bde1f4a312158fcc516f928a5d60bc602cb0))
* **models:** GLM Flash contextWindow 修至官方精确值并钉死缓存命中计费语义 ([336cf37](https://github.com/nolotus/bun-nolo/commit/336cf3753e459ce6c9385a58080a5b9db218ff4e))
* **models:** 修正 GLM Flash 平台托管模型 context 窗口与 TUI credits 单位换算 ([be18e4f](https://github.com/nolotus/bun-nolo/commit/be18e4fa29d0848dfdfd13a5191a60d1e7cb123e))
* **nolo:** update builtin agent model ([7429c3f](https://github.com/nolotus/bun-nolo/commit/7429c3fd4d9dc8ae3b1b77ee2f6f8da388b5ca0c))
* **nolo:** web 展示层跟随代码托管的内置 agent 模型 ([18a22c0](https://github.com/nolotus/bun-nolo/commit/18a22c0c1185b8f0eceda01a050c53324639e0a0))
* **openai:** omit chat stream options from Responses requests ([f80af97](https://github.com/nolotus/bun-nolo/commit/f80af97e923318c7fa9866cba5b77052f49dcf7c))
* **openai:** translate legacy reasoning effort for Responses API ([610593c](https://github.com/nolotus/bun-nolo/commit/610593c90956f2b276d9ed16aab04ec2bc2fcf4e))
* **orchestration:** lease-based subagent run claim to eliminate duplicate terminal wake ([04d5d7c](https://github.com/nolotus/bun-nolo/commit/04d5d7c5f0e0a295925ee90b81b382277c6a0444))
* **orchestration:** strict lock mode for claimRunRecord to prevent concurrent token race ([010f4ad](https://github.com/nolotus/bun-nolo/commit/010f4adcd110498bd27027c967eee33e0fe8261b))
* **pricing:** align credits with USDx8 rate and promote Gemini 3.7 Flash ([7746361](https://github.com/nolotus/bun-nolo/commit/774636170e991526db76de7fe4b4213452e37ba8))
* **release:** resolve remaining mirror TS2307 missing module errors ([741a1d1](https://github.com/nolotus/bun-nolo/commit/741a1d1ff330a3d6d2b02569f08962c7b0b31b26))
* **release:** restore InviteModal + SpaceInvite (auth/routes → core/authRoutes) ([5c26779](https://github.com/nolotus/bun-nolo/commit/5c267795d045e1280a6a620b1c7d2a9d8ecf7a00))
* **release:** restore remaining decoupled pages for desktop build ([2f8a497](https://github.com/nolotus/bun-nolo/commit/2f8a4979337d31749d849cd9a48d29f2b1b0a2ec))
* **release:** restore semantic-release changelog generation ([5265957](https://github.com/nolotus/bun-nolo/commit/5265957604ad45f10a5612d7dc333115e51f2a44))
* **release:** tolerate npm package processing delay ([43df49e](https://github.com/nolotus/bun-nolo/commit/43df49e841f5b8f11d84859b507169fed8f42827))
* **release:** treat equal CLI version as idempotent no-op ([46eec17](https://github.com/nolotus/bun-nolo/commit/46eec174b7396df710a2fed0ad9bd8cd8e65e438))
* **release:** unblock CLI build — restore db.ts, serverStoreFactory, oauthProviders ([2455406](https://github.com/nolotus/bun-nolo/commit/245540648ea476469a0c15323f4911d93909eb22))
* **render:** 声明 sucrase 运行时依赖，修复 lockfile 重建后 build-web 失败 ([e69be03](https://github.com/nolotus/bun-nolo/commit/e69be03db06440d857e44a692096102100850d1b))
* resolve contract-test batch (provider presets, icon dep, stub, assertions) ([bfe8d59](https://github.com/nolotus/bun-nolo/commit/bfe8d59e01a0a78eff05e4413d24c3d35d116c43))
* resolve contract-test batch (provider presets, icon dep, stub, assertions) ([0825a1c](https://github.com/nolotus/bun-nolo/commit/0825a1cd361668a9fa7eb4088c82b4221a442c83))
* **routing:** 路由钩子 SSR-safe 化，修复 /agents SSR 500（StyleX 迁移事故收尾） ([efd5aa7](https://github.com/nolotus/bun-nolo/commit/efd5aa740f17b213522e1bcb4d7656c15048b0ee))
* **runtime:** keep local state under NOLO_HOME so tests stop writing the real home ([e7d1f88](https://github.com/nolotus/bun-nolo/commit/e7d1f88378857377607d2ec76b8704c6df78a03d))
* **runtime:** length 截断时把 reasoning 尾部落盘，不再整轮丢失 ([23909e5](https://github.com/nolotus/bun-nolo/commit/23909e5228c4c7ce24220790b479c8351fa69faf))
* **security:** ssr-selfcheck 端点部署级 token 门控 + routing 降级可见性 ([f11200a](https://github.com/nolotus/bun-nolo/commit/f11200ac9e66046784a7a4e8307a0b8dfbc5420e))
* **seed:** 修复出图模型定价查询崩溃并将公共档 seed 定义收敛至 core 唯一真值 ([ece9b66](https://github.com/nolotus/bun-nolo/commit/ece9b66e43fc0a9ad5d29ad9df3a8e03e7f50ea6))
* **server:** guard daily token stats keys from client overwrite and maintain server-authoritative projections ([91c2401](https://github.com/nolotus/bun-nolo/commit/91c2401bce336de2c92593f39f3fd4e90b7a7e4f))
* **server:** pass --conditions=nolo-cloud to server and probe launches ([ada0ba3](https://github.com/nolotus/bun-nolo/commit/ada0ba383277306bed4516ee02e341e10b7caa73))
* **server:** SSR 渲染 bundle 预编译，修复 StyleX 上线引发的全站 500 ([b2c1dd9](https://github.com/nolotus/bun-nolo/commit/b2c1dd9c23d6b6b1745281725618ed5497f78a54))
* **server:** update all server imports to use desktop-runtime package ([02dd909](https://github.com/nolotus/bun-nolo/commit/02dd9098b2665dd0ef2e3b6b74870a5619517ce5))
* **space:** isolate membershipFetchCache across tests to restore fail-closed behavior ([64cff90](https://github.com/nolotus/bun-nolo/commit/64cff90d09072204fa934292f7e288a203d82422))
* **space:** isolate membershipFetchCache across tests to restore fail-closed behavior ([af17fe7](https://github.com/nolotus/bun-nolo/commit/af17fe7ddcd0d4d95d79afc52ab60e78ebe5f5d0))
* **space:** isolate membershipFetchCache across tests to restore fail-closed behavior ([98d4a78](https://github.com/nolotus/bun-nolo/commit/98d4a78d41c7370b36f14abb60288c7f6cac3912))
* **ssr:** bypass identity/authReducer condition split to prevent auth:null ([fb2376e](https://github.com/nolotus/bun-nolo/commit/fb2376eac07ed30d03182092d9e02c97c95b6ca3))
* **ssr:** guard App useUserId with useHasMounted to prevent hydrate mismatch ([32e2faf](https://github.com/nolotus/bun-nolo/commit/32e2faf9c0e6cb3ba9bc71f57f5c4fdc4065e3ab)), closes [#root](https://github.com/nolotus/bun-nolo/issues/root)
* **ssr:** resolve circular import TDZ and login hydrate mismatch ([260eb77](https://github.com/nolotus/bun-nolo/commit/260eb77a61e6f7abf8f4be93b02884d3723dbd39)), closes [#root](https://github.com/nolotus/bun-nolo/issues/root)
* **stylex:** 关闭 CSS layers 并按对手实际特异性消解 292 条级联冲突 ([d15a59b](https://github.com/nolotus/bun-nolo/commit/d15a59b8e3c5bbc444cc8f8825c6bd0559303c82))
* **stylex:** 显式合并 stylex.props className 与手写 hook 类，修复 composer 裸样式回归 ([cd48dfe](https://github.com/nolotus/bun-nolo/commit/cd48dfe3999ffbfbc250461133550be457671d94))
* **surf:** 收口潮汐代理与冲浪数据边界 ([4785f14](https://github.com/nolotus/bun-nolo/commit/4785f14731e4f497c0e1d3237716b80795070750))
* **ts7:** ts7 类型检查下修复 core/scripts-dev gate ([30d5210](https://github.com/nolotus/bun-nolo/commit/30d52108b8867fb9a49223b923d086808fe8e1d0))
* **tui:** /pick 切换对话时清空对话累计积分，避免残留旧值 ([c33af41](https://github.com/nolotus/bun-nolo/commit/c33af414bf159fa0393b7160babac05b62d2eabc))
* **tui:** adopt standard 2D grid selection model and fix discontinuous highlights ([c869056](https://github.com/nolotus/bun-nolo/commit/c869056f72b0911e896249f1951bd7eb6e64b394))
* **tui:** adopt standard 2D grid selection model and fix discontinuous highlights ([5057f4f](https://github.com/nolotus/bun-nolo/commit/5057f4f2cb9b86ce0996e6757d766b5e9b144a50))
* **tui:** align assistant plain char index and breathing blank lines in source mapping ([f62450a](https://github.com/nolotus/bun-nolo/commit/f62450adc2286e6996960b68b0bb2e801ef439e5))
* **tui:** align assistant plain char index and breathing blank lines in source mapping ([3f7aa43](https://github.com/nolotus/bun-nolo/commit/3f7aa43571c82e11a360faf35088a4ce8db7a91d))
* **tui:** align mouse selection highlight and copy ([5eeee03](https://github.com/nolotus/bun-nolo/commit/5eeee03cbaea4cbeb307ac300a433631658da74f))
* **tui:** align mouse selection highlight and copy ([ff295b3](https://github.com/nolotus/bun-nolo/commit/ff295b39642ba80fe9b14290eb726f6abe50bc01))
* **tui:** ask_user 面板变高时逐增量滚动，避免覆盖上方消息 ([ebb8ec0](https://github.com/nolotus/bun-nolo/commit/ebb8ec0885412982c0bcbc850fcf98a1a8b220e6))
* **tui:** auto 模式透传 titlePatchPromise，LLM 总结标题刷新窗口标题 ([a33a479](https://github.com/nolotus/bun-nolo/commit/a33a47900ea04d936993c502a756429de243e2d3))
* **tui:** complete production promotion safety ([5d3f86e](https://github.com/nolotus/bun-nolo/commit/5d3f86efb132d99a225cfa2bd66dc4d20cfb8d91))
* **tui:** consume attachedImages after send to stop cross-turn image accumulation ([40aa0e9](https://github.com/nolotus/bun-nolo/commit/40aa0e9ec5e486502fa99e94dba240b3916ed1ee))
* **tui:** dock 面板发现宿主工具派发的本地 run ([4d03b58](https://github.com/nolotus/bun-nolo/commit/4d03b58184fe5244d87daaaffaa63ab3816df6d9))
* **tui:** drain composer decoder buffer when a modal closes ([8952280](https://github.com/nolotus/bun-nolo/commit/8952280c16e9874ffcc05616befdb15b000decf7))
* **tui:** drain composer decoder on ask_user close via workspace hook ([b149133](https://github.com/nolotus/bun-nolo/commit/b149133ee3d78faf2496a8d320d2e24616baf68e))
* **tui:** emit chat image preview in non-interactive (pipe) mode ([e6ef272](https://github.com/nolotus/bun-nolo/commit/e6ef272152a5715460b60d46d311101ce6a17047))
* **tui:** fix continuation row prefixWidth in wrapTranscriptLineWithLayout ([2acdf01](https://github.com/nolotus/bun-nolo/commit/2acdf01af2197f3d7ff6e5b4e1500f5a4819b01b))
* **tui:** fix continuation row prefixWidth in wrapTranscriptLineWithLayout ([6a6b302](https://github.com/nolotus/bun-nolo/commit/6a6b302c0267f2be5d2fb96774d410d8d2f79303))
* **tui:** fix separator hit-test and retain selection highlight on mouse release ([49a49de](https://github.com/nolotus/bun-nolo/commit/49a49de9e0816b3d74e89d2bb0770445bfdbbd0f))
* **tui:** fix separator hit-test and retain selection highlight on mouse release ([aa63ff7](https://github.com/nolotus/bun-nolo/commit/aa63ff76f423e17ee42e0fd81992fa6c9065012a))
* **tui:** harden mouse selection edge cases ([047af6d](https://github.com/nolotus/bun-nolo/commit/047af6d546bed57ef3192a94f2e02e49c91818d2))
* **tui:** harden mouse selection edge cases ([71f8810](https://github.com/nolotus/bun-nolo/commit/71f881030d76c7ed4bec57111bb90b7533207902))
* **tui:** include ollama-cloud in stream usage whitelist ([bbc3572](https://github.com/nolotus/bun-nolo/commit/bbc3572e5d5d49ab2bd189b8528fe6e8d8f79898))
* **tui:** make mouse selection character-precise ([cdbe6a1](https://github.com/nolotus/bun-nolo/commit/cdbe6a100e44fbe0a4a5586304bab20a04614f10))
* **tui:** make mouse selection character-precise ([3680943](https://github.com/nolotus/bun-nolo/commit/368094346593f6e46fc982a98682a84d804efcac))
* **tui:** markdown 表格 EA=A 宽度约定可配置（默认 narrow）+ 多行记录分隔线 ([7174a32](https://github.com/nolotus/bun-nolo/commit/7174a32ae2fe2eaebd4401b3f5d062e2e2972534))
* **tui:** markdown 表格 inline 标记跨行残留与 ambiguous 字符框线错位 ([a63c1f3](https://github.com/nolotus/bun-nolo/commit/a63c1f38a0a131423963884d76946366d2fb6cb1))
* **tui:** optimize flicker-free rendering, hardware cursor positioning and image summary ([a418a5f](https://github.com/nolotus/bun-nolo/commit/a418a5ffd3b8f55b014811a644e26de0b21a37cd))
* **tui:** remove redundant copy view ([56f72bb](https://github.com/nolotus/bun-nolo/commit/56f72bb504349e14ed136dc235e6b622881475f5))
* **tui:** remove redundant copy view ([00e3a1c](https://github.com/nolotus/bun-nolo/commit/00e3a1c42e9d10afb1af22b8a6a3c462ac313c3e))
* **tui:** render subagent completion wakes as compact assistant turns ([4c6e79f](https://github.com/nolotus/bun-nolo/commit/4c6e79f6ede41b240c73956d2d1600b40f5e46ee))
* **tui:** restore stable fullscreen behavior and text copying ([292351d](https://github.com/nolotus/bun-nolo/commit/292351dab921e59e5ebcdd0dc57381c93d5a7e00))
* **tui:** restore stable fullscreen behavior and text copying ([1972f80](https://github.com/nolotus/bun-nolo/commit/1972f80300dfed0da902aa062543aa0f7fd99e2f))
* **tui:** stop fullscreen history repaint on main screen ([262e382](https://github.com/nolotus/bun-nolo/commit/262e38208bda23ab583e7cb3c78ab0e42b8a920d))
* **tui:** stop fullscreen history repaint on main screen ([49bda0e](https://github.com/nolotus/bun-nolo/commit/49bda0e2ce1db3e20153bc3614562fefe6b4eb51))
* **tui:** support mouse drag selection and auto-scroll across live streaming turns ([5ad29cd](https://github.com/nolotus/bun-nolo/commit/5ad29cd576baea1094f485aa306bae38dd618c54))
* **tui:** support mouse drag selection and auto-scroll across live streaming turns ([70267a6](https://github.com/nolotus/bun-nolo/commit/70267a6d5be0ce1e5a77d26669856e26626657d2))
* **tui:** 修复流式输出时触控板滚动打断流并泄漏乱码 ([d4b8288](https://github.com/nolotus/bun-nolo/commit/d4b8288a60fa05bee562b3861f22ef208e6475ad))
* **tui:** 修复流式输出时触控板滚动打断流并泄漏乱码 ([ff0121a](https://github.com/nolotus/bun-nolo/commit/ff0121adafe851027b919a112bdff891904d11a5))
* **tui:** 修复滚轮批量鼠标报告被误判为取消 ([d4f6d9c](https://github.com/nolotus/bun-nolo/commit/d4f6d9c3d022df5104da2f6eb88ec892bb40bed7))
* **tui:** 状态行积分显示整个对话累计而非本轮 ([afbf6c5](https://github.com/nolotus/bun-nolo/commit/afbf6c586a2d7b861d7f2e37d52a96afd4ea85b5))
* **tui:** 终态唤醒投递时刻复核 ack，杜绝已消费 run 的重复通知 ([c3d8c17](https://github.com/nolotus/bun-nolo/commit/c3d8c17060f7f3e743545056b95a0840e6543e8d))
* **tui:** 透出 LLM 标题后台 patch，turn 后立即刷新窗口标题 ([eb318f9](https://github.com/nolotus/bun-nolo/commit/eb318f9cfc4838a9227d7fbcde4b107d016dfecf))
* **ui:** add missing form.prompt i18n key and clear login error on input change ([409046f](https://github.com/nolotus/bun-nolo/commit/409046f64209c8cb74ac23f64a20bdcf8900629a))
* **vision:** apply review fixes — use shared extractor, derive model from catalog, remove unused import ([7842eb0](https://github.com/nolotus/bun-nolo/commit/7842eb01798f81b7b6ae7368021dcd28d4d8ad78))
* **vision:** apply review fixes — use shared extractor, derive model from catalog, remove unused import ([f1bc7b4](https://github.com/nolotus/bun-nolo/commit/f1bc7b4a156148b38148a5ad6ee1beead1925978))
* **vision:** keep nolo catalog model id for billing, remap only in body ([16a141a](https://github.com/nolotus/bun-nolo/commit/16a141ab6420eff86cf6c6d51e903e16d39d782c))
* **vision:** remove placeholder url that sent user images to wrong host ([c350fb9](https://github.com/nolotus/bun-nolo/commit/c350fb9065672c470b4ea016e3689368a4310b9b))
* 修复安全门 Fail-Open、除零风险、悬挂 import 等问题 ([403b1d9](https://github.com/nolotus/bun-nolo/commit/403b1d9ac0c913d442be29919fda0fc69fbe6198))

### Performance Improvements

* **chat:** reuse authenticated account snapshot ([d4ae41c](https://github.com/nolotus/bun-nolo/commit/d4ae41cc426cf09d8d154aa9dc3bbb6926ea555e))
* **cli-tui:** 消除 displayWidth 的逐字素簇宽度计算，滚动帧提速约 200 倍 ([2979d90](https://github.com/nolotus/bun-nolo/commit/2979d90f06d8450800f144101faccfb4120ff088))
* **cli:** bound history restore to a limited getConvMsgs fetch ([115f307](https://github.com/nolotus/bun-nolo/commit/115f3072a4f452cf779e307560b28f05b7e3b93c))
* **cli:** broker fast-path + local-only dialog read, first-turn 1s→15ms ([3dc2f97](https://github.com/nolotus/bun-nolo/commit/3dc2f97816d2a93f45d225cf1867027acd286953))
* **cli:** dialog read 本地兜底改用短锁预算，90s 空转降到 5s ([b2d1ccd](https://github.com/nolotus/bun-nolo/commit/b2d1ccd884f409cde7b87c45ca40d4b935a9e869))
* **cli:** double buffering diffing for tui render ([58103c7](https://github.com/nolotus/bun-nolo/commit/58103c79d477f0ef8d43b2be35dcc37e7a380ec1))
* **cli:** double buffering diffing for tui render ([9d37cb1](https://github.com/nolotus/bun-nolo/commit/9d37cb1b5590b6ca556e7b1d63abccd845592b39))
* **cli:** fire-and-forget concurrency limiter for bulk turns ([1e9cdd4](https://github.com/nolotus/bun-nolo/commit/1e9cdd4ee3c3a71a27a4e909d6bf443c8d297302))
* **cli:** skip redundant meta fetch when restoring dialog history ([ce28faa](https://github.com/nolotus/bun-nolo/commit/ce28faa3d4fe1a01eecefa1fb404431921476996))
* **cli:** writeDialog title+remote-sync fire-and-forget, turn-end 5.4s→1s ([8fd2e5d](https://github.com/nolotus/bun-nolo/commit/8fd2e5d6abbc41434b2ff6350b27a482d6a7ef22))
* **deploy:** minimize blue-green 503 window with two-phase drain and request parking ([faf5816](https://github.com/nolotus/bun-nolo/commit/faf58168400b68f5f98800e560c5362f428daa14))
* **memory:** increase recall to 10 items, compress overlay tokens ([ca002cd](https://github.com/nolotus/bun-nolo/commit/ca002cd424c17806ea7e4c44b8387b73d9102828))
* **memory:** session-scope overlay, load once per dialog ([951cc79](https://github.com/nolotus/bun-nolo/commit/951cc791e32514a7677b3d439238718024287107))
* **memory:** skip LLM extraction for short user inputs ([e5552c8](https://github.com/nolotus/bun-nolo/commit/e5552c8f7b47e14996a6ccb81f706d515d9d59d9))
* **tui:** 给会话历史与渲染缓存加上内存硬上界 ([6bca8c6](https://github.com/nolotus/bun-nolo/commit/6bca8c60da512a98ac1e68d6b46d32a903d03d15))
* **tui:** 给会话历史与渲染缓存加上内存硬上界 ([5dd2be7](https://github.com/nolotus/bun-nolo/commit/5dd2be72a00b81224d021ca9dd1b6fffe26ae8df))

### Reverts

* Revert "feat(routing): switch platform DeepSeek V4 Flash/Pro from official Responses API to DeepInfra chat.completions" ([33c246f](https://github.com/nolotus/bun-nolo/commit/33c246f6bc012c30da50d6d4b274c3ef1c5f08a9))


## 0.45.0-alpha.1

## 0.45.0-alpha.1 (2026-08-30)

### Features

* **cli:** mark startup rate-limit cooldown for agent runs ([8461e17](https://github.com/nolotus/bun-nolo/commit/8461e17a743794a48b7d8e90df2dbcb83e0a385e))


## 0.44.0-alpha.2

## 0.44.0-alpha.2 (2026-08-30)

### Bug Fixes

* **cli:** dialog read falls back to NOLO_HOME data dir, lock errors stay distinct ([793e38d](https://github.com/nolotus/bun-nolo/commit/793e38d5f57a671a0a5f8a2c6f25d51ec7780c71))


## 0.44.0-alpha.1

## 0.44.0-alpha.1 (2026-08-30)

### Features

* **ai:** 通用派发纪律上移注入层（基线钉数字 + 同家族降级 reviewer） ([4da0f39](https://github.com/nolotus/bun-nolo/commit/4da0f39c66c20b6c9f059b910b577a60ac53f38b))

### Bug Fixes

* **stylex:** 显式合并 stylex.props className 与手写 hook 类，修复 composer 裸样式回归 ([cd48dfe](https://github.com/nolotus/bun-nolo/commit/cd48dfe3999ffbfbc250461133550be457671d94))


## 0.43.0-alpha.1

## 0.43.0-alpha.1 (2026-08-30)

### Features

* **auth:** gate Kimi K3 behind GPT Pro 199 recharge tier, add fable to tier ([814d5fa](https://github.com/nolotus/bun-nolo/commit/814d5fadf84f4afebab974382a9d7e6af4076bb8))
* **chat:** switch web TUI default nolo agent to glm-5-3-flash ([b706e41](https://github.com/nolotus/bun-nolo/commit/b706e4170ee2c77249d7b7dcfa6622782e8cc9e9))


## 0.42.0-alpha.1

## 0.42.0-alpha.1 (2026-08-30)

### Features

* **llm:** switch GLM 5.3/5.2 hosted upstream from OpenRouter to crof ([467bde9](https://github.com/nolotus/bun-nolo/commit/467bde9307aed37c36551566248ec0e270605523))


## 0.41.0-alpha.1

## 0.41.0-alpha.1 (2026-08-30)

### Features

* **usage:** split usage stats by billing category (platform vs subscription) ([6a6ed41](https://github.com/nolotus/bun-nolo/commit/6a6ed41ff04d43d17dac9f03d784d46d465d3dcc))


## 0.40.0-alpha.3

## 0.40.0-alpha.3 (2026-08-30)

### Bug Fixes

* **agent:** expose 429-unavailable agents via unavailableAgents in listAgents ([cd74892](https://github.com/nolotus/bun-nolo/commit/cd748920850221603307cc5c3df81d97a1bd1a56))
* **agent:** follow-ups 两卡——loop.test 考古修绿 + 版本闸门三层 detail 贯通 ([57da67d](https://github.com/nolotus/bun-nolo/commit/57da67d7922d9a9b111039fc01cd002e853228e2))


## 0.40.0-alpha.2

## 0.40.0-alpha.2 (2026-08-30)

### Bug Fixes

* **agent:** 客户端版本闸门——旧客户端用不了的新模型明确拒绝并提示升级 ([35b29cb](https://github.com/nolotus/bun-nolo/commit/35b29cbfa10a8fa30035d102ec2fcd661c708a77))
* **chat:** 历史截断轮归一化 trim 加固与半截正文轮边界沉淀 ([651d0f9](https://github.com/nolotus/bun-nolo/commit/651d0f9d156de11d8353bf820148984948247005))
* **stylex:** 关闭 CSS layers 并按对手实际特异性消解 292 条级联冲突 ([d15a59b](https://github.com/nolotus/bun-nolo/commit/d15a59b8e3c5bbc444cc8f8825c6bd0559303c82))


## 0.40.0-alpha.1

## 0.40.0-alpha.1 (2026-08-30)

### Features

* **agent-runtime:** ProcessTask 工具层四件套（异步任务 Phase 1） ([edf5e3d](https://github.com/nolotus/bun-nolo/commit/edf5e3d3cc9ccb6ca01696123117746f8e529a0c))


## 0.39.0-alpha.1

## 0.39.0-alpha.1 (2026-08-30)

### Features

* **agent-runtime:** 事件表保留策略与 killed 归属裁决固化 ([e5553e8](https://github.com/nolotus/bun-nolo/commit/e5553e83ef63a4b8290c0e6e16508c8c839083d6))

### Bug Fixes

* **agent-runtime:** transient 守卫下沉进 processRegistry.kill() ([53556fb](https://github.com/nolotus/bun-nolo/commit/53556fbf44d596c1073fe231c653b4b9a709ae1a))
* **agent:** listAgents 默认精简投影，防止 agentKey 被截断丢失 ([7b40454](https://github.com/nolotus/bun-nolo/commit/7b4045444bc7bdbc4738a2b6a66b93b648e9732f))
* **chat:** 历史截断轮的 reasoning_content 装载期归一化，打通思考折叠展示 ([c4c71a5](https://github.com/nolotus/bun-nolo/commit/c4c71a57dcad9ff23cdea890f22164b947d139ae))
* **cli:** readDialog 本地命中不再因冗余 dbKey 偏差被丢弃 ([339a3b0](https://github.com/nolotus/bun-nolo/commit/339a3b079314b142fd46ea9189446a7eb7bdeff3))
* **tui:** dock 面板发现宿主工具派发的本地 run ([4d03b58](https://github.com/nolotus/bun-nolo/commit/4d03b58184fe5244d87daaaffaa63ab3816df6d9))


## 0.38.0-alpha.5

## 0.38.0-alpha.5 (2026-08-30)

### Bug Fixes

* **agent:** 流截断语义三分——reasoning 落盘、失败轮可观测、半截输出告警 ([f870afb](https://github.com/nolotus/bun-nolo/commit/f870afb3cb82d4f76864e9d7f32992f5ac0e1d7c))


## 0.38.0-alpha.4

## 0.38.0-alpha.4 (2026-08-30)

### Bug Fixes

* **agent-runtime:** 平台 Responses 线误发 stream_options.include_usage 致上游 400 ([86c2d6a](https://github.com/nolotus/bun-nolo/commit/86c2d6abdec191c19521d4a2392f3f6dd90fd459))
* **agent:** 平台托管 K3 本地直连 quirk 缺失与 usage provider 双出口统一 ([853dbdd](https://github.com/nolotus/bun-nolo/commit/853dbdd5ec477c39a39816319c3f2a833181f7e7))


## 0.38.0-alpha.3

## 0.38.0-alpha.3 (2026-08-30)

### Bug Fixes

* **cli:** custom agent 无 credentialRef 时 429 冷却落盘，恢复 cooldown gate ([8b80c64](https://github.com/nolotus/bun-nolo/commit/8b80c64b0cbc48853fe852ec25997dcc69f568a5))


## 0.38.0-alpha.2

## 0.38.0-alpha.2 (2026-08-30)

### Bug Fixes

* **security:** ssr-selfcheck 端点部署级 token 门控 + routing 降级可见性 ([f11200a](https://github.com/nolotus/bun-nolo/commit/f11200ac9e66046784a7a4e8307a0b8dfbc5420e))


## 0.38.0-alpha.1

## 0.38.0-alpha.1 (2026-08-30)

### Features

* **cli:** PLATFORM_LLM_BUSY(服务器紧张) 自动重试与 busy 文案瘦身 ([17055c4](https://github.com/nolotus/bun-nolo/commit/17055c482034c1427f6e050aefef6cc04cb98e9e))


## 0.37.0-alpha.4

## 0.37.0-alpha.4 (2026-08-30)

### Bug Fixes

* **routing:** 路由钩子 SSR-safe 化，修复 /agents SSR 500（StyleX 迁移事故收尾） ([efd5aa7](https://github.com/nolotus/bun-nolo/commit/efd5aa740f17b213522e1bcb4d7656c15048b0ee))


## 0.37.0-alpha.3

## 0.37.0-alpha.3 (2026-08-30)

### Bug Fixes

* **tui:** emit chat image preview in non-interactive (pipe) mode ([e6ef272](https://github.com/nolotus/bun-nolo/commit/e6ef272152a5715460b60d46d311101ce6a17047))


## 0.37.0-alpha.2

## 0.37.0-alpha.2 (2026-08-30)

### Bug Fixes

* **server:** SSR 渲染 bundle 预编译，修复 StyleX 上线引发的全站 500 ([b2c1dd9](https://github.com/nolotus/bun-nolo/commit/b2c1dd9c23d6b6b1745281725618ed5497f78a54))
* **tui:** consume attachedImages after send to stop cross-turn image accumulation ([40aa0e9](https://github.com/nolotus/bun-nolo/commit/40aa0e9ec5e486502fa99e94dba240b3916ed1ee))


## 0.37.0-alpha.1

## 0.37.0-alpha.1 (2026-08-30)

### Features

* **cli:** add thinking display toggle ([83fac87](https://github.com/nolotus/bun-nolo/commit/83fac873ddc5898cc2b4c3e33b91469c502a95cb))

### Bug Fixes

* **billing:** dedupe dialog usage projection ([e1cd922](https://github.com/nolotus/bun-nolo/commit/e1cd922e3931aebfcd3dec0b140df74722a4d999))
* **chat:** surface real upstream cause in PLATFORM_LLM_BUSY errors ([4a61d73](https://github.com/nolotus/bun-nolo/commit/4a61d7355dca1e53de976e8802eb84813ad022ef))


## 0.36.0-alpha.2

## 0.36.0-alpha.2 (2026-08-29)

### Bug Fixes

* **tui:** ask_user 面板变高时逐增量滚动，避免覆盖上方消息 ([ebb8ec0](https://github.com/nolotus/bun-nolo/commit/ebb8ec0885412982c0bcbc850fcf98a1a8b220e6))


## 0.36.0-alpha.1

## 0.36.0-alpha.1 (2026-08-29)

### Features

* **agent-runtime:** ProcessTask 层 Envelope 预登记与追加式事件表 ([436cecf](https://github.com/nolotus/bun-nolo/commit/436cecf64e9e9af172a8d05e5e05574036ba8c18))

### Bug Fixes

* **agent-runtime:** 收紧 ask_user 触发判据，止住把执行决策推给用户 ([de76b79](https://github.com/nolotus/bun-nolo/commit/de76b79de1c9cc2a9c23effd7190d7c97161b1a0))
* **cli:** make Windows self-update safe ([1694ac2](https://github.com/nolotus/bun-nolo/commit/1694ac29a84593e9b57437a239d6dd343687dcef))


## 0.35.0-alpha.1

## 0.35.0-alpha.1 (2026-08-29)

### Features

* **agent-runtime:** localLoop 无进展熔断，止住模型复读空转 ([0c27832](https://github.com/nolotus/bun-nolo/commit/0c27832d027f9b44b660ec09e8ac7de55b51c753))


## 0.34.0-alpha.3

## 0.34.0-alpha.3 (2026-08-29)

### Bug Fixes

* **cli:** 后台 run 输出被截断时结算为 failed，不再假成功 ([95b33be](https://github.com/nolotus/bun-nolo/commit/95b33bea0fc8950eaf6197c9c5ca0544ea61ab78))


## 0.34.0-alpha.2

## 0.34.0-alpha.2 (2026-08-29)

### Bug Fixes

* **cli:** run 报告默认不写盘，supervise/环境变量按需生成 ([7e4b560](https://github.com/nolotus/bun-nolo/commit/7e4b5609fd0569d0f68f071f7a5365d688abd6c1))
* **cli:** run 验收报告补子 agent 产出与结果指引，门控误导性 git 摘要 ([ccccb0d](https://github.com/nolotus/bun-nolo/commit/ccccb0d4e267dfb61c566c22cef4b189c046b9af))
* **cli:** 后台子进程入口存在性校验，坏入口回退默认解析 ([53b0b11](https://github.com/nolotus/bun-nolo/commit/53b0b11b74b86edc68126798ef8ace0bd6539c5c))
* **runtime:** length 截断时把 reasoning 尾部落盘，不再整轮丢失 ([23909e5](https://github.com/nolotus/bun-nolo/commit/23909e5228c4c7ce24220790b479c8351fa69faf))
* **tui:** 终态唤醒投递时刻复核 ack，杜绝已消费 run 的重复通知 ([c3d8c17](https://github.com/nolotus/bun-nolo/commit/c3d8c17060f7f3e743545056b95a0840e6543e8d))


## 0.34.0-alpha.1

## 0.34.0-alpha.1 (2026-08-28)

### Features

* **context:** add old tool-output stub tier for local auto-compaction ([f939b24](https://github.com/nolotus/bun-nolo/commit/f939b247cadf690ed038ad6b6271091856463895))
* **context:** emit compaction observation event with TUI summary line ([466570e](https://github.com/nolotus/bun-nolo/commit/466570ebadc17ce60a1cfc9354ff7d9a56523e30))
* **context:** validate dialog summary with source hash ([aaaab24](https://github.com/nolotus/bun-nolo/commit/aaaab24c03b60d2a9f5d04524e83a12ad2a8835e))
* **context:** version dialog summary records for invalidation ([2241683](https://github.com/nolotus/bun-nolo/commit/2241683544acd04e057fe6fcf48256bc7194c84f))
* **tui:** add /auto <on|off> session switch to skip permission confirms ([a332e85](https://github.com/nolotus/bun-nolo/commit/a332e8506f9e63a1f2e536e691247e5ac3646d77))

### Bug Fixes

* **context:** honor persisted stub across non-compaction turns and stop double-counting stubbed savings ([98ecf26](https://github.com/nolotus/bun-nolo/commit/98ecf262390ab688ab81f2392814d07ea93c8651))
* **context:** treat malformed schema version as invalid summary ([7f2573d](https://github.com/nolotus/bun-nolo/commit/7f2573d43712330fbb920e8a3385ab2dc4972b29))
* **context:** wire invalid_summary reason and event-only token numbers ([a92840f](https://github.com/nolotus/bun-nolo/commit/a92840f1ed95e4563a26c7c115ecd8d1d6df1c5c))

## [0.33.0-alpha.34](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.33...cli-v0.33.0-alpha.34) (2026-08-28)

### Features

* **release:** append-only mirror sync, dual-repo audit reconciliation, publish gate ([4410e8d](https://github.com/nolotus/bun-nolo/commit/4410e8d51b66bf6fd0cd9347823659ae433d12b5))

## [0.33.0-alpha.33](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.32...cli-v0.33.0-alpha.33) (2026-08-28)

### Bug Fixes

* **ai:** mark GLM 5.3 and GLM 5.3 Flash as vision-capable and normalize aliases ([d27cdb4](https://github.com/nolotus/bun-nolo/commit/d27cdb40aa925937b77fe5614f359ea836776c03))

## [0.33.0-alpha.32](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.31...cli-v0.33.0-alpha.32) (2026-08-28)

### Features

* **agent-runtime:** share execution observation vocabulary between server and local loops ([d2577e2](https://github.com/nolotus/bun-nolo/commit/d2577e24a3939ac8b2880c8850bd4bc707c1d296))
* **agent:** spike live model PTC dispatch ([c1b2971](https://github.com/nolotus/bun-nolo/commit/c1b2971414b6a474f7701805f8c6cf4b9ab842a6))
* **ai:** Claude 全系统一 ×9 ([196ca40](https://github.com/nolotus/bun-nolo/commit/196ca409a32fa60766f9b0432181580074c08340))
* **ai:** enhance cross-platform response layout guidelines for TUI/Web/RN ([bfc0fc5](https://github.com/nolotus/bun-nolo/commit/bfc0fc58bb46e042000bd8b8edd0e4c00b659d30))
* **ai:** support viewport and isMobile context passthrough for TUI and narrow-screen guidelines ([589aa57](https://github.com/nolotus/bun-nolo/commit/589aa578509fbb0b0e6544a109490a7dd5265210))
* **ai:** 计费系数收敛，消除负毛利档位 ([57bc1a8](https://github.com/nolotus/bun-nolo/commit/57bc1a87f56de03cac73730983dfdd109c029f18))
* **app:** 充值页重做并按通道费重算档位 ([2750b45](https://github.com/nolotus/bun-nolo/commit/2750b4594ce75874c70c8b298c6f263dafd38c41))
* **app:** 冲浪 widget M1——明日浪况卡（双月湾三时段浪/风/潮） ([26e2eb8](https://github.com/nolotus/bun-nolo/commit/26e2eb8a54438e955b2c4e7c991b804ab8dd566d))
* **app:** 增加明日冲浪决策信息 ([60b1fa6](https://github.com/nolotus/bun-nolo/commit/60b1fa615b4298e777332864f379bc3453aa6cb5))
* **app:** 增加浪点海岸方向与风况关系 ([49e2614](https://github.com/nolotus/bun-nolo/commit/49e261416743ac535401e40a6df7545f3cf8655f))
* **app:** 增加首页 widget 添加目录 ([68f2972](https://github.com/nolotus/bun-nolo/commit/68f29722be67cd8553abc723c461f5e6aee8487a))
* **app:** 支持冲浪 widget 配置个人浪点 ([dd7e2ef](https://github.com/nolotus/bun-nolo/commit/dd7e2ef750212b1c83b471149e726542bf5e1348))
* **app:** 让冲浪 widget 由用户主动添加 ([11dc8e5](https://github.com/nolotus/bun-nolo/commit/11dc8e55e93c7aab2e75d8ab864ce4e8ef9289f7))
* **chat:** add append instruction control UI to child run observer panel ([957fc82](https://github.com/nolotus/bun-nolo/commit/957fc828502dec97130c9f7ffbfe01bd6268270e))
* **cli-tui:** 图片附件超阈值时自动等比压缩 ([3ee1797](https://github.com/nolotus/bun-nolo/commit/3ee179750d90d221bf56380552d12293c3117b9a))
* **cli-tui:** 支持剪贴板截图粘贴与 file://、WSL 路径拖拽 ([696a502](https://github.com/nolotus/bun-nolo/commit/696a502cdc9e3dccb8deecdd5c76906a1bc9e9ea))
* **cli:** controlAgentRun 补上 append action（终态续跑） ([4af854b](https://github.com/nolotus/bun-nolo/commit/4af854bf1216746dcf9451617df243533d05f153))
* **cli:** 工程化 agent supervise 无人值守监督器 ([5502be2](https://github.com/nolotus/bun-nolo/commit/5502be227e2dccd5b17b9a79f4c222ae93f9da7c))
* **cli:** 本地 run 终态自动生成验收报告 ([57b1b01](https://github.com/nolotus/bun-nolo/commit/57b1b0156cb2495b0e00f91c3403416b13ab0ac0))
* **legal:** add content safety, disclaimer and breach sections to terms ([5ff1223](https://github.com/nolotus/bun-nolo/commit/5ff1223318d883832be30efa37f38753da448b30))
* **platform:** launch GLM 5.3 Flash on nolo provider (RunInfra upstream) ([18dbeb2](https://github.com/nolotus/bun-nolo/commit/18dbeb221c119a000540db38521b7dbd4296c9c9))
* **routing:** add RunInfra fallback channel for hosted glm-5.3 and deepseek-v4-flash ([ce61ba2](https://github.com/nolotus/bun-nolo/commit/ce61ba2db35f7d4203eb4f3afe789b73d1a3027d))
* **routing:** add RunInfra fallback channel for hosted glm-5.3 and deepseek-v4-flash ([f10ea01](https://github.com/nolotus/bun-nolo/commit/f10ea011519b16a6c68a023ac0630de4f095bd7c))
* **server:** add cross-end append instruction endpoint and queue storage ([584be24](https://github.com/nolotus/bun-nolo/commit/584be24b9f85f79c76e8056c2417914ec4971868))
* **server:** add dialogCacheHealth per-dialog cache-hit analysis ([b18d191](https://github.com/nolotus/bun-nolo/commit/b18d1912013589525faa5ccd07919d22da24e6e5))
* **server:** add provider dynamic model discovery v1 ([821b799](https://github.com/nolotus/bun-nolo/commit/821b799108cd5ec386a9bab8b7bcd02895eb9b48))
* **server:** wire queryModelUsage prefixChurn diagnostic ([9201132](https://github.com/nolotus/bun-nolo/commit/9201132970bc8dbd89393960c6641a2f29a721ef))
* **stylex:** add @stylexjs/stylex and @stylexjs/unplugin 0.19.0 deps ([7a16e31](https://github.com/nolotus/bun-nolo/commit/7a16e31c44c0342e93ad6d600c96e13fab16ea1f))
* **stylex:** 政策页三页试点迁移至 policyPageStyles ([f0cccfa](https://github.com/nolotus/bun-nolo/commit/f0cccfa9995d4d26b7e711d6d4bd595151e74a38))
* **tui:** add ctrl+c copy/clear/exit safety, /copy command and accelerated scrolling ([330954a](https://github.com/nolotus/bun-nolo/commit/330954aed01544459609598fad720881b2d75a0f))
* **tui:** follow terminal-native colors ([6c0dfa4](https://github.com/nolotus/bun-nolo/commit/6c0dfa4419d23e23d8f34201df4d554322013179))
* **tui:** markdown 表格改为真实终端表格渲染 ([e340736](https://github.com/nolotus/bun-nolo/commit/e3407368cdad592df41d8ec2726f7514f97e7c48))
* **tui:** 增加 Markdown 数学公式终端渲染 ([61762b9](https://github.com/nolotus/bun-nolo/commit/61762b97e07f64949c494a2f6cd24dfbf2e3d221))

### Bug Fixes

* **agent-runtime:** isolate cursor workspace primitives ([ab81bfa](https://github.com/nolotus/bun-nolo/commit/ab81bfa811627d8a4244e401a856fca93d7d1dd6))
* **agent-runtime:** merge cursor workspace boundary ([6fc95be](https://github.com/nolotus/bun-nolo/commit/6fc95be87cef410a3bd6a90db4ce536984331a28))
* **agent-runtime:** restore internal workspace primitives for cursor exec and app search ([5871fd2](https://github.com/nolotus/bun-nolo/commit/5871fd2c9ebfd2a3f4f8351650deb7e81d838c6c))
* **agent-runtime:** surface SKILL.md frontmatter YAML failures and repair nolo-plan indentation ([38e1427](https://github.com/nolotus/bun-nolo/commit/38e1427cd9d29091e45551937615ce42b2ea3b5f))
* **agent:** allow reasoning-only empty turns to repair up to cap ([aab9037](https://github.com/nolotus/bun-nolo/commit/aab9037cb8fc3dba6b74db59f7cae404eaf0a855))
* **agent:** include private agents in expert discovery ([bbfeeec](https://github.com/nolotus/bun-nolo/commit/bbfeeec0649e907dc56d050086c40af8a25ab354))
* **ai:** show provider reasoning effort options ([49ae066](https://github.com/nolotus/bun-nolo/commit/49ae066dfbd2cb508b645b1163c6b01c3e868e89))
* **app:** 修复冲浪 widget 永远加载问题 ([e1ec894](https://github.com/nolotus/bun-nolo/commit/e1ec89438beca06b33d3664afc76005a1434be70))
* **chat:** sanitize outbound text content to prevent UPSTREAM_400 ([82bcb09](https://github.com/nolotus/bun-nolo/commit/82bcb0960b1dae8bc9b5145e324ad64dacc2067f))
* **cli:** oversample picker dialog query before scheduled filter ([7e89e38](https://github.com/nolotus/bun-nolo/commit/7e89e38c7453d2d1a07e2b9592b4506ecf4b79ef))
* **cli:** pass dialogKey to getConvMsgs and cap dialog list query ([01dff1e](https://github.com/nolotus/bun-nolo/commit/01dff1e1ebd2ab51c8290b021a560da41e311e25))
* **cli:** readDialog 失败输出 attempts 明细与 next-step，读路径候选补本地 origin ([068a328](https://github.com/nolotus/bun-nolo/commit/068a328bbcb79c155bc237689354e5b86dd1daa2))
* **cli:** 修复 429 冷却把可用凭证锁死的三个缺陷 ([2208486](https://github.com/nolotus/bun-nolo/commit/220848659a8061e24f41644873c6e19e1f749ce3))
* **models:** GLM Flash contextWindow 修至官方精确值并钉死缓存命中计费语义 ([336cf37](https://github.com/nolotus/bun-nolo/commit/336cf3753e459ce6c9385a58080a5b9db218ff4e))
* **models:** 修正 GLM Flash 平台托管模型 context 窗口与 TUI credits 单位换算 ([be18e4f](https://github.com/nolotus/bun-nolo/commit/be18e4fa29d0848dfdfd13a5191a60d1e7cb123e))
* **release:** treat equal CLI version as idempotent no-op ([46eec17](https://github.com/nolotus/bun-nolo/commit/46eec174b7396df710a2fed0ad9bd8cd8e65e438))
* **seed:** 修复出图模型定价查询崩溃并将公共档 seed 定义收敛至 core 唯一真值 ([ece9b66](https://github.com/nolotus/bun-nolo/commit/ece9b66e43fc0a9ad5d29ad9df3a8e03e7f50ea6))
* **surf:** 收口潮汐代理与冲浪数据边界 ([4785f14](https://github.com/nolotus/bun-nolo/commit/4785f14731e4f497c0e1d3237716b80795070750))
* **tui:** /pick 切换对话时清空对话累计积分，避免残留旧值 ([c33af41](https://github.com/nolotus/bun-nolo/commit/c33af414bf159fa0393b7160babac05b62d2eabc))
* **tui:** drain composer decoder on ask_user close via workspace hook ([b149133](https://github.com/nolotus/bun-nolo/commit/b149133ee3d78faf2496a8d320d2e24616baf68e))
* **tui:** include ollama-cloud in stream usage whitelist ([bbc3572](https://github.com/nolotus/bun-nolo/commit/bbc3572e5d5d49ab2bd189b8528fe6e8d8f79898))
* **tui:** markdown 表格 inline 标记跨行残留与 ambiguous 字符框线错位 ([a63c1f3](https://github.com/nolotus/bun-nolo/commit/a63c1f38a0a131423963884d76946366d2fb6cb1))
* **tui:** 修复滚轮批量鼠标报告被误判为取消 ([d4f6d9c](https://github.com/nolotus/bun-nolo/commit/d4f6d9c3d022df5104da2f6eb88ec892bb40bed7))
* **tui:** 状态行积分显示整个对话累计而非本轮 ([afbf6c5](https://github.com/nolotus/bun-nolo/commit/afbf6c586a2d7b861d7f2e37d52a96afd4ea85b5))

### Performance Improvements

* **cli-tui:** 消除 displayWidth 的逐字素簇宽度计算，滚动帧提速约 200 倍 ([2979d90](https://github.com/nolotus/bun-nolo/commit/2979d90f06d8450800f144101faccfb4120ff088))
* **cli:** bound history restore to a limited getConvMsgs fetch ([115f307](https://github.com/nolotus/bun-nolo/commit/115f3072a4f452cf779e307560b28f05b7e3b93c))
* **cli:** skip redundant meta fetch when restoring dialog history ([ce28faa](https://github.com/nolotus/bun-nolo/commit/ce28faa3d4fe1a01eecefa1fb404431921476996))
* **tui:** 给会话历史与渲染缓存加上内存硬上界 ([5dd2be7](https://github.com/nolotus/bun-nolo/commit/5dd2be72a00b81224d021ca9dd1b6fffe26ae8df))
* **tui:** 给会话历史与渲染缓存加上内存硬上界 ([6bca8c6](https://github.com/nolotus/bun-nolo/commit/6bca8c60da512a98ac1e68d6b46d32a903d03d15))

## [0.33.0-alpha.32](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.31...cli-v0.33.0-alpha.32) (2026-08-25)

### Features

* **ai:** Claude 全系统一 ×9 ([196ca40](https://github.com/nolotus/bun-nolo/commit/196ca409a32fa60766f9b0432181580074c08340))
* **ai:** 计费系数收敛，消除负毛利档位 ([57bc1a8](https://github.com/nolotus/bun-nolo/commit/57bc1a87f56de03cac73730983dfdd109c029f18))
* **app:** 充值页重做并按通道费重算档位 ([1b994ba](https://github.com/nolotus/bun-nolo/commit/1b994ba5b2adce78536b92ec18f155cdb0143d5b))
* **server:** add dialogCacheHealth per-dialog cache-hit analysis ([2d19bd4](https://github.com/nolotus/bun-nolo/commit/2d19bd4d0e36f72e6dc42834e04a1c8dc88bbc1b))
* **server:** wire queryModelUsage prefixChurn diagnostic ([6ecc886](https://github.com/nolotus/bun-nolo/commit/6ecc886cff4a8f2bd0bdc6c510045f3d9beb7f0b))

### Bug Fixes

* **agent:** allow reasoning-only empty turns to repair up to cap ([b898ebd](https://github.com/nolotus/bun-nolo/commit/b898ebd7cd97836ba08c5f4c5df608d4a9fb1800))
* **cli:** oversample picker dialog query before scheduled filter ([7e89e38](https://github.com/nolotus/bun-nolo/commit/7e89e38c7453d2d1a07e2b9592b4506ecf4b79ef))
* **cli:** pass dialogKey to getConvMsgs and cap dialog list query ([01dff1e](https://github.com/nolotus/bun-nolo/commit/01dff1e1ebd2ab51c8290b021a560da41e311e25))
* **release:** treat equal CLI version as idempotent no-op ([7a53855](https://github.com/nolotus/bun-nolo/commit/7a538550b0bf847a327b59d51d99af6944834688))
* **tui:** /pick 切换对话时清空对话累计积分，避免残留旧值 ([d7d6932](https://github.com/nolotus/bun-nolo/commit/d7d69323aeba64f3ece3315365924cfcc9bc8266))
* **tui:** drain composer decoder on ask_user close via workspace hook ([db6d072](https://github.com/nolotus/bun-nolo/commit/db6d07222a48bddf3212000fba355702030353ad))
* **tui:** include ollama-cloud in stream usage whitelist ([f5de4eb](https://github.com/nolotus/bun-nolo/commit/f5de4ebed17c05a61a22d67d08817eb9b3c63245))
* **tui:** 状态行积分显示整个对话累计而非本轮 ([afbf6c5](https://github.com/nolotus/bun-nolo/commit/afbf6c586a2d7b861d7f2e37d52a96afd4ea85b5))

### Performance Improvements

* **cli:** bound history restore to a limited getConvMsgs fetch ([21424c8](https://github.com/nolotus/bun-nolo/commit/21424c847a8c3dd5aa73633e6bcf4f82b3ecf242))
* **cli:** skip redundant meta fetch when restoring dialog history ([f403954](https://github.com/nolotus/bun-nolo/commit/f403954f6980971789c186f935864eb991cc1ee2))

## [0.33.0-alpha.32](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.31...cli-v0.33.0-alpha.32) (2026-08-25)

### Bug Fixes

* **agent:** allow reasoning-only empty turns to repair up to cap ([b898ebd](https://github.com/nolotus/bun-nolo/commit/b898ebd7cd97836ba08c5f4c5df608d4a9fb1800))
* **cli:** oversample picker dialog query before scheduled filter ([7e89e38](https://github.com/nolotus/bun-nolo/commit/7e89e38c7453d2d1a07e2b9592b4506ecf4b79ef))
* **cli:** pass dialogKey to getConvMsgs and cap dialog list query ([01dff1e](https://github.com/nolotus/bun-nolo/commit/01dff1e1ebd2ab51c8290b021a560da41e311e25))
* **tui:** /pick 切换对话时清空对话累计积分，避免残留旧值 ([d7d6932](https://github.com/nolotus/bun-nolo/commit/d7d69323aeba64f3ece3315365924cfcc9bc8266))
* **tui:** drain composer decoder on ask_user close via workspace hook ([db6d072](https://github.com/nolotus/bun-nolo/commit/db6d07222a48bddf3212000fba355702030353ad))
* **tui:** 状态行积分显示整个对话累计而非本轮 ([afbf6c5](https://github.com/nolotus/bun-nolo/commit/afbf6c586a2d7b861d7f2e37d52a96afd4ea85b5))

### Performance Improvements

* **cli:** bound history restore to a limited getConvMsgs fetch ([21424c8](https://github.com/nolotus/bun-nolo/commit/21424c847a8c3dd5aa73633e6bcf4f82b3ecf242))
* **cli:** skip redundant meta fetch when restoring dialog history ([f403954](https://github.com/nolotus/bun-nolo/commit/f403954f6980971789c186f935864eb991cc1ee2))

## [0.33.0-alpha.31](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.30...cli-v0.33.0-alpha.31) (2026-08-25)

### Features

* **agent-runtime:** implement tool prune and spill with recoverable overflow metadata ([5ca025a](https://github.com/nolotus/bun-nolo/commit/5ca025a88373d65c7cd77fb1bfa20e66176dae29))
* **app:** 站内补齐服务条款/隐私政策/AUP 入口 ([960a08e](https://github.com/nolotus/bun-nolo/commit/960a08e3ada9fdde8e14c4a6edbacf0ad0d4f735))
* **ask-user:** Web/TUI 默认启用 ask_user ([ee4c0f3](https://github.com/nolotus/bun-nolo/commit/ee4c0f3b3c9971cebd84fc87df389c9b7558335f))
* **ask-user:** 新增 header 短标签用于多问题 tab 栏 ([79baa1b](https://github.com/nolotus/bun-nolo/commit/79baa1b64c66172ffd9d5b882f11da7513c209a2))
* **chat-queue:** support steer, draft recall on up-key and aborted draft refill ([e1c1ba5](https://github.com/nolotus/bun-nolo/commit/e1c1ba5e2c70742fc40db85507417f106c01093e))
* **cli:** render mermaid flowchart as box-drawing diagram in TUI ([e32aae8](https://github.com/nolotus/bun-nolo/commit/e32aae8ab2b395a5c0ce778afcb5b0e272b3447a))
* **cli:** render mermaid flowchart as box-drawing diagram in TUI ([6891ad7](https://github.com/nolotus/bun-nolo/commit/6891ad724502ccd3646c3b78113cc12982c7a2ee))
* **cli:** support native terminal scrollback and direct turn commit ([3fabc6d](https://github.com/nolotus/bun-nolo/commit/3fabc6d455226c2336e7a1987c3b6aa2cad14ff2))
* **home:** remove compliance footer entirely from landing page ([5f2c058](https://github.com/nolotus/bun-nolo/commit/5f2c058ea6bc01861b00bc63027b0eeee99d7224))
* **legal:** add aup page and home compliance footer for waffo compliance ([a056d7f](https://github.com/nolotus/bun-nolo/commit/a056d7f05f24c2add860ddc78f40aac8a11766db))
* **legal:** refine brand name to nolo and clarify points refund policy ([89026d2](https://github.com/nolotus/bun-nolo/commit/89026d2f8771e9ed5b90e91af49f0cf34c6486a3))
* **nolo-connector:** channel-agnostic IM bridge to bun-nolo agents ([3f4d2e6](https://github.com/nolotus/bun-nolo/commit/3f4d2e6b7e8d806498d090ce4cdcc7a04c3edc51))
* **payments:** integrate waffo tier packages and server amount mapping ([a9472f1](https://github.com/nolotus/bun-nolo/commit/a9472f115d39d97d1032d6e3edc2db834a61c415))
* **tui:** add native-feeling drag selection ([b59e0f8](https://github.com/nolotus/bun-nolo/commit/b59e0f8bedb5fac35d61c713052717aa8bed78ff))
* **tui:** smooth terminal window resize with coalescing and line-count caching ([e780d02](https://github.com/nolotus/bun-nolo/commit/e780d029c9ed3bbf753596f5cf08ed1142035dda))

### Bug Fixes

* **agent-runtime:** content-address spill filenames to restore prefix caching ([4667976](https://github.com/nolotus/bun-nolo/commit/46679769a5b5ee69e76bde4a2e297bd8888ba044))
* **agent-runtime:** guarantee user turn prefix before Gemini function calls ([3198c6a](https://github.com/nolotus/bun-nolo/commit/3198c6a44ba8698d41bd95e72b01416773aeb882))
* **agent-runtime:** handle CRLF line endings in SSE frame boundary ([5c8011f](https://github.com/nolotus/bun-nolo/commit/5c8011fb7f429cc6b7a7d4dc7fe03869f40f93f9))
* **agent-runtime:** keep upstream Codex error structure so 429 cooldown is accurate ([52fbb1f](https://github.com/nolotus/bun-nolo/commit/52fbb1ffe5e46a03716f39805db6de3e93f5febb))
* **agent:** stream reasoning deltas to TUI on direct openai-compatible path ([fe5e3ba](https://github.com/nolotus/bun-nolo/commit/fe5e3bae5651980cd2a34f0118b46be1f381541b))
* **chat:** ensure stop button always visible during generation and soften compliance footer ([00e1a66](https://github.com/nolotus/bun-nolo/commit/00e1a665808f84ae0245d70bafc991aede628dcb))
* **chat:** preserve upstream error structure across providers and read gRPC retryDelay ([9d06752](https://github.com/nolotus/bun-nolo/commit/9d06752ada105bd40fb83f646b92f6efb688aafb))
* **chat:** remove duplicate activeControllers variable declaration ([ff75c0e](https://github.com/nolotus/bun-nolo/commit/ff75c0eccda0c14899b6880dd4bca152112eaa3b))
* **chat:** stabilize platform proxy critical path ([dd89d84](https://github.com/nolotus/bun-nolo/commit/dd89d84bf541650511b55cbae173242521c2dbb9))
* **cli:** guard TTY-only reset sequence in restoreAltScreen ([2921b8d](https://github.com/nolotus/bun-nolo/commit/2921b8d3b34c3f0374cd817d73836776cfa38e66))
* **cli:** key 429 cooldown by credential so it actually persists ([da0d70a](https://github.com/nolotus/bun-nolo/commit/da0d70ab046a85120f0a6d7ebe65700643f3dd61))
* **cli:** prevent history line overlap by isolating renderHistory to alternate screen ([502de4b](https://github.com/nolotus/bun-nolo/commit/502de4bdb5ee1f049cae66fef93338cef304d3ba))
* **cli:** self-heal mid-stream upstream deaths instead of failing the turn ([b0c6169](https://github.com/nolotus/bun-nolo/commit/b0c6169b8978010dca0188a5160807c7dad77258))
* **identity:** route app store token read through identity public contract ([2901fa8](https://github.com/nolotus/bun-nolo/commit/2901fa80a7c4a81b96f4ec0bffe36b81ebcd3f6e))
* **mirror:** rewrite auth imports to identity public contract in open-source projection ([1437bde](https://github.com/nolotus/bun-nolo/commit/1437bde1f4a312158fcc516f928a5d60bc602cb0))
* **ts7:** ts7 类型检查下修复 core/scripts-dev gate ([30d5210](https://github.com/nolotus/bun-nolo/commit/30d52108b8867fb9a49223b923d086808fe8e1d0))
* **tui:** adopt standard 2D grid selection model and fix discontinuous highlights ([5057f4f](https://github.com/nolotus/bun-nolo/commit/5057f4f2cb9b86ce0996e6757d766b5e9b144a50))
* **tui:** align assistant plain char index and breathing blank lines in source mapping ([3f7aa43](https://github.com/nolotus/bun-nolo/commit/3f7aa43571c82e11a360faf35088a4ce8db7a91d))
* **tui:** align mouse selection highlight and copy ([ff295b3](https://github.com/nolotus/bun-nolo/commit/ff295b39642ba80fe9b14290eb726f6abe50bc01))
* **tui:** complete production promotion safety ([5d3f86e](https://github.com/nolotus/bun-nolo/commit/5d3f86efb132d99a225cfa2bd66dc4d20cfb8d91))
* **tui:** drain composer decoder buffer when a modal closes ([8952280](https://github.com/nolotus/bun-nolo/commit/8952280c16e9874ffcc05616befdb15b000decf7))
* **tui:** fix continuation row prefixWidth in wrapTranscriptLineWithLayout ([6a6b302](https://github.com/nolotus/bun-nolo/commit/6a6b302c0267f2be5d2fb96774d410d8d2f79303))
* **tui:** fix separator hit-test and retain selection highlight on mouse release ([aa63ff7](https://github.com/nolotus/bun-nolo/commit/aa63ff76f423e17ee42e0fd81992fa6c9065012a))
* **tui:** harden mouse selection edge cases ([71f8810](https://github.com/nolotus/bun-nolo/commit/71f881030d76c7ed4bec57111bb90b7533207902))
* **tui:** make mouse selection character-precise ([3680943](https://github.com/nolotus/bun-nolo/commit/368094346593f6e46fc982a98682a84d804efcac))
* **tui:** optimize flicker-free rendering, hardware cursor positioning and image summary ([a418a5f](https://github.com/nolotus/bun-nolo/commit/a418a5ffd3b8f55b014811a644e26de0b21a37cd))
* **tui:** remove redundant copy view ([00e3a1c](https://github.com/nolotus/bun-nolo/commit/00e3a1c42e9d10afb1af22b8a6a3c462ac313c3e))
* **tui:** restore stable fullscreen behavior and text copying ([1972f80](https://github.com/nolotus/bun-nolo/commit/1972f80300dfed0da902aa062543aa0f7fd99e2f))
* **tui:** stop fullscreen history repaint on main screen ([49bda0e](https://github.com/nolotus/bun-nolo/commit/49bda0e2ce1db3e20153bc3614562fefe6b4eb51))
* **tui:** support mouse drag selection and auto-scroll across live streaming turns ([70267a6](https://github.com/nolotus/bun-nolo/commit/70267a6d5be0ce1e5a77d26669856e26626657d2))
* **tui:** 修复流式输出时触控板滚动打断流并泄漏乱码 ([ff0121a](https://github.com/nolotus/bun-nolo/commit/ff0121adafe851027b919a112bdff891904d11a5))

### Performance Improvements

* **chat:** reuse authenticated account snapshot ([d4ae41c](https://github.com/nolotus/bun-nolo/commit/d4ae41cc426cf09d8d154aa9dc3bbb6926ea555e))

## [0.33.0-alpha.30](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.29...cli-v0.33.0-alpha.30) (2026-08-24)

### Bug Fixes

* **chat:** stabilize platform proxy critical path ([ac58f2c](https://github.com/nolotus/bun-nolo/commit/ac58f2c798ae130750bebd954e93f648ef309050))

## [0.33.0-alpha.29](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.28...cli-v0.33.0-alpha.29) (2026-08-24)

### Features

* **cli:** faster custom-provider agent creation (models + create --verify + api-key alias) ([d91018d](https://github.com/nolotus/bun-nolo/commit/d91018d5c2dd30a979da22b627da64f307969837))

## [0.33.0-alpha.28](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.27...cli-v0.33.0-alpha.28) (2026-08-24)

### Bug Fixes

* **tui:** 修复流式输出时触控板滚动打断流并泄漏乱码 ([d4b8288](https://github.com/nolotus/bun-nolo/commit/d4b8288a60fa05bee562b3861f22ef208e6475ad))

## [0.33.0-alpha.27](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.26...cli-v0.33.0-alpha.27) (2026-08-24)

### Features

* **ai:** optimize responsive layout prompt guidelines for TUI and narrow viewports ([e189424](https://github.com/nolotus/bun-nolo/commit/e1894241ae56eb7b58136d0ee297e959285e1628))

### Bug Fixes

* **cli:** persist 429 cooldown on the openai-compatible and platform-proxy paths ([803cb94](https://github.com/nolotus/bun-nolo/commit/803cb94c7bb583e78638957cfef1831c1ee3f6d0))
* **desktop:** extract empty assistant repair constants to isolate web bundle dependencies ([d3673b9](https://github.com/nolotus/bun-nolo/commit/d3673b9b10fb9a8ce80f855d4a2fd328d3f06a93))

## [0.33.0-alpha.26](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.25...cli-v0.33.0-alpha.26) (2026-08-24)

### Features

* **ai:** optimize responsive layout prompt guidelines for TUI and narrow viewports ([b0e473e](https://github.com/nolotus/bun-nolo/commit/b0e473e6166a967da490ad2a1dd8f7718efabedb))
* **seo:** enhance internationalization, entity knowledge graph, and site focus pages ([c66ec5c](https://github.com/nolotus/bun-nolo/commit/c66ec5ce0fb775b0857fa3cee30b9e67280f2266))

### Bug Fixes

* **cli:** persist 429 cooldown on the openai-compatible and platform-proxy paths ([5cec9b9](https://github.com/nolotus/bun-nolo/commit/5cec9b99f8c97e5943280b23c4d8f3cdfe9da878))

## [0.33.0-alpha.25](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.24...cli-v0.33.0-alpha.25) (2026-08-24)

### Features

* **ai:** add writingScore ability and Gemini 3.7 Flash routing guide ([4303e2d](https://github.com/nolotus/bun-nolo/commit/4303e2de7e43beb383853ffcef0863160eba92af))

## [0.33.0-alpha.24](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.23...cli-v0.33.0-alpha.24) (2026-08-24)

### Bug Fixes

* **tui:** remove redundant copy view ([56f72bb](https://github.com/nolotus/bun-nolo/commit/56f72bb504349e14ed136dc235e6b622881475f5))

## [0.33.0-alpha.23](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.22...cli-v0.33.0-alpha.23) (2026-08-24)

### Features

* **agent-runtime:** wire real local PTC vertical slice through runLocalAgentTurn ([a3d7ab7](https://github.com/nolotus/bun-nolo/commit/a3d7ab7c1a5c1abff223bab542697458280c1e52))

### Bug Fixes

* **tui:** harden mouse selection edge cases ([047af6d](https://github.com/nolotus/bun-nolo/commit/047af6d546bed57ef3192a94f2e02e49c91818d2))

## [0.33.0-alpha.22](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.21...cli-v0.33.0-alpha.22) (2026-08-24)

### Bug Fixes

* **tui:** align mouse selection highlight and copy ([5eeee03](https://github.com/nolotus/bun-nolo/commit/5eeee03cbaea4cbeb307ac300a433631658da74f))

## [0.33.0-alpha.21](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.20...cli-v0.33.0-alpha.21) (2026-08-23)

### Bug Fixes

* **agent-runtime:** bridge abort signal and enforce runtime module isolation in quickjs spike ([ef6d17f](https://github.com/nolotus/bun-nolo/commit/ef6d17fde8ee177264c018acc00806b1340a77d9))
* **tui:** adopt standard 2D grid selection model and fix discontinuous highlights ([c869056](https://github.com/nolotus/bun-nolo/commit/c869056f72b0911e896249f1951bd7eb6e64b394))
* **tui:** align assistant plain char index and breathing blank lines in source mapping ([f62450a](https://github.com/nolotus/bun-nolo/commit/f62450adc2286e6996960b68b0bb2e801ef439e5))
* **tui:** fix continuation row prefixWidth in wrapTranscriptLineWithLayout ([2acdf01](https://github.com/nolotus/bun-nolo/commit/2acdf01af2197f3d7ff6e5b4e1500f5a4819b01b))
* **tui:** fix separator hit-test and retain selection highlight on mouse release ([49a49de](https://github.com/nolotus/bun-nolo/commit/49a49de9e0816b3d74e89d2bb0770445bfdbbd0f))
* **tui:** make mouse selection character-precise ([cdbe6a1](https://github.com/nolotus/bun-nolo/commit/cdbe6a100e44fbe0a4a5586304bab20a04614f10))
* **tui:** support mouse drag selection and auto-scroll across live streaming turns ([5ad29cd](https://github.com/nolotus/bun-nolo/commit/5ad29cd576baea1094f485aa306bae38dd618c54))

## [0.33.0-alpha.20](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.19...cli-v0.33.0-alpha.20) (2026-08-23)

### Features

* **agent-runtime:** add PTC fail-closed context and QuickJS feasibility spike ([1b60773](https://github.com/nolotus/bun-nolo/commit/1b60773620c1c7117c6db214fe9c05abb58faa97))
* **tui:** add native-feeling drag selection ([73ccc9c](https://github.com/nolotus/bun-nolo/commit/73ccc9ce6099bf9bc3841238cabcbc30d8dc5fd8))

## [0.33.0-alpha.19](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.18...cli-v0.33.0-alpha.19) (2026-08-23)

### Features

* **agent-runtime:** wire live CapabilitySdk and PTC v0 program validation ([d44c6f7](https://github.com/nolotus/bun-nolo/commit/d44c6f76de911201504835b7f7647f2679688f2a))

## [0.33.0-alpha.18](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.17...cli-v0.33.0-alpha.18) (2026-08-23)

### Bug Fixes

* **cli:** re-resolve antigravity oauth token per request and retry once on 401 ([dbd4b48](https://github.com/nolotus/bun-nolo/commit/dbd4b48164c3e5f5cebabc0b74e7efd3ebc74574))
* **tui:** restore stable fullscreen behavior and text copying ([292351d](https://github.com/nolotus/bun-nolo/commit/292351dab921e59e5ebcdd0dc57381c93d5a7e00))
* **tui:** stop fullscreen history repaint on main screen ([262e382](https://github.com/nolotus/bun-nolo/commit/262e38208bda23ab583e7cb3c78ab0e42b8a920d))

## [0.33.0-alpha.17](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.16...cli-v0.33.0-alpha.17) (2026-08-23)

### Features

* **agent-runtime:** add local PTC capability sdk spike harness ([3faa5ad](https://github.com/nolotus/bun-nolo/commit/3faa5addf7fa0a84ce9c7727ac54dfe50a06abd4))
* **agent-runtime:** construct local capability sdk for host reachability ([6a7e468](https://github.com/nolotus/bun-nolo/commit/6a7e46887487e2768f901acc48b0d569a7556b85))

### Bug Fixes

* **cli:** prevent history line overlap by isolating renderHistory to alternate screen ([0d17677](https://github.com/nolotus/bun-nolo/commit/0d17677b35cfe251c1f31ea8bb3834aeb83e2c87))

## [0.33.0-alpha.16](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.15...cli-v0.33.0-alpha.16) (2026-08-23)

### Features

* **cli:** support native terminal scrollback and direct turn commit ([8356782](https://github.com/nolotus/bun-nolo/commit/8356782cde1e3d0a0400915c2cd74b3a8ec202f6))

### Bug Fixes

* **cli:** guard TTY-only reset sequence in restoreAltScreen ([b2e58c5](https://github.com/nolotus/bun-nolo/commit/b2e58c565a41acc50a83dd114ed0fcf0832e5f8b))

## [0.33.0-alpha.15](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.14...cli-v0.33.0-alpha.15) (2026-08-23)

### Bug Fixes

* **cli:** self-heal mid-stream upstream deaths instead of failing the turn ([a1173b7](https://github.com/nolotus/bun-nolo/commit/a1173b73aae2429c588038eda06c3ec1b142a9e9))

## [0.33.0-alpha.14](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.13...cli-v0.33.0-alpha.14) (2026-08-22)

### Bug Fixes

* **ai:** align DeepSeek peak/off-peak billing with weekend all-day off-peak ([e947ba1](https://github.com/nolotus/bun-nolo/commit/e947ba14dbed4cc4bb206f9c0d84a9ff2fc2d06a))

## [0.33.0-alpha.13](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.12...cli-v0.33.0-alpha.13) (2026-08-22)

### Bug Fixes

* **chat:** suppress composer enter on active modal and restore focus on turn finish ([e5716aa](https://github.com/nolotus/bun-nolo/commit/e5716aa5116bf4764e10b9180b16704684d53ec7))

## [0.33.0-alpha.12](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.11...cli-v0.33.0-alpha.12) (2026-08-22)

### Features

* **memory:** support user-scoped memory deletion with two-stage confirmation ([83d59cd](https://github.com/nolotus/bun-nolo/commit/83d59cd7a9cf369a2d1d569937972f560a04e0a6))

## [0.33.0-alpha.11](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.10...cli-v0.33.0-alpha.11) (2026-08-22)

### Bug Fixes

* **agent-runtime:** evaluate destructive shell guard in executeLocalToolWithPolicy ([8b8bea2](https://github.com/nolotus/bun-nolo/commit/8b8bea2a5d52347c8f7880dc3ff71ab49e050e82))
* **cli:** audit and guard agent-selection writes ([bc74b90](https://github.com/nolotus/bun-nolo/commit/bc74b9018ff86f343db4b37d0d3179f8ade6bbf8))
* **runtime:** keep local state under NOLO_HOME so tests stop writing the real home ([e7d1f88](https://github.com/nolotus/bun-nolo/commit/e7d1f88378857377607d2ec76b8704c6df78a03d))

### Performance Improvements

* **cli:** double buffering diffing for tui render ([58103c7](https://github.com/nolotus/bun-nolo/commit/58103c79d477f0ef8d43b2be35dcc37e7a380ec1))

## [0.33.0-alpha.10](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.9...cli-v0.33.0-alpha.10) (2026-08-22)

### Bug Fixes

* **cli:** complete resetHistoryFrameDiffCache import in readlineWorkspace ([a46aa15](https://github.com/nolotus/bun-nolo/commit/a46aa15e2d441058630778420c2defda28fc5ca9))

### Performance Improvements

* **cli:** double buffering diffing for tui render ([9d37cb1](https://github.com/nolotus/bun-nolo/commit/9d37cb1b5590b6ca556e7b1d63abccd845592b39))

## [0.33.0-alpha.9](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.8...cli-v0.33.0-alpha.9) (2026-08-22)

### Features

* **models:** add GLM 5.3 preset, delist Kimi, and deduplicate Gemini ([b8bd7b6](https://github.com/nolotus/bun-nolo/commit/b8bd7b694e3d50b2ff243870435d24264eb7288c))
* **orchestration:** promote multi-agent deliberation to system layer and clean up redundant presets ([3e37d6a](https://github.com/nolotus/bun-nolo/commit/3e37d6a924fa214f2c9e4ed477452b72f8268a3d))

## [0.33.0-alpha.8](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.7...cli-v0.33.0-alpha.8) (2026-08-22)

### Bug Fixes

* **chat-proxy:** 内置 agent 路由由服务端定夺，删掉 provider=nolo 的兜底 key ([619c390](https://github.com/nolotus/bun-nolo/commit/619c390288a81d57fd2bd3abd0eaeac426763d79))

## [0.33.0-alpha.7](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.6...cli-v0.33.0-alpha.7) (2026-08-22)

### Features

* **auth:** 鉴权失败分钟级计数，让部署窗口的 401 第一次可见 ([5593d75](https://github.com/nolotus/bun-nolo/commit/5593d754b7b361bbdd9a0e15e8d03c3a59b961ef))

## [0.33.0-alpha.6](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.5...cli-v0.33.0-alpha.6) (2026-08-22)

### Bug Fixes

* **release:** verify compressed desktop manifests ([8ef7777](https://github.com/nolotus/bun-nolo/commit/8ef77778c78eaabea96f55302b38e44a55ad556f))

## [0.33.0-alpha.5](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.4...cli-v0.33.0-alpha.5) (2026-08-22)

### Bug Fixes

* **desktop:** align installed smoke with standalone runtime ([8f6257d](https://github.com/nolotus/bun-nolo/commit/8f6257db20be1d8791c8ad262fd29a7d7a6e7f1a))

## [0.33.0-alpha.4](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.3...cli-v0.33.0-alpha.4) (2026-08-22)

### Bug Fixes

* **desktop:** pass runtime route map directly to Bun serve ([f1f06f1](https://github.com/nolotus/bun-nolo/commit/f1f06f178fcadcbd947326161202ccbf9b5088ca))

## [0.33.0-alpha.3](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.2...cli-v0.33.0-alpha.3) (2026-08-22)

### Bug Fixes

* **desktop:** accept verified compact alpha installers ([5fe2edf](https://github.com/nolotus/bun-nolo/commit/5fe2edfc4794625149b2c02aec5acab479cc64e4))
* **release:** tolerate npm package processing delay ([43df49e](https://github.com/nolotus/bun-nolo/commit/43df49e841f5b8f11d84859b507169fed8f42827))

## [0.33.0-alpha.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.33.0-alpha.1...cli-v0.33.0-alpha.2) (2026-08-22)

### Bug Fixes

* **cli:** include manifest-less relative sources in publish artifacts ([e5a66be](https://github.com/nolotus/bun-nolo/commit/e5a66be93f155e8b69d99342f6b4cb2c9865e341))
* **desktop:** resolve runtime sibling imports in clean builds ([c84d13e](https://github.com/nolotus/bun-nolo/commit/c84d13ed34f535210bed7fd51c251c553ecf4c09))

## [0.33.0-alpha.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.32.0-alpha.12...cli-v0.33.0-alpha.1) (2026-08-22)

### Features

* **admin:** failure report for usage management (管理后台失败统计) ([0f00ad4](https://github.com/nolotus/bun-nolo/commit/0f00ad41641fab2baade80a780401d8c6669d47d))
* **agent-run:** add Effect execution kernel for background runs ([dff3608](https://github.com/nolotus/bun-nolo/commit/dff360862604dd7a292301e19420a53565c2890e))
* **agent:** public agent catalog consistency audit and verifier ([9229a55](https://github.com/nolotus/bun-nolo/commit/9229a553eff6944ef80e6099d032f33ecafcee95))
* **agent:** support Z.AI and BigModel GLM coding plan subscriptions in create agent presets ([cde351f](https://github.com/nolotus/bun-nolo/commit/cde351ff91751165d0d778ec3f4b8a29e0548a34))
* **agent:** support Z.AI and BigModel GLM coding plan subscriptions in create agent presets ([fa14fda](https://github.com/nolotus/bun-nolo/commit/fa14fdac850302bebafd6b35e295b24a5d7a662a))
* **agent:** unify platform response language context ([ba72c53](https://github.com/nolotus/bun-nolo/commit/ba72c53232d5b8e94e0a897a15e948cfd2e04e38))
* **billing:** 新增 ledger hash-chain 修复端点（服务内执行，绕开 LevelDB 独占锁） ([3bd174e](https://github.com/nolotus/bun-nolo/commit/3bd174e154cb1abecaebb09405ab6c0494c08240))
* **life:** billing detail per record with cache price snapshot (US-3.2) ([6d973b0](https://github.com/nolotus/bun-nolo/commit/6d973b0af36b0380c3639f385cd7f4681e8222ab))
* **life:** export usage records to CSV (US-3.5) ([affb2d2](https://github.com/nolotus/bun-nolo/commit/affb2d218e4442ee3d8082e568b33da595a64bac))
* **life:** mark abnormal usage spikes on the chart (US-3.1) ([4f238f0](https://github.com/nolotus/bun-nolo/commit/4f238f0e0947e89f6bca679c95eede41053e89c7))
* **life:** mark failed calls as not charged with reason (US-3.3) ([cc901d3](https://github.com/nolotus/bun-nolo/commit/cc901d31a7dc49c7221b4751e04a39f4298d0ce0))
* **life:** monthly budget threshold alert (US-4.2) ([102434e](https://github.com/nolotus/bun-nolo/commit/102434ea1aa295f6bb5f4dbd3dd7275bbaf05c17))
* **life:** paginate usage records by cursor instead of pulling everything ([d26efcd](https://github.com/nolotus/bun-nolo/commit/d26efcd0898793c3dc279cc54d8cf836f9d32909))
* **life:** rank dialogs by usage with drill-in (US-2.2) ([55b8cea](https://github.com/nolotus/bun-nolo/commit/55b8cea3acda86337446e4a6cc106e55fee9141c))
* **life:** rebuild usage dashboard with balance, prediction and linked ranges ([669e168](https://github.com/nolotus/bun-nolo/commit/669e168f78fefc95ba5db01ffe7d65cfedf880ab))
* **life:** show cache savings from real billing records (US-3.4) ([7850f75](https://github.com/nolotus/bun-nolo/commit/7850f75ecc728164b149b472adf8fe8b67d00c6b))
* **life:** switch usage dashboard and records to server-authoritative API ([a4288e0](https://github.com/nolotus/bun-nolo/commit/a4288e0aec0e4fefad73e038f3500281b5ac3188))
* **life:** switch usage dashboard and records to server-authoritative API ([f7a793f](https://github.com/nolotus/bun-nolo/commit/f7a793f6808db5059bfc726415953a98dee408a9))
* **nolo:** switch defaults to DeepSeek vision model ([700e9b3](https://github.com/nolotus/bun-nolo/commit/700e9b34accd4aa6e64cf7e10c18df5bd757aa1a))
* **nolo:** 内置 agent 运行时字段由代码托管，各端默认档统一指向 nolo ([5e23793](https://github.com/nolotus/bun-nolo/commit/5e2379334a368e5ba4a006b4e0f573765f86426a))
* **routing:** route kimi/glm to openrouter, restore deepseek responses, and update prices ([2bdd6f7](https://github.com/nolotus/bun-nolo/commit/2bdd6f7ef5e0fbad2c86522bb5960f1d3b5181f2))
* **server:** add /api/v1/usage/stats and /api/v1/usage/records read endpoints ([4f6cc31](https://github.com/nolotus/bun-nolo/commit/4f6cc31f74c2b6432a689564a7ec1d79e059e585))
* **server:** add /api/v1/usage/stats and /api/v1/usage/records read endpoints ([0110a0a](https://github.com/nolotus/bun-nolo/commit/0110a0ab79fdaa1f16f06bf7c8b6faaa080a3fbf))

### Bug Fixes

* **agent-runtime:** normalize Responses tool call arguments ([9a1420e](https://github.com/nolotus/bun-nolo/commit/9a1420e6ce767f5469b62d12d151399954b6c859))
* **agent-runtime:** parse platform chat completion body and SSE chunks by payload shape ([d8e52b3](https://github.com/nolotus/bun-nolo/commit/d8e52b3b83541c9bc52a923ba65f8ff773393e09))
* **agent-runtime:** preserve local run results and streaming output ([4165aa2](https://github.com/nolotus/bun-nolo/commit/4165aa205025840fa0dcca681f509e1eabc15184))
* **agent-runtime:** support custom provider OpenAI Responses wire and endpoint resolution ([ac34a10](https://github.com/nolotus/bun-nolo/commit/ac34a109cb6b021298a61c7aea79b90ae76c52d8))
* **agent:** support images for text-only models across web, desktop, rn and tui ([47ce781](https://github.com/nolotus/bun-nolo/commit/47ce781cfaa320a06eb32d40cb08ab0981b0d112))
* **app:** bypass identity re-export for useDeleteOwnAccountFlow ([1ab7fc7](https://github.com/nolotus/bun-nolo/commit/1ab7fc719e488e8e1324ee67205d8b955e4ea7c6))
* **app:** bypass identity re-export for useDeleteOwnAccountFlow ([80887e6](https://github.com/nolotus/bun-nolo/commit/80887e6f8ff549a272d805e6e33e1cc47fc6651e))
* **app:** guard against circular import TDZ in reducer map ([120342c](https://github.com/nolotus/bun-nolo/commit/120342cd96c9734c31f9631be3cb10dbf5289f8f))
* **app:** guard against circular import TDZ in reducer map ([6cd159d](https://github.com/nolotus/bun-nolo/commit/6cd159d4ed0c71dee2d1112b3bdfb0613fa80547))
* **auth:** reorganize usage management page with tabs and fix table height clipping ([3db6a1e](https://github.com/nolotus/bun-nolo/commit/3db6a1e730acd1e12d43817485ca9b60cb95ec00))
* **auth:** 欠费账号不再被鉴权层拦截，只读查询对欠费用户开放 ([741a8a4](https://github.com/nolotus/bun-nolo/commit/741a8a4fc1255e43f66926e5c549a2c33ee2ae90))
* **billing:** unify multiplier to 8, guard stats idempotency, and filter 429 agents ([5e292ab](https://github.com/nolotus/bun-nolo/commit/5e292abaf31c03e1f06880c272ec3d06b1624438))
* **billing:** unify streaming usage requests across providers ([ab759af](https://github.com/nolotus/bun-nolo/commit/ab759af00af31778e2fae58a5f593d3091920fd3))
* **billing:** 分离 SSE billing 帧与 usage 帧，修复 TUI context chip 不更新 ([93ea92b](https://github.com/nolotus/bun-nolo/commit/93ea92b306893c827c7887ae46e3344b67ccda78))
* **billing:** 分离 usage provider 与计费 provider，修复平台 hosted 计费漏记 ([5705bde](https://github.com/nolotus/bun-nolo/commit/5705bde5fd3484c81f6e0f71061ba2b698d8ab0f))
* **billing:** 平台 chat proxy 下发 usage.cost 供 TUI 显示实时积分 ([c9bb88a](https://github.com/nolotus/bun-nolo/commit/c9bb88aa33aa471055d802e6ceddee2fdbdacc7c))
* **billing:** 账本 append 加 CAS 校验防并发断链 + 断裂修复脚本 ([49e53f5](https://github.com/nolotus/bun-nolo/commit/49e53f515e63bc8a8f82d2dd6bb38284c2583fa8))
* **chat:** accept either wire format on the chat.completions proxy path ([865bc69](https://github.com/nolotus/bun-nolo/commit/865bc697e31213b33f3fba251475426ea7be4417))
* **chat:** normalize wire format in hosted upstream branches too ([15c7543](https://github.com/nolotus/bun-nolo/commit/15c75433daa5e5db067a46b2f3f45a0db1ce8ccf))
* **chat:** renest Responses-wire tools for chat.completions upstreams ([0ee241a](https://github.com/nolotus/bun-nolo/commit/0ee241a886084dc66d3eb5000180bc5ed8fb0d50))
* **chat:** support deepseek legacy provider pricing and inline model switcher on error ([7c5d734](https://github.com/nolotus/bun-nolo/commit/7c5d7346ac37fd92021536aef394bc91042ec27c))
* **ci:** add retroactively approved historical commit sha to exemption list ([5ff922d](https://github.com/nolotus/bun-nolo/commit/5ff922d3ca7b9069d4b20c12c08884510cbc3cd5))
* **ci:** widen release-bot exemption to the CLI downloads constant ([23cd6f3](https://github.com/nolotus/bun-nolo/commit/23cd6f309bf599caa9fedb498ba7805be94ca85b))
* **cli:** 移除 TUI auto→flash 档位显示残留 ([44118e9](https://github.com/nolotus/bun-nolo/commit/44118e99d656d4789468527d145d682c86b37817))
* **cli:** 移除从未生效的 native optionalDependency，修复 alpha 部署阻塞 ([0290dc7](https://github.com/nolotus/bun-nolo/commit/0290dc713c755987c28ad00690e47368a037bffd))
* **db:** narrow preset-agent ownership exemption to single-field userId patch ([1fb356d](https://github.com/nolotus/bun-nolo/commit/1fb356dcce4cde65793b125bad55dca53cb6648a))
* **db:** narrow preset-agent ownership exemption to single-field userId patch ([87287b7](https://github.com/nolotus/bun-nolo/commit/87287b7f3892417efb2a4f910e04944c6014f323))
* **deploy:** 部署窗口不再把「存储不可用」判成「账号无效」，并消灭 canary 提前进场 ([e198fa7](https://github.com/nolotus/bun-nolo/commit/e198fa7f1628a676def5f4c069f1f5922ce181eb))
* **desktop-runtime:** correct module import paths for builtinAgents and agentAvailability ([b0bf82d](https://github.com/nolotus/bun-nolo/commit/b0bf82dd357f405d7e153bd0cb59d9d617421345))
* **life:** align month-over-month boundary to host local calendar days ([2dd8058](https://github.com/nolotus/bun-nolo/commit/2dd8058a7225d5c0b6853ed4741904c46ff7246a))
* **life:** cache card table mobile card layout (US-5.4 收尾) ([dd58734](https://github.com/nolotus/bun-nolo/commit/dd58734de7172a94fdbf3c99dc5a3f0a21a85ef5))
* **life:** exclude non-billable usage from cache savings (US-3.4) ([193b1ed](https://github.com/nolotus/bun-nolo/commit/193b1ede9de073eca54b30041e4b65c7a53f4924))
* **nolo:** update builtin agent model ([7429c3f](https://github.com/nolotus/bun-nolo/commit/7429c3fd4d9dc8ae3b1b77ee2f6f8da388b5ca0c))
* **nolo:** web 展示层跟随代码托管的内置 agent 模型 ([18a22c0](https://github.com/nolotus/bun-nolo/commit/18a22c0c1185b8f0eceda01a050c53324639e0a0))
* **openai:** omit chat stream options from Responses requests ([f80af97](https://github.com/nolotus/bun-nolo/commit/f80af97e923318c7fa9866cba5b77052f49dcf7c))
* **openai:** translate legacy reasoning effort for Responses API ([610593c](https://github.com/nolotus/bun-nolo/commit/610593c90956f2b276d9ed16aab04ec2bc2fcf4e))
* **pricing:** align credits with USDx8 rate and promote Gemini 3.7 Flash ([7746361](https://github.com/nolotus/bun-nolo/commit/774636170e991526db76de7fe4b4213452e37ba8))
* **release:** restore semantic-release changelog generation ([5265957](https://github.com/nolotus/bun-nolo/commit/5265957604ad45f10a5612d7dc333115e51f2a44))
* **render:** 声明 sucrase 运行时依赖，修复 lockfile 重建后 build-web 失败 ([e69be03](https://github.com/nolotus/bun-nolo/commit/e69be03db06440d857e44a692096102100850d1b))
* **server:** guard daily token stats keys from client overwrite and maintain server-authoritative projections ([91c2401](https://github.com/nolotus/bun-nolo/commit/91c2401bce336de2c92593f39f3fd4e90b7a7e4f))
* **tui:** auto 模式透传 titlePatchPromise，LLM 总结标题刷新窗口标题 ([a33a479](https://github.com/nolotus/bun-nolo/commit/a33a47900ea04d936993c502a756429de243e2d3))
* **tui:** 透出 LLM 标题后台 patch，turn 后立即刷新窗口标题 ([eb318f9](https://github.com/nolotus/bun-nolo/commit/eb318f9cfc4838a9227d7fbcde4b107d016dfecf))

## [0.32.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.31.0...cli-v0.32.0) (2026-08-18)

## [0.32.0-alpha.4](https://github.com/nolotus/bun-nolo/compare/cli-v0.32.0-alpha.3...cli-v0.32.0-alpha.4) (2026-08-17)

## [0.32.0-alpha.3](https://github.com/nolotus/bun-nolo/compare/cli-v0.32.0-alpha.2...cli-v0.32.0-alpha.3) (2026-08-17)

## [0.32.0-alpha.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.32.0-alpha.1...cli-v0.32.0-alpha.2) (2026-08-17)

## [0.32.0-alpha.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.31.0...cli-v0.32.0-alpha.1) (2026-08-17)

## [0.31.0-alpha.9](https://github.com/nolotus/bun-nolo/compare/cli-v0.31.0-alpha.8...cli-v0.31.0-alpha.9) (2026-08-17)

## [0.31.0-alpha.8](https://github.com/nolotus/bun-nolo/compare/cli-v0.31.0-alpha.7...cli-v0.31.0-alpha.8) (2026-08-17)

## [0.31.0-alpha.7](https://github.com/nolotus/bun-nolo/compare/cli-v0.31.0-alpha.6...cli-v0.31.0-alpha.7) (2026-08-17)

## [0.31.0-alpha.6](https://github.com/nolotus/bun-nolo/compare/cli-v0.31.0-alpha.5...cli-v0.31.0-alpha.6) (2026-08-16)

## [0.31.0-alpha.5](https://github.com/nolotus/bun-nolo/compare/cli-v0.31.0-alpha.4...cli-v0.31.0-alpha.5) (2026-08-16)

## [0.31.0-alpha.4](https://github.com/nolotus/bun-nolo/compare/cli-v0.31.0-alpha.3...cli-v0.31.0-alpha.4) (2026-08-16)

## [0.31.0-alpha.3](https://github.com/nolotus/bun-nolo/compare/cli-v0.31.0-alpha.2...cli-v0.31.0-alpha.3) (2026-08-16)

## [0.31.0-alpha.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.31.0-alpha.1...cli-v0.31.0-alpha.2) (2026-08-16)

## [0.31.0-alpha.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0...cli-v0.31.0-alpha.1) (2026-08-16)

## [0.30.0-alpha.21](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.20...cli-v0.30.0-alpha.21) (2026-08-16)

## [0.30.0-alpha.20](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.19...cli-v0.30.0-alpha.20) (2026-08-16)

## [0.30.0-alpha.19](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.18...cli-v0.30.0-alpha.19) (2026-08-16)

## [0.30.0-alpha.18](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.17...cli-v0.30.0-alpha.18) (2026-08-16)

## [0.30.0-alpha.17](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.16...cli-v0.30.0-alpha.17) (2026-08-16)

## [0.30.0-alpha.16](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.15...cli-v0.30.0-alpha.16) (2026-08-16)

## [0.30.0-alpha.15](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.14...cli-v0.30.0-alpha.15) (2026-08-16)

## [0.30.0-alpha.14](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.13...cli-v0.30.0-alpha.14) (2026-08-16)

## [0.30.0-alpha.13](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.12...cli-v0.30.0-alpha.13) (2026-08-16)

## [0.30.0-alpha.12](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.11...cli-v0.30.0-alpha.12) (2026-08-16)

## [0.30.0-alpha.11](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.10...cli-v0.30.0-alpha.11) (2026-08-16)

## [0.30.0-alpha.10](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.9...cli-v0.30.0-alpha.10) (2026-08-16)

## [0.30.0-alpha.9](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.8...cli-v0.30.0-alpha.9) (2026-08-16)

## [0.30.0-alpha.8](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.7...cli-v0.30.0-alpha.8) (2026-08-16)

## [0.30.0-alpha.7](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.6...cli-v0.30.0-alpha.7) (2026-08-15)

## [0.30.0-alpha.6](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.5...cli-v0.30.0-alpha.6) (2026-08-15)

## [0.30.0-alpha.5](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.4...cli-v0.30.0-alpha.5) (2026-08-15)

## [0.30.0-alpha.4](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.3...cli-v0.30.0-alpha.4) (2026-08-15)

## [0.30.0-alpha.3](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.2...cli-v0.30.0-alpha.3) (2026-08-15)

## [0.30.0-alpha.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.30.0-alpha.1...cli-v0.30.0-alpha.2) (2026-08-15)

## [0.30.0-alpha.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.29.2...cli-v0.30.0-alpha.1) (2026-08-15)

## [0.29.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.29.0...cli-v0.29.1) (2026-08-15)

## [0.29.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.28.0...cli-v0.29.0) (2026-08-15)

## [0.28.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.27.1...cli-v0.28.0) (2026-08-15)

## [0.27.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.27.0...cli-v0.27.1) (2026-08-15)

## [0.27.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.26.2...cli-v0.27.0) (2026-08-14)

## [0.26.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.26.1...cli-v0.26.2) (2026-08-14)

## [0.26.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.26.0...cli-v0.26.1) (2026-08-14)

## [0.26.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.25.2...cli-v0.26.0) (2026-08-14)

## [0.25.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.25.1...cli-v0.25.2) (2026-08-13)

## [0.25.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.25.0...cli-v0.25.1) (2026-08-13)

## [0.25.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.24.0...cli-v0.25.0) (2026-08-13)

## [0.24.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.23.0...cli-v0.24.0) (2026-08-13)

## [0.24.0-alpha.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.23.0...cli-v0.24.0-alpha.1) (2026-08-13)

## [0.23.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.22.0...cli-v0.23.0) (2026-08-13)

## [0.22.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.21.1...cli-v0.22.0) (2026-08-12)

## [0.22.0-alpha.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.21.0...cli-v0.22.0-alpha.1) (2026-08-12)

## [0.21.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.21.0...cli-v0.21.1) (2026-08-12)

## [0.16.0-alpha.41](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.40...cli-v0.16.0-alpha.41) (2026-08-12)

## [0.16.0-alpha.40](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.39...cli-v0.16.0-alpha.40) (2026-08-12)

## [0.16.0-alpha.39](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.38...cli-v0.16.0-alpha.39) (2026-08-12)

## [0.16.0-alpha.38](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.37...cli-v0.16.0-alpha.38) (2026-08-12)

## [0.16.0-alpha.37](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.36...cli-v0.16.0-alpha.37) (2026-08-12)

## [0.16.0-alpha.36](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.35...cli-v0.16.0-alpha.36) (2026-08-12)

## [0.16.0-alpha.35](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.34...cli-v0.16.0-alpha.35) (2026-08-12)

## [0.16.0-alpha.34](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.33...cli-v0.16.0-alpha.34) (2026-08-12)

## [0.16.0-alpha.33](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.32...cli-v0.16.0-alpha.33) (2026-08-12)

## [0.16.0-alpha.32](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.31...cli-v0.16.0-alpha.32) (2026-08-12)

## [0.16.0-alpha.31](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.30...cli-v0.16.0-alpha.31) (2026-08-12)

## [0.16.0-alpha.30](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.29...cli-v0.16.0-alpha.30) (2026-08-12)

## [0.16.0-alpha.29](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.28...cli-v0.16.0-alpha.29) (2026-08-11)

## [0.16.0-alpha.28](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.27...cli-v0.16.0-alpha.28) (2026-08-11)

## [0.16.0-alpha.27](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.26...cli-v0.16.0-alpha.27) (2026-08-11)

## [0.16.0-alpha.26](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.25...cli-v0.16.0-alpha.26) (2026-08-11)

## [0.16.0-alpha.25](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.24...cli-v0.16.0-alpha.25) (2026-08-11)

## [0.16.0-alpha.24](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.23...cli-v0.16.0-alpha.24) (2026-08-11)

## [0.16.0-alpha.23](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.22...cli-v0.16.0-alpha.23) (2026-08-11)

## [0.16.0-alpha.22](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.21...cli-v0.16.0-alpha.22) (2026-08-10)

## [0.16.0-alpha.21](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.20...cli-v0.16.0-alpha.21) (2026-08-10)

## [0.16.0-alpha.20](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.19...cli-v0.16.0-alpha.20) (2026-08-10)

## [0.16.0-alpha.19](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.18...cli-v0.16.0-alpha.19) (2026-08-09)

## [0.16.0-alpha.18](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.17...cli-v0.16.0-alpha.18) (2026-08-09)

## [0.16.0-alpha.17](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.16...cli-v0.16.0-alpha.17) (2026-08-09)

## [0.16.0-alpha.16](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.15...cli-v0.16.0-alpha.16) (2026-08-09)

## [0.16.0-alpha.15](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.14...cli-v0.16.0-alpha.15) (2026-08-09)

## [0.16.0-alpha.14](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.13...cli-v0.16.0-alpha.14) (2026-08-09)

## [0.16.0-alpha.13](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.12...cli-v0.16.0-alpha.13) (2026-08-09)

## [0.16.0-alpha.12](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.11...cli-v0.16.0-alpha.12) (2026-08-09)

## [0.16.0-alpha.11](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.10...cli-v0.16.0-alpha.11) (2026-08-09)

## [0.16.0-alpha.10](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.9...cli-v0.16.0-alpha.10) (2026-08-09)

## [0.16.0-alpha.9](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.8...cli-v0.16.0-alpha.9) (2026-08-08)

## [0.16.0-alpha.8](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.7...cli-v0.16.0-alpha.8) (2026-08-08)

## [0.16.0-alpha.7](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.6...cli-v0.16.0-alpha.7) (2026-08-08)

## [0.16.0-alpha.6](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.5...cli-v0.16.0-alpha.6) (2026-08-08)

## [0.16.0-alpha.5](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.4...cli-v0.16.0-alpha.5) (2026-08-08)

## [0.16.0-alpha.4](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.3...cli-v0.16.0-alpha.4) (2026-08-08)

## [0.16.0-alpha.3](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.2...cli-v0.16.0-alpha.3) (2026-08-07)

## [0.16.0-alpha.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.16.0-alpha.1...cli-v0.16.0-alpha.2) (2026-08-07)

## [0.16.0-alpha.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.15.0...cli-v0.16.0-alpha.1) (2026-08-07)

## [0.15.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.14.0...cli-v0.15.0) (2026-08-05)

## [0.14.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.13.0...cli-v0.14.0) (2026-08-04)

## [0.14.0-alpha.5](https://github.com/nolotus/bun-nolo/compare/cli-v0.14.0-alpha.4...cli-v0.14.0-alpha.5) (2026-08-04)

## [0.14.0-alpha.4](https://github.com/nolotus/bun-nolo/compare/cli-v0.14.0-alpha.3...cli-v0.14.0-alpha.4) (2026-08-04)

## [0.14.0-alpha.3](https://github.com/nolotus/bun-nolo/compare/cli-v0.14.0-alpha.2...cli-v0.14.0-alpha.3) (2026-08-04)

## [0.14.0-alpha.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.14.0-alpha.1...cli-v0.14.0-alpha.2) (2026-08-04)

## [0.14.0-alpha.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.13.0...cli-v0.14.0-alpha.1) (2026-08-04)

## [0.13.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.12.0...cli-v0.13.0) (2026-08-04)

## [0.12.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.11.0...cli-v0.12.0) (2026-08-03)

## [0.11.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.10.0...cli-v0.11.0) (2026-08-02)

## [0.10.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.9.1...cli-v0.10.0) (2026-08-01)

## [0.9.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.9.0...cli-v0.9.1) (2026-08-01)

## [0.9.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0...cli-v0.9.0) (2026-07-31)

## [0.8.0-alpha.15](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.14...cli-v0.8.0-alpha.15) (2026-07-30)

## [0.8.0-alpha.14](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.13...cli-v0.8.0-alpha.14) (2026-07-30)

## [0.8.0-alpha.13](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.12...cli-v0.8.0-alpha.13) (2026-07-30)

## [0.8.0-alpha.12](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.11...cli-v0.8.0-alpha.12) (2026-07-30)

## [0.8.0-alpha.11](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.10...cli-v0.8.0-alpha.11) (2026-07-30)

## [0.8.0-alpha.10](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.9...cli-v0.8.0-alpha.10) (2026-07-30)

## [0.8.0-alpha.9](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.8...cli-v0.8.0-alpha.9) (2026-07-29)

## [0.8.0-alpha.8](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.7...cli-v0.8.0-alpha.8) (2026-07-29)

## [0.8.0-alpha.7](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.6...cli-v0.8.0-alpha.7) (2026-07-29)

## [0.8.0-alpha.6](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.5...cli-v0.8.0-alpha.6) (2026-07-29)

## [0.8.0-alpha.5](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.4...cli-v0.8.0-alpha.5) (2026-07-29)

## [0.8.0-alpha.4](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.3...cli-v0.8.0-alpha.4) (2026-07-29)

## [0.8.0-alpha.3](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.2...cli-v0.8.0-alpha.3) (2026-07-29)

## [0.8.0-alpha.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.8.0-alpha.1...cli-v0.8.0-alpha.2) (2026-07-29)

## [0.8.0-alpha.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.7.0...cli-v0.8.0-alpha.1) (2026-07-29)

## [0.7.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.6.1...cli-v0.7.0) (2026-07-29)

## [0.6.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.6.0...cli-v0.6.1) (2026-07-29)

## [0.6.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.5.2...cli-v0.6.0) (2026-07-29)

## [0.5.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.5.1...cli-v0.5.2) (2026-07-29)

## [0.5.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.5.0...cli-v0.5.1) (2026-07-29)

## [0.5.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.4.2...cli-v0.5.0) (2026-07-29)

## [0.4.2](https://github.com/nolotus/bun-nolo/compare/cli-v0.4.1...cli-v0.4.2) (2026-07-29)

## [0.4.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.4.0...cli-v0.4.1) (2026-07-29)

## [0.4.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.3.1...cli-v0.4.0) (2026-07-29)

## [0.3.1](https://github.com/nolotus/bun-nolo/compare/cli-v0.3.0...cli-v0.3.1) (2026-07-29)

## [0.3.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.2.0...cli-v0.3.0) (2026-07-29)

## [0.2.0](https://github.com/nolotus/bun-nolo/compare/cli-v0.1.58...cli-v0.2.0) (2026-07-29)

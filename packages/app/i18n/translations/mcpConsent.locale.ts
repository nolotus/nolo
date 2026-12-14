import { Language } from "app/i18n/types";

export default {
  [Language.EN]: {
    translation: {
      mcpConsent: {
        pageTitle: "Authorize {{client}} — Nolo",
        eyebrow: "Nolo MCP Authorization",
        heading: "Connect {{client}} to your Nolo?",
        subtitle:
          "{{client}} will receive an encrypted OAuth 2.1 token scoped to your checked permissions:",
        accountLabel: "Account",
        redirectLabel: "Redirect host",
        endpointLabel: "MCP endpoint",
        permissionsHeading: "Requested permissions",
        optionalExtraPermissionsHeading: "Optional permissions (unchecked by default)",
        optionalTag: "Optional",
        highRiskTag: "High risk",
        manualOptInTag: "Opt-in required",
        highRiskRequestedTemplate:
          "High-risk permissions are unchecked by default and require manual selection (requested: {{items}})",
        highRiskDefaultNote:
          "High-risk permissions (App write/deploy/delete, automation write/run) are unchecked by default and require manual selection",
        highRiskSelectedTemplate: "Selected high-risk permissions (will be granted): {{items}}",
        reconfirmBanner:
          "Consent security policy updated: high-risk permissions (App write/deploy/delete or automation write/run) now require explicit review and manual selection. High-risk options below are unchecked—please select any you wish to grant and confirm again.",
        groups: {
          workspace: "Workspaces & Agents",
          app: "Private Apps",
          automation: "Automations",
          memory: "Personal memory",
          skill: "Skill packages",
        },
        scopes: {
          "mcp:agent:run": {
            title: "Run & manage Agents",
            desc: "Discover agents, start runs, and monitor progress (high-risk approvals stay in Nolo)",
            badge: "Run",
          },
          "mcp:space:read": {
            title: "Search & read Spaces",
            desc: "Search and read your Nolo Spaces, documents, tables, and dialog summaries",
            badge: "Read",
          },
          "mcp:space:write": {
            title: "Write to Spaces & tables",
            desc: "Create documents in Spaces and append rows to existing tables",
            badge: "Write",
          },
          "mcp:app:read": {
            title: "Read private Apps",
            desc: "List your Apps and read source code and deployment status",
            badge: "Read",
          },
          "mcp:app:write": {
            title: "Create, configure & edit Apps",
            desc: "Create Apps, edit or migrate source, manage resource bindings (tables, pages, attachments, agents), and change visibility (including setting an App to public); does not grant deploy or delete",
            badge: "Write",
          },
          "mcp:app:deploy": {
            title: "Deploy private Apps",
            desc: "Build and switch the running version; read deployment status and logs",
            badge: "Deploy",
          },
          "mcp:app:delete": {
            title: "Request App deletion",
            desc: "Request destructive deletion; the App owner must still confirm separately in Nolo",
            badge: "Delete",
          },
          "mcp:memory:read": { title: "Read personal memory", desc: "Read active personal memories; may contain private information", badge: "Read" },
          "mcp:memory:write": { title: "Import personal memory", desc: "Save reviewed external memory; does not grant deletion", badge: "Write" },
          "mcp:automation:read": {
            title: "Read automations",
            desc: "Read your automation definitions and run history",
            badge: "Read",
          },
          "mcp:automation:write": {
            title: "Create and edit automations",
            desc: "Creating or enabling schedules allows automatic execution in the future; does not grant immediate execution",
            badge: "Write",
          },
          "mcp:automation:run": {
            title: "Run automations now",
            desc: "Allows manually triggering your existing automations",
            badge: "Run",
          },
          "mcp:skill:read": {
            title: "Read Skill packages",
            desc: "List and read your own Skill packages, including text-encoded files; reading never runs scripts and never grants trust",
            badge: "Read",
          },
          "mcp:skill:write": {
            title: "Create & update Skill packages",
            desc: "Upload or overwrite your Skill packages (path traversal and bundled .trust-lock.json are rejected, conflicts are never silently overwritten); does not grant script execution — trust is granted only on your machine",
            badge: "Write",
          },
        },
        safetyNote:
          "Raw Nolo credentials are never shared. Sign out of Nolo anytime to revoke issued tokens.",
        allowBtn: "Allow Access",
        denyBtn: "Deny",
        allowLoadingBtn: "Authorizing & redirecting…",
        denyLoadingBtn: "Denying & redirecting…",
        submittingNote: "Please do not click again, redirecting back to client…",
        unconfirmedNote:
          "We could not confirm that authorization finished: this page never returned to {{client}}. Go back to {{client}} to check whether Nolo is connected; if it is not, start the connection over from {{client}}.",
        handoffTitle: "Returning to {{client}} — Nolo",
        handoffHeading: "Taking you back to {{client}}",
        handoffBody:
          "Your decision was recorded. This page sends your browser to the registered callback host {{host}}; {{client}} continues from there.",
        handoffLink: "Continue to {{client}}",
        handoffNote:
          "If nothing happens automatically, use the link above. You can close this page once {{client}} shows the result.",
        selectedTemplate: "{{count}} selected",
        emptySelectionHint: "Select at least 1 permission",
        footerNote: "Protected by OAuth 2.1 · PKCE S256",
      },
    },
  },
  [Language.ZH_CN]: {
    translation: {
      mcpConsent: {
        pageTitle: "授权 {{client}} 访问 Nolo",
        eyebrow: "Nolo MCP 授权",
        heading: "允许 {{client}} 连接你的 Nolo？",
        subtitle: "授权后，{{client}} 将通过加密的 OAuth 2.1 令牌访问你勾选的权限范围：",
        accountLabel: "当前账号",
        redirectLabel: "回调域名",
        endpointLabel: "服务地址",
        permissionsHeading: "请求的权限",
        optionalExtraPermissionsHeading: "可选权限（默认不勾选）",
        optionalTag: "可选",
        highRiskTag: "高风险",
        manualOptInTag: "需手动勾选",
        highRiskRequestedTemplate: "高风险权限默认未勾选，仅手动勾选后授权（本次请求：{{items}}）",
        highRiskDefaultNote:
          "高风险权限（App 修改/部署/删除、自动化写入/执行）默认未勾选，仅手动勾选后生效",
        highRiskSelectedTemplate: "已勾选高风险权限（允许后将授予）：{{items}}",
        reconfirmBanner:
          "授权安全策略已更新：高风险权限（App 修改/部署/删除、自动化写入/执行）须逐项确认并手动勾选。下方高风险选项已取消默认勾选，请核对后重新选择并确认。",
        groups: {
          workspace: "工作空间与 Agent",
          app: "私有 App",
          automation: "自动化",
          memory: "个人记忆",
          skill: "技能包",
        },
        scopes: {
          "mcp:agent:run": {
            title: "运行与管理 Agent",
            desc: "查看可用 Agent、发起任务并跟踪进度（高风险操作仍需二次确认）",
            badge: "执行",
          },
          "mcp:space:read": {
            title: "搜索与读取空间内容",
            desc: "检索并读取空间、文档、表格与对话摘要",
            badge: "只读",
          },
          "mcp:space:write": {
            title: "写入空间文档与表格",
            desc: "在空间中新建文档或向已有表格追加数据行",
            badge: "写入",
          },
          "mcp:app:read": {
            title: "读取私有 App",
            desc: "列出你的 App，并读取源码与部署状态",
            badge: "只读",
          },
          "mcp:app:write": {
            title: "创建、配置与修改 App",
            desc: "创建 App、修改或迁移源码、管理资源绑定（表格/文档/附件/Agent），并可更改可见性（含设为公开 public）；不授予部署或删除权限",
            badge: "写入",
          },
          "mcp:app:deploy": {
            title: "部署私有 App",
            desc: "构建并切换 App 运行版本，查看部署状态与日志",
            badge: "部署",
          },
          "mcp:app:delete": {
            title: "请求删除 App",
            desc: "允许请求破坏性删除；仍须 App 所有者在 Nolo 中另行确认",
            badge: "删除",
          },
          "mcp:memory:read": { title: "读取个人记忆", desc: "读取当前个人记忆，可能包含私人信息", badge: "读取" },
          "mcp:memory:write": { title: "导入个人记忆", desc: "保存审核后的外部记忆，不授予删除权限", badge: "写入" },
          "mcp:automation:read": {
            title: "读取自动化",
            desc: "读取你的自动化定义和运行历史",
            badge: "只读",
          },
          "mcp:automation:write": {
            title: "创建和修改自动化",
            desc: "创建或启用计划允许将来自动执行；不授予立即执行权限",
            badge: "写入",
          },
          "mcp:automation:run": {
            title: "立即执行自动化",
            desc: "允许手动触发你已有的自动化",
            badge: "执行",
          },
          "mcp:skill:read": {
            title: "读取技能包",
            desc: "列出并读取你自己的技能包（含文本编码的文件内容）；读取不会执行脚本，也不授予任何信任",
            badge: "只读",
          },
          "mcp:skill:write": {
            title: "创建与更新技能包",
            desc: "上传或覆盖你自己的技能包（拒绝路径穿越与包内夹带的 .trust-lock.json，冲突绝不静默覆盖）；不授予脚本执行权限——信任只能在你本机授予",
            badge: "写入",
          },
        },
        safetyNote: "原始凭证不会共享给外部应用；退出登录可立即撤销所有已签发令牌。",
        allowBtn: "允许授权",
        denyBtn: "拒绝",
        allowLoadingBtn: "正在授权并跳转…",
        denyLoadingBtn: "正在拒绝并跳转…",
        submittingNote: "请勿重复点击，正在跳转回客户端…",
        unconfirmedNote:
          "未能确认授权是否完成：页面没有跳转回 {{client}}。请回到 {{client}} 查看 Nolo 是否已连接；若未连上，请从 {{client}} 重新发起连接。",
        handoffTitle: "正在返回 {{client}} — Nolo",
        handoffHeading: "正在返回 {{client}}",
        handoffBody:
          "你的选择已记录。本页会把浏览器转到已登记的回调主机 {{host}}，之后由 {{client}} 继续。",
        handoffLink: "继续返回 {{client}}",
        handoffNote: "如果没有自动跳转，请点击上面的链接。{{client}} 显示结果后即可关闭本页。",
        selectedTemplate: "已选 {{count}} 项",
        emptySelectionHint: "请至少选择 1 项权限",
        footerNote: "OAuth 2.1 · PKCE S256 保护",
      },
    },
  },
  [Language.ZH_HANT]: {
    translation: {
      mcpConsent: {
        pageTitle: "授權 {{client}} 存取 Nolo",
        eyebrow: "Nolo MCP 授權",
        heading: "允許 {{client}} 連接你的 Nolo？",
        subtitle: "授權後，{{client}} 將透過加密的 OAuth 2.1 權杖存取你勾選的權限範圍：",
        accountLabel: "目前帳號",
        redirectLabel: "回調網域",
        endpointLabel: "服務位址",
        permissionsHeading: "請求的權限",
        optionalExtraPermissionsHeading: "可選權限（預設不勾選）",
        optionalTag: "可選",
        highRiskTag: "高風險",
        manualOptInTag: "需手動勾選",
        highRiskRequestedTemplate: "高風險權限預設未勾選，僅手動勾選後授權（本次請求：{{items}}）",
        highRiskDefaultNote:
          "高風險權限（App 修改/部署/刪除、自動化寫入/執行）預設未勾選，僅手動勾選後生效",
        highRiskSelectedTemplate: "已勾選高風險權限（允許後將授予）：{{items}}",
        reconfirmBanner:
          "授權安全策略已更新：高風險權限（App 修改/部署/刪除、自動化寫入/執行）須逐項確認並手動勾選。下方高風險選項已取消預設勾選，請核對後重新選擇並確認。",
        groups: {
          workspace: "工作空間與 Agent",
          app: "私有 App",
          automation: "自動化",
          memory: "個人記憶",
          skill: "技能包",
        },
        scopes: {
          "mcp:agent:run": {
            title: "執行與管理 Agent",
            desc: "檢視可用 Agent、發起任務並追蹤進度（高風險操作仍需二次確認）",
            badge: "執行",
          },
          "mcp:space:read": {
            title: "搜尋與讀取空間內容",
            desc: "檢索並讀取空間、文件、表格與對話摘要",
            badge: "唯讀",
          },
          "mcp:space:write": {
            title: "寫入空間文件與表格",
            desc: "在空間中新建文件或向既有表格追加資料列",
            badge: "寫入",
          },
          "mcp:app:read": {
            title: "讀取私有 App",
            desc: "列出你的 App，並讀取原始碼與部署狀態",
            badge: "唯讀",
          },
          "mcp:app:write": {
            title: "建立、設定與修改 App",
            desc: "建立 App、修改或遷移原始碼、管理資源繫結（表格/文件/附件/Agent），並可變更可見性（含設為公開 public）；不授予部署或刪除權限",
            badge: "寫入",
          },
          "mcp:app:deploy": {
            title: "部署私有 App",
            desc: "建置並切換 App 執行版本，檢視部署狀態與日誌",
            badge: "部署",
          },
          "mcp:app:delete": {
            title: "請求刪除 App",
            desc: "允許請求破壞性刪除；仍須 App 擁有者在 Nolo 中另行確認",
            badge: "刪除",
          },
          "mcp:memory:read": { title: "讀取個人記憶", desc: "讀取目前個人記憶，可能包含私人資訊", badge: "讀取" },
          "mcp:memory:write": { title: "匯入個人記憶", desc: "儲存審核後的外部記憶，不授予刪除權限", badge: "寫入" },
          "mcp:automation:read": {
            title: "讀取自動化",
            desc: "讀取你的自動化定義與執行歷史",
            badge: "唯讀",
          },
          "mcp:automation:write": {
            title: "建立與修改自動化",
            desc: "建立或啟用排程允許將來自動執行；不授予立即執行權限",
            badge: "寫入",
          },
          "mcp:automation:run": {
            title: "立即執行自動化",
            desc: "允許手動觸發你既有的自動化",
            badge: "執行",
          },
          "mcp:skill:read": {
            title: "讀取技能包",
            desc: "列出並讀取你自己的技能包（含文字編碼的檔案內容）；讀取不會執行腳本，也不授予任何信任",
            badge: "唯讀",
          },
          "mcp:skill:write": {
            title: "建立與更新技能包",
            desc: "上傳或覆寫你自己的技能包（拒絕路徑穿越與包內夾帶的 .trust-lock.json，衝突絕不靜默覆寫）；不授予腳本執行權限——信任只能在你本機授予",
            badge: "寫入",
          },
        },
        safetyNote: "原始憑證不會分享給外部應用；登出即可立即撤銷所有已簽發權杖。",
        allowBtn: "允許授權",
        denyBtn: "拒絕",
        allowLoadingBtn: "正在授權並跳轉…",
        denyLoadingBtn: "正在拒絕並跳轉…",
        submittingNote: "請勿重複點擊，正在跳轉回用戶端…",
        unconfirmedNote:
          "未能確認授權是否完成：頁面沒有跳轉回 {{client}}。請回到 {{client}} 查看 Nolo 是否已連線；若未連上，請從 {{client}} 重新發起連線。",
        handoffTitle: "正在返回 {{client}} — Nolo",
        handoffHeading: "正在返回 {{client}}",
        handoffBody:
          "你的選擇已記錄。本頁會把瀏覽器轉到已登記的回呼主機 {{host}}，之後由 {{client}} 繼續。",
        handoffLink: "繼續返回 {{client}}",
        handoffNote: "如果沒有自動跳轉，請點擊上面的連結。{{client}} 顯示結果後即可關閉本頁。",
        selectedTemplate: "已選 {{count}} 項",
        emptySelectionHint: "請至少選擇 1 項權限",
        footerNote: "OAuth 2.1 · PKCE S256 保護",
      },
    },
  },
  [Language.JA]: {
    translation: {
      mcpConsent: {
        pageTitle: "{{client}} の Nolo アクセスを許可",
        eyebrow: "Nolo MCP 認証",
        heading: "{{client}} を Nolo に接続しますか？",
        subtitle: "{{client}} は、選択した権限範囲で OAuth 2.1 トークンを受け取ります：",
        accountLabel: "アカウント",
        redirectLabel: "リダイレクト先",
        endpointLabel: "エンドポイント",
        permissionsHeading: "リクエストされた権限",
        optionalExtraPermissionsHeading: "オプションの権限（初期状態では未選択）",
        optionalTag: "オプション",
        highRiskTag: "高リスク",
        manualOptInTag: "要手動選択",
        highRiskRequestedTemplate:
          "高リスク権限は初期状態で未選択です（手動選択時のみ付与／リクエスト：{{items}}）",
        highRiskDefaultNote:
          "高リスク権限（App 変更/デプロイ/削除、自動化作成/実行）は初期状態で未選択です（手動選択時のみ付与）",
        highRiskSelectedTemplate: "選択中の高リスク権限（許可すると付与）：{{items}}",
        reconfirmBanner:
          "同意ポリシーが更新されました：高リスク権限（App の変更・デプロイ・削除、自動化の書込・実行）は個別の確認と手動選択が必要です。下の高リスク項目は未選択になっていますので、確認のうえ選択して再度確定してください。",
        groups: {
          workspace: "ワークスペースと Agent",
          app: "非公開 App",
          automation: "自動化",
          memory: "個人メモリ",
          skill: "スキルパッケージ",
        },
        scopes: {
          "mcp:agent:run": {
            title: "Agent の実行と管理",
            desc: "Agent の一覧取得、実行開始、進捗確認（高リスク操作は Nolo 側で確認が必要）",
            badge: "実行",
          },
          "mcp:space:read": {
            title: "スペースの検索と閲覧",
            desc: "スペース、ドキュメント、テーブル、会話サマリーの検索・閲覧",
            badge: "閲覧",
          },
          "mcp:space:write": {
            title: "スペースへの書き込み",
            desc: "新しいドキュメントの作成および既存テーブルへの行追加",
            badge: "書込",
          },
          "mcp:app:read": {
            title: "非公開 App を読み取る",
            desc: "App の一覧、ソース、デプロイ状態を読み取ります",
            badge: "読み取り",
          },
          "mcp:app:write": {
            title: "App の作成・設定・ソース編集",
            desc: "App の作成、ソース編集・移行、リソース紐付け（テーブル・ページ・添付・Agent）の管理、公開範囲の変更（public 公開を含む）が可能；デプロイ・削除権限は含みません",
            badge: "書き込み",
          },
          "mcp:app:deploy": {
            title: "非公開 App をデプロイ",
            desc: "ビルドして実行バージョンを切り替え、状態とログを確認します",
            badge: "デプロイ",
          },
          "mcp:app:delete": {
            title: "App の削除をリクエスト",
            desc: "破壊的な削除をリクエスト；App の所有者が Nolo 上で別途承認する必要があります",
            badge: "削除",
          },
          "mcp:memory:read": { title: "個人メモリを読む", desc: "現在の個人メモリを読み取る（個人情報を含む場合があります）", badge: "読取" },
          "mcp:memory:write": { title: "個人メモリをインポート", desc: "確認した外部メモリを保存する（削除権限なし）", badge: "書込" },
          "mcp:automation:read": {
            title: "自動化を読み取る",
            desc: "自動化定義と実行履歴を読み取ります",
            badge: "読み取り",
          },
          "mcp:automation:write": {
            title: "自動化の作成と編集",
            desc: "スケジュールを作成または有効化すると将来の自動実行が許可されます；即時実行権限は含みません",
            badge: "書き込み",
          },
          "mcp:automation:run": {
            title: "自動化を今すぐ実行",
            desc: "既存の自動化を手動で実行できます",
            badge: "実行",
          },
          "mcp:skill:read": {
            title: "スキルパッケージを読む",
            desc: "自分のスキルパッケージを一覧・取得します（テキストエンコードされたファイル内容を含む）。読み取りはスクリプトを実行せず、信頼も付与しません",
            badge: "読取",
          },
          "mcp:skill:write": {
            title: "スキルパッケージを作成・更新",
            desc: "自分のスキルパッケージをアップロード・上書きします（パス遡行と同梱の .trust-lock.json は拒否、競合は黙って上書きしません）。スクリプト実行権限は付与されません — 信頼はお使いのマシンでのみ付与できます",
            badge: "書込",
          },
        },
        safetyNote:
          "Nolo の認証情報は共有されません。サインアウトするとトークンは即座に失効します。",
        allowBtn: "アクセスを許可",
        denyBtn: "拒否",
        allowLoadingBtn: "認証してリダイレクト中…",
        denyLoadingBtn: "拒否してリダイレクト中…",
        submittingNote: "重複クリックせずにお待ちください。クライアントへ戻っています…",
        unconfirmedNote:
          "認證が完了したかを確認できませんでした：このページから {{client}} へ戻っていません。{{client}} に戻って Nolo が接続されているか確認し、接続されていない場合は {{client}} から接続をやり直してください。",
        handoffTitle: "{{client}} へ戻ります — Nolo",
        handoffHeading: "{{client}} へ戻ります",
        handoffBody:
          "選択は記録されました。このページから登録済みのコールバック先 {{host}} へ移動し、その先は {{client}} が続行します。",
        handoffLink: "{{client}} へ戻る",
        handoffNote:
          "自動で移動しない場合は上のリンクを使用してください。{{client}} に結果が表示されたらこのページを閉じてかまいません。",
        selectedTemplate: "{{count}} 件選択中",
        emptySelectionHint: "1 つ以上の権限を選択してください",
        footerNote: "OAuth 2.1 · PKCE S256 で保護されています",
      },
    },
  },
};

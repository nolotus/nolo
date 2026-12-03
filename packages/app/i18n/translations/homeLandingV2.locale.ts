import { Language } from "../types";

// Guest home copy (Phase 2 revamp — subtraction first).
// Source of truth: docs/product-positioning.md (v0.5).
// Subscriptions / BYOK / local models appear strictly ONCE on the page (in `traits`).
// Relay steps replay a real cross-machine run recorded 2026-10-04 on production.

const en = {
  homeLandingV2: {
    hero: {
      title: "Your AI team,\nworking on your own data.",
      lead: "Build persistent agents around your tables, pages, and apps—collaborating, reviewing, and shipping on your terms.",
    },
    cta: {
      primary: "Start for free",
      workspace: "Open workspace",
      download: "Download Nolo",
      starterNote: "Free to start upon signup · Pay-as-you-go",
    },
    stage: {
      label: "User-built Apps and Agent Relay",
      appEyebrow: "Apps on your data",
      appTitle: "Custom apps and persistent agents, sharing the same workspace",
      appDesc: "Your apps read and write directly to your own tables and pages while agents plan, build, and review in the background.",
      deliverableTag: "Live deliverable",
      deliverableTitle: "Nolo 3D World-Maker",
      deliverableDesc: "A playable 3D building app shipped with Nolo Agents—try it in the browser, with workspace drafts and controller settings backed by your own Table.",
      deliverableAction: "Try /game",
    },
    relay: {
      label: "A real handoff",
      done: "Review passed",
      viewRun: "View this run",
      note: "Recorded run: one prompt, three agents handing off across two machines.",
      steps: [
        { role: "Plan", model: "GPT", machine: "Mac", seconds: "9.7s" },
        { role: "Build", model: "DeepSeek", machine: "Linux", seconds: "12.7s" },
        { role: "Review", model: "Gemini", machine: "Mac", seconds: "17.7s" },
      ],
    },
    steps: {
      title: "How a team runs in Nolo",
      items: [
        {
          num: "01",
          title: "Define persistent agents",
          body: "Each agent keeps its role, model, and long-term memory across conversations.",
        },
        {
          num: "02",
          title: "Work directly on your data",
          body: "Agents collaborate around your tables, pages, and custom apps—handing off automatically.",
        },
        {
          num: "03",
          title: "Cross-check and ship",
          body: "An independent model reviews the work with traceable outputs before it lands.",
        },
      ],
    },
    traits: [
      "Your subscriptions, API keys (BYOK), or local models",
      "Run locally or in the cloud",
      "Open-source client, your data stays yours",
    ],
    faq: {
      title: "Questions people ask",
      items: [
        {
          question: "How is this different from giving an AI skills or MCP tools?",
          answer: "Skills and MCP add capabilities to one agent. Nolo coordinates a team—who builds, who reviews, where it runs, and what data it operates on.",
        },
        {
          question: "Where do the agents run?",
          answer: "In the cloud or on a computer you connect via nolo connect. Local machines stay in your control and must be online when targeted.",
        },
        {
          question: "Where do my conversations and data live?",
          answer: "When agents run on your own machines, files and commands stay there. The client is open source so you can audit what it does.",
        },
      ],
    },
    closing: {
      label: "Get started",
      title: "Put your AI team to work.",
      trust: ["Open-source client", "Releases match public source"],
      source: "View source",
      makerLead: "Built by independent developer Zhang Bin ·",
      makerNote: "Used daily to build and run Nolo itself",
    },
  },
};

const zhCN = {
  homeLandingV2: {
    hero: {
      title: "让你的 AI 团队，\n在你的数据上持续干活。",
      lead: "围绕你的表格、文档与应用，用自然语言组建多个 Agent 持续协作、审查并交付结果。",
    },
    cta: {
      primary: "免费开始",
      workspace: "进入工作区",
      download: "下载 Nolo",
      starterNote: "注册即可免费开始 · 按实际消耗计费",
    },
    stage: {
      label: "用户自建 App 与 Agent 接力协作",
      appEyebrow: "长在你的数据上",
      appTitle: "自建应用与持久 Agent，共用同一份工作区数据",
      appDesc: "你制作的应用直接读写自己的表格与文档，持久化 Agent 在后台持续规划、执行、审查并沉淀结果。",
      deliverableTag: "真实交付物",
      deliverableTitle: "Nolo 3D 世界构建器",
      deliverableDesc: "由 Nolo Agent 协作交付的可交互 3D 沙盒——不仅是一个静态网页，登录工作区后世界草稿与手柄设置可直接存入你自己的 Table。",
      deliverableAction: "打开 /game 试玩",
    },
    relay: {
      label: "一次真实的接力",
      done: "审查通过",
      viewRun: "查看这次运行",
      note: "真实运行记录：一句话触发，三个 Agent 在两台机器上接力完成。",
      steps: [
        { role: "规划", model: "GPT", machine: "Mac", seconds: "9.7 秒" },
        { role: "实现", model: "DeepSeek", machine: "Linux", seconds: "12.7 秒" },
        { role: "审查", model: "Gemini", machine: "Mac", seconds: "17.7 秒" },
      ],
    },
    steps: {
      title: "一支 AI 团队如何运转",
      items: [
        {
          num: "01",
          title: "定义持久 Agent",
          body: "每个 Agent 长期保留角色、模型与记忆，跨对话持续协作，不用每次重教。",
        },
        {
          num: "02",
          title: "围绕你的数据接力",
          body: "直接读写你的表格、文档与自建 App，一步完成后自动唤醒下一棒。",
        },
        {
          num: "03",
          title: "独立审查并交付",
          body: "由另一家模型独立把关，保留分歧与完整过程证据，结论沉淀可追溯。",
        },
      ],
    },
    traits: [
      "自带订阅、API Key（BYOK）或本地模型",
      "本地或云端运行",
      "客户端开源，数据归你所有",
    ],
    faq: {
      title: "常见问题",
      items: [
        {
          question: "这和给 AI 装 skill、接 MCP 有什么不同？",
          answer: "skill 和 MCP 是给单个 Agent 加能力；Nolo 管理的是一支团队——谁来做、谁来审、在哪台机器跑、围绕哪些数据持续协作。",
        },
        {
          question: "Agent 跑在哪里？",
          answer: "可在云端运行，也可跑在你通过 nolo connect 连上的 Mac、Linux 或自有服务器上（目标机器需在线）。",
        },
        {
          question: "我的对话和数据归谁？",
          answer: "在自有机器上运行时，文件与命令留在本地；客户端代码开源，行为可审计，数据归你所有。",
        },
      ],
    },
    closing: {
      label: "开始使用",
      title: "让你的 AI 团队开始干活。",
      trust: ["客户端开源", "发布版本可对应源码"],
      source: "查看源码",
      makerLead: "独立开发者张斌出品 ·",
      makerNote: "Nolo 本身也运行在这套工作区与 Agent 接力之上",
    },
  },
};

const zhHant = {
  homeLandingV2: {
    hero: {
      title: "讓你的 AI 團隊，\n在你的資料上持續工作。",
      lead: "圍繞你的表格、文件與應用，用自然語言組建多個 Agent 持續協作、審查並交付結果。",
    },
    cta: {
      primary: "免費開始",
      workspace: "進入工作區",
      download: "下載 Nolo",
      starterNote: "註冊即可免費開始 · 按實際消耗計費",
    },
    stage: {
      label: "用戶自建 App 與 Agent 接力協作",
      appEyebrow: "長在你的資料上",
      appTitle: "自建應用與持久 Agent，共用同一份工作區資料",
      appDesc: "你製作的應用直接讀寫自己的表格與文件，持久化 Agent 在背景持續規劃、執行、審查並沉澱結果。",
      deliverableTag: "真實交付物",
      deliverableTitle: "Nolo 3D 世界構建器",
      deliverableDesc: "由 Nolo Agent 協作交付的可互動 3D 沙盒——不只是靜態網頁，登入工作區後世界草稿與手把設定可直接寫入你自己的 Table。",
      deliverableAction: "開啟 /game 試玩",
    },
    relay: {
      label: "一次真實的接力",
      done: "審查通過",
      viewRun: "查看這次運行",
      note: "真實運行記錄：一句話觸發，三個 Agent 在兩台機器上接力完成。",
      steps: [
        { role: "規劃", model: "GPT", machine: "Mac", seconds: "9.7 秒" },
        { role: "實現", model: "DeepSeek", machine: "Linux", seconds: "12.7 秒" },
        { role: "審查", model: "Gemini", machine: "Mac", seconds: "17.7 秒" },
      ],
    },
    steps: {
      title: "一支 AI 團隊如何運轉",
      items: [
        {
          num: "01",
          title: "定義持久 Agent",
          body: "每個 Agent 長期保留角色、模型與記憶，跨對話持續協作。",
        },
        {
          num: "02",
          title: "圍繞你的資料接力",
          body: "直接讀寫你的表格、文件與自建 App，一步完成後自動喚醒下一棒。",
        },
        {
          num: "03",
          title: "獨立審查並交付",
          body: "由另一家模型獨立把關，保留分歧與完整過程證據。",
        },
      ],
    },
    traits: [
      "自帶訂閱、API Key（BYOK）或本機模型",
      "本機或雲端運行",
      "用戶端開源，資料歸你所有",
    ],
    faq: {
      title: "常見問題",
      items: [
        {
          question: "這和給 AI 裝 skill、接 MCP 有什麼不同？",
          answer: "skill 和 MCP 是給單個 Agent 加能力；Nolo 管理的是一支團隊——誰來做、誰來審、在哪台機器跑、圍繞哪些資料持續協作。",
        },
        {
          question: "Agent 跑在哪裡？",
          answer: "可在雲端運行，也可跑在你透過 nolo connect 連上的 Mac、Linux 或自有伺服器上。",
        },
        {
          question: "我的對話和資料歸誰？",
          answer: "在自有機器上運行時，檔案與命令留在本地；用戶端程式碼開源，行為可審計。",
        },
      ],
    },
    closing: {
      label: "開始使用",
      title: "讓你的 AI 團隊開始工作。",
      trust: ["用戶端開源", "發布版本可對應源碼"],
      source: "查看源碼",
      makerLead: "獨立開發者張斌出品 ·",
      makerNote: "Nolo 本身也運行在這套工作區與 Agent 接力之上",
    },
  },
};

const ja = {
  homeLandingV2: {
    hero: {
      title: "あなたの AI チームが、\nあなたのデータで動き続ける。",
      lead: "テーブル、ページ、自作アプリを軸に複数のエージェントを組み、協調・レビュー・納品まで一貫して進められます。",
    },
    cta: {
      primary: "無料で始める",
      workspace: "ワークスペースを開く",
      download: "Nolo をダウンロード",
      starterNote: "登録してすぐ無料で開始 · 使った分だけ課金",
    },
    stage: {
      label: "自作アプリとエージェントの連携",
      appEyebrow: "自分のデータの上で動くアプリ",
      appTitle: "自作アプリと永続エージェントが同じワークスペースを共有",
      appDesc: "アプリは自分のテーブルやページを直接読み書きし、エージェントが裏側で計画・実装・レビューを続けます。",
      deliverableTag: "実際の成果物",
      deliverableTitle: "Nolo 3D ワールドビルダー",
      deliverableDesc: "Nolo エージェントで構築された遊べる 3D サンドボックス。ワークスペース連携時はワールド下書きやパッド設定を自分の Table に保存できます。",
      deliverableAction: "/game を試す",
    },
    relay: {
      label: "実際のリレー記録",
      done: "レビュー通過",
      viewRun: "この実行を見る",
      note: "実測ログ：ひとことの指示で 3 つのエージェントが 2 台のマシンをまたいで完遂。",
      steps: [
        { role: "計画", model: "GPT", machine: "Mac", seconds: "9.7 秒" },
        { role: "実装", model: "DeepSeek", machine: "Linux", seconds: "12.7 秒" },
        { role: "レビュー", model: "Gemini", machine: "Mac", seconds: "17.7 秒" },
      ],
    },
    steps: {
      title: "Nolo でチームが動く仕組み",
      items: [
        {
          num: "01",
          title: "永続エージェントを定義",
          body: "役割・モデル・長期記憶を保持したまま、会話をまたいで働き続けます。",
        },
        {
          num: "02",
          title: "自分のデータ上でリレー",
          body: "テーブル・ページ・自作アプリを直接操作し、次工程へ自動で引き継ぎます。",
        },
        {
          num: "03",
          title: "独立レビューで仕上げる",
          body: "別モデルが独立して検証し、根拠と結果を追跡可能な形で残します。",
        },
      ],
    },
    traits: [
      "ご自身のサブスク・API キー（BYOK）・ローカルモデル対応",
      "ローカルまたはクラウドで実行",
      "オープンソースクライアント・データは自分の手元に",
    ],
    faq: {
      title: "よくある質問",
      items: [
        {
          question: "単一 AI にスキルや MCP を足すのと何が違いますか？",
          answer: "スキルや MCP は 1 体の能力拡張です。Nolo は誰が作り、誰がレビューし、どこで動かすかというチーム全体を運用します。",
        },
        {
          question: "エージェントはどこで動きますか？",
          answer: "クラウド、または nolo connect で接続したご自身の Mac / Linux / サーバー上で実行できます。",
        },
        {
          question: "会話やデータはどこに保存されますか？",
          answer: "自分のマシンで実行する場合、ファイルとコマンドは手元に残ります。クライアントはオープンソースで監査可能です。",
        },
      ],
    },
    closing: {
      label: "さあ始めよう",
      title: "あなたの AI チームを動かそう。",
      trust: ["オープンソースクライアント", "リリースと公開ソースが一致"],
      source: "ソースを見る",
      makerLead: "個人開発者 Zhang Bin が開発 ·",
      makerNote: "Nolo 自身の開発・運用にも毎日使われています",
    },
  },
};

const ko = {
  homeLandingV2: {
    hero: {
      title: "내 데이터 위에서 계속 일하는\n나만의 AI 팀.",
      lead: "테이블, 페이지, 직접 만든 앱을 중심으로 여러 에이전트를 구성해 협업·검토·완료까지 자동으로 이어갑니다.",
    },
    cta: {
      primary: "무료로 시작하기",
      workspace: "워크스페이스 열기",
      download: "Nolo 다운로드",
      starterNote: "가입 즉시 무료 시작 · 사용한 만큼 결제",
    },
    stage: {
      label: "사용자 제작 앱과 에이전트 협업",
      appEyebrow: "내 데이터 위의 앱",
      appTitle: "직접 만든 앱과 영속 에이전트가 같은 워크스페이스를 공유",
      appDesc: "앱이 내 테이블과 페이지를 직접 읽고 쓰는 동안, 에이전트가 백그라운드에서 계획·구현·검토를 이어갑니다.",
      deliverableTag: "실제 결과물",
      deliverableTitle: "Nolo 3D 월드 빌더",
      deliverableDesc: "Nolo 에이전트와 함께 만든 실행 가능한 3D 샌드박스 앱입니다. 워크스페이스에서는 월드 초안과 패드 설정을 내 Table에 저장합니다.",
      deliverableAction: "/game 실행해보기",
    },
    relay: {
      label: "실제 릴레이 기록",
      done: "검토 통과",
      viewRun: "이 실행 보기",
      note: "실제 실행 기록: 한 문장으로 세 에이전트가 두 대의 머신에서 이어서 완료.",
      steps: [
        { role: "계획", model: "GPT", machine: "Mac", seconds: "9.7초" },
        { role: "구현", model: "DeepSeek", machine: "Linux", seconds: "12.7초" },
        { role: "검토", model: "Gemini", machine: "Mac", seconds: "17.7초" },
      ],
    },
    steps: {
      title: "Nolo에서 팀이 작동하는 방식",
      items: [
        {
          num: "01",
          title: "영속 에이전트 정의",
          body: "각 에이전트가 역할, 모델, 장기 기억을 유지한 채 대화를 넘어 협업합니다.",
        },
        {
          num: "02",
          title: "내 데이터 위에서 자동 릴레이",
          body: "테이블, 페이지, 커스텀 앱을 직접 다루며 다음 단계로 자동 인계합니다.",
        },
        {
          num: "03",
          title: "독립 검토 후 완료",
          body: "다른 모델이 독립적으로 교차 검증하고 추적 가능한 결과를 남깁니다.",
        },
      ],
    },
    traits: [
      "내 구독, API 키(BYOK), 로컬 모델 모두 지원",
      "로컬 또는 클라우드 실행",
      "오픈소스 클라이언트, 데이터 소유권 보장",
    ],
    faq: {
      title: "자주 묻는 질문",
      items: [
        {
          question: "단일 AI에 스킬이나 MCP를 붙이는 것과 무엇이 다른가요?",
          answer: "스킬과 MCP는 하나의 에이전트에 기능을 더합니다. Nolo는 누가 만들고, 누가 검토하고, 어디서 실행할지 팀 전체를 조율합니다.",
        },
        {
          question: "에이전트는 어디에서 실행되나요?",
          answer: "클라우드나 nolo connect로 연결한 본인의 Mac, Linux, 서버에서 실행됩니다.",
        },
        {
          question: "내 대화와 데이터는 어디에 저장되나요?",
          answer: "본인 머신에서 실행할 때 파일과 명령은 로컬에 남습니다. 클라이언트는 오픈소스로 투명하게 확인할 수 있습니다.",
        },
      ],
    },
    closing: {
      label: "시작하기",
      title: "지금 AI 팀에게 일을 맡겨보세요.",
      trust: ["오픈소스 클라이언트", "공개 소스와 일치하는 릴리스"],
      source: "소스 보기",
      makerLead: "독립 개발자 Zhang Bin 제작 ·",
      makerNote: "Nolo 자체 개발과 운영에도 매일 사용합니다",
    },
  },
};

const de = {
  homeLandingV2: {
    hero: {
      title: "Dein KI-Team,\ndirekt auf deinen eigenen Daten.",
      lead: "Stelle dauerhafte Agenten rund um deine Tabellen, Seiten und Apps zusammen – sie planen, prüfen und liefern gemeinsam.",
    },
    cta: {
      primary: "Kostenlos starten",
      workspace: "Workspace öffnen",
      download: "Nolo herunterladen",
      starterNote: "Kostenloser Start nach Anmeldung · Nutzungsgerechte Abrechnung",
    },
    stage: {
      label: "Eigene Apps und Agenten-Übergabe",
      appEyebrow: "Apps auf deinen Daten",
      appTitle: "Eigene Apps und dauerhafte Agenten im selben Workspace",
      appDesc: "Deine Apps lesen und schreiben direkt in deine Tabellen und Seiten, während Agenten im Hintergrund planen, bauen und prüfen.",
      deliverableTag: "Echtes Ergebnis",
      deliverableTitle: "Nolo 3D World-Maker",
      deliverableDesc: "Eine direkt im Browser spielbare 3D-Bau-App aus Nolo – im Workspace speichern Entwürfe und Controller-Einstellungen in deiner eigenen Table.",
      deliverableAction: "/game ausprobieren",
    },
    relay: {
      label: "Eine echte Übergabe",
      done: "Prüfung bestanden",
      viewRun: "Lauf ansehen",
      note: "Aufgezeichneter Lauf: ein Satz, drei Agenten auf zwei Rechnern.",
      steps: [
        { role: "Planen", model: "GPT", machine: "Mac", seconds: "9,7s" },
        { role: "Bauen", model: "DeepSeek", machine: "Linux", seconds: "12,7s" },
        { role: "Prüfen", model: "Gemini", machine: "Mac", seconds: "17,7s" },
      ],
    },
    steps: {
      title: "So arbeitet ein Team in Nolo",
      items: [
        {
          num: "01",
          title: "Dauerhafte Agenten definieren",
          body: "Jeder Agent behält Rolle, Modell und Langzeitgedächtnis über Gespräche hinweg.",
        },
        {
          num: "02",
          title: "Direkt auf deinen Daten übergeben",
          body: "Agenten arbeiten auf deinen Tabellen, Seiten und Apps und übergeben automatisch weiter.",
        },
        {
          num: "03",
          title: "Unabhängig prüfen und liefern",
          body: "Ein anderes Modell prüft das Ergebnis nachvollziehbar vor dem Abschluss.",
        },
      ],
    },
    traits: [
      "Eigene Abos, API-Keys (BYOK) oder lokale Modelle",
      "Lokal oder in der Cloud ausführen",
      "Open-Source-Client, deine Daten bleiben deine",
    ],
    faq: {
      title: "Häufige Fragen",
      items: [
        {
          question: "Worin liegt der Unterschied zu Skills oder MCP-Tools?",
          answer: "Skills und MCP erweitern einen einzelnen Agenten. Nolo koordiniert ein ganzes Team – wer baut, wer prüft, wo es läuft und auf welchen Daten.",
        },
        {
          question: "Wo laufen die Agenten?",
          answer: "In der Cloud oder auf einem per nolo connect verbundenen Mac, Linux-Rechner oder eigenen Server.",
        },
        {
          question: "Wo bleiben meine Gespräche und Daten?",
          answer: "Auf deinen eigenen Rechnern bleiben Dateien und Befehle lokal. Der Client ist Open Source und vollständig einsehbar.",
        },
      ],
    },
    closing: {
      label: "Loslegen",
      title: "Lass dein KI-Team an die Arbeit gehen.",
      trust: ["Open-Source-Client", "Releases entsprechen dem öffentlichen Code"],
      source: "Quellcode ansehen",
      makerLead: "Entwickelt vom unabhängigen Entwickler Zhang Bin ·",
      makerNote: "Täglich im Einsatz für Bau und Betrieb von Nolo selbst",
    },
  },
};

const es = {
  homeLandingV2: {
    hero: {
      title: "Tu equipo de IA,\ntrabajando sobre tus propios datos.",
      lead: "Crea agentes persistentes en torno a tus tablas, páginas y apps: colaboran, revisan y entregan resultados a tu manera.",
    },
    cta: {
      primary: "Empezar gratis",
      workspace: "Abrir espacio de trabajo",
      download: "Descargar Nolo",
      starterNote: "Empieza gratis al registrarte · Pago por uso",
    },
    stage: {
      label: "Apps propias y relevo entre agentes",
      appEyebrow: "Apps sobre tus datos",
      appTitle: "Tus apps y agentes persistentes en el mismo espacio",
      appDesc: "Tus apps leen y escriben directamente en tus tablas y páginas mientras los agentes planifican, construyen y revisan en segundo plano.",
      deliverableTag: "Entregable real",
      deliverableTitle: "Nolo 3D World-Maker",
      deliverableDesc: "Una app 3D interactiva entregada con agentes de Nolo: pruébala en el navegador y guarda borradores y ajustes de mando en tu propia Table.",
      deliverableAction: "Probar /game",
    },
    relay: {
      label: "Un relevo real",
      done: "Revisión aprobada",
      viewRun: "Ver esta ejecución",
      note: "Ejecución registrada: una instrucción, tres agentes relevándose en dos equipos.",
      steps: [
        { role: "Plan", model: "GPT", machine: "Mac", seconds: "9,7s" },
        { role: "Build", model: "DeepSeek", machine: "Linux", seconds: "12,7s" },
        { role: "Revisión", model: "Gemini", machine: "Mac", seconds: "17,7s" },
      ],
    },
    steps: {
      title: "Cómo trabaja un equipo en Nolo",
      items: [
        {
          num: "01",
          title: "Define agentes persistentes",
          body: "Cada agente conserva su rol, modelo y memoria a largo plazo entre conversaciones.",
        },
        {
          num: "02",
          title: "Trabaja sobre tus datos",
          body: "Los agentes operan directamente sobre tus tablas, páginas y apps con relevo automático.",
        },
        {
          num: "03",
          title: "Revisión independiente y entrega",
          body: "Otro modelo revisa el trabajo con trazabilidad completa antes de cerrar.",
        },
      ],
    },
    traits: [
      "Tus suscripciones, API keys (BYOK) o modelos locales",
      "Ejecuta en local o en la nube",
      "Cliente open source, tus datos siguen siendo tuyos",
    ],
    faq: {
      title: "Preguntas frecuentes",
      items: [
        {
          question: "¿En qué se diferencia de añadir skills o herramientas MCP?",
          answer: "Skills y MCP amplían un solo agente. Nolo coordina un equipo: quién ejecuta, quién revisa, dónde corre y sobre qué datos trabaja.",
        },
        {
          question: "¿Dónde se ejecutan los agentes?",
          answer: "En la nube o en tu propio Mac, Linux o servidor conectado mediante nolo connect.",
        },
        {
          question: "¿Dónde viven mis conversaciones y datos?",
          answer: "Al ejecutarse en tus equipos, archivos y comandos permanecen locales. El cliente es de código abierto y auditable.",
        },
      ],
    },
    closing: {
      label: "Empezar",
      title: "Pon a trabajar a tu equipo de IA.",
      trust: ["Cliente open source", "Versiones verificables con el código público"],
      source: "Ver código",
      makerLead: "Creado por el desarrollador independiente Zhang Bin ·",
      makerNote: "Usado a diario para construir y mantener Nolo",
    },
  },
};

export default {
  [Language.EN]: { translation: en },
  [Language.ZH_CN]: { translation: zhCN },
  [Language.ZH_HANT]: { translation: zhHant },
  [Language.JA]: { translation: ja },
  [Language.KO]: { translation: ko },
  [Language.DE]: { translation: de },
  [Language.ES]: { translation: es },
};

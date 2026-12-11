import { buildSkillDocMarkdown, type SkillDocConfig } from "./skillDocProtocol";

export const PRODUCT_DEMO_VIDEO_SKILL_SLUG = "product-demo-video";
export const PRODUCT_DEMO_VIDEO_SKILL_ID = "builtin-product-demo-video-skill-v1";

export function buildProductDemoVideoSkillConfig(): SkillDocConfig {
  return {
    version: "0.1",
    kind: "skill",
    id: PRODUCT_DEMO_VIDEO_SKILL_ID,
    name: "产品动态交互演示视频制作（product-demo-video）",
    description:
      "使用 Playwright 硬件加速录屏 + Edge-TTS 神经网络配音 + 同步字幕条 + FFmpeg 混音，一键录制 60fps、零停顿、无弹窗遮挡的产品全链路动态演示视频（MP4）。",
    triggerMode: "explicit",
  };
}

const BODY = `# 产品动态交互演示视频制作（product-demo-video）

面向 Web 应用、Nolo App、3D 参数化工作台与 SaaS 产品的自动化演示视频制作流程。核心原则是 **Voiceover-Driven Timing（配音驱动时间轴）**：先生成每幕配音并测量精确时长，再让浏览器脚本严格按每幕时长执行真实交互，彻底告别静态 PPT 截图轮播与音画脱节。

## 一、标准 5 步流水线

### 1. 策划紧凑分镜（控制总时长 45~75 秒）
- 按「**开场亮点 → 核心交互 → AI/数据闭环 → 交付产出**」拆成 5~7 幕，每幕 7~12 秒。
- 每幕只讲 1 个核心卖点，旁白控制在 25~45 字，语速设为 \`+12%~+15%\`，零废话、零干等。

### 2. 先生成配音并输出 \`manifest.json\`
- 使用 \`edge-tts\`（如 \`zh-CN-XiaoxiaoNeural\` 或 \`zh-CN-YunxiNeural\`）为每一幕生成独立 \`.mp3\`；
- 用 \`ffprobe\` 读取每段音频的精确时长（保留 2 位小数）写入 \`manifest.json\`，作为后续录屏每一幕的硬时间基准。

### 3. 预登录保存 \`storageState\`（避免登录画面进入视频）
- 如果产品需要登录才能展示完整数据或大模型流式对话，先在独立的预备 Context 中完成登录并持久化 \`storageState\`（含 Cookie + \`localStorage\`）。
- 正式录屏的 Context 直接加载该 \`storageState\`，开场第 1 秒就是干净的已登录主界面；同时挂一个定时兜底关闭任何偶发提示弹窗。

### 4. Playwright 硬件 GPU 真实交互录屏
- **开启硬件 GPU（严禁 SwiftShader 软件渲染）**：在有图形环境的机器上以 \`headless: false\` 启动系统 Chrome，带上 \`--enable-webgl --ignore-gpu-blocklist --enable-gpu-rasterization\`，确保 3D/Canvas 稳定跑满 **60fps+**，避免掉帧把 60 秒脚本拖成 150 秒。
- **杜绝拖拽误选文字（蓝选）**：同时在主页面与目标 \`iframe\` 内注入 \`* { user-select: none !important; -webkit-user-select: none !important; }\`，3D 拖拽严格限定在 \`<canvas>\` 的 \`boundingBox()\` 内部，并在每次 \`mouse.up()\` 后清理选区。
- **增强视觉引导**：注入轻量前端浮层——柔和圆点光标、点击扩散波纹（\`__demoRipple\`）以及底部半透明毛玻璃字幕条（\`__demo_subtitle\`），与每幕同步切换。
- **严格卡点**：每幕记录真实 \`startSec\`，动作结束后用 \`waitUntil(t0, scene.duration)\` 对齐音频时长，生成 \`timeline.json\`。

### 5. FFmpeg 精准混音与交付前逐幕自检（必须执行）
- 计算片头等待偏移 \`lead_trim = max(0, video_dur - timeline_span - 0.5)\`，裁剪掉页面初始化等待。
- 用 \`adelay\` 将每段 \`.mp3\` 精准对齐到 \`timeline[i].startSec * 1000\` 毫秒，经 \`amix\` 混音后以 \`libx264 (yuv420p) + aac (192k) + -movflags +faststart\` 封装成微信/飞书/网页通用的 MP4。
- **强制交付自检**：交付前必须用 \`ffmpeg -ss <t> -vframes 1\` 对每一幕抽取关键帧并亲眼核对：
  1. 无登录弹窗、无遮罩、无报错红字；
  2. 无拖拽产生的蓝色文字选中；
  3. 3D/动画帧率流畅，画面与底部字幕、旁白严格同步；
  4. 删除旧版/草稿视频，只保留最终验收通过的成片。`;

export function buildProductDemoVideoSkillContent(): string {
  return buildSkillDocMarkdown({
    body: BODY,
    skillConfig: buildProductDemoVideoSkillConfig(),
  });
}

# Paper Mentor

读论文用的桌面应用（Windows）。三栏布局：

- **左栏**：打开一个文件夹，按目录树浏览里面的 PDF；也可以导入（复制）PDF 到这个文件夹，或直接把 PDF 拖进窗口。另有"大纲"页签显示论文自带的章节目录。
- **中间**：PDF 阅读器，旁边并排显示当前页的中文译文（可拖动分隔条调整比例，可隐藏）。文字可以选中、复制。
- **右栏**：针对当前论文向 AI 提问，可以打字，也可以直接开口说；另有"笔记"页签。

其他功能：

- 复制 PDF 文字时自动合并断行、还原连字符，粘贴到 DeepL 等软件时句子不会被打断（可在设置里关闭）。
- 选中文字后弹出工具条：复制 / 提问 / 解释 / 翻译 / 摘录到笔记。
- 译文按页缓存；可逐页翻译、自动翻译当前页或一键翻译全文。翻译引擎可选当前的 AI 模型或 DeepL API。
- 每篇论文的对话、笔记、译文和阅读位置都会保存，下次打开自动恢复（按文件内容识别，改名或移动文件不影响）。
- 手写批注：点工具栏的笔形按钮进入手写模式，用数位板的笔（或鼠标）直接在论文上写。笔画粗细跟随压感，有笔、荧光笔、橡皮（擦整笔），可选颜色和粗细，支持撤销 / 重做（Ctrl+Z / Ctrl+Y）。手写内容按论文保存，随缩放一起放大缩小；按 Esc 或点"完成"回到选择文字。
- 多家 AI：Claude、ChatGPT（OpenAI）、DeepSeek，以及任何提供 OpenAI 兼容接口的厂商（通义千问、Kimi、智谱、硅基流动……）。每家的 Key、地址和模型分别保存，在设置里随时切换；"获取模型列表"会列出这个 Key 当前能用的模型。
- 语音对话：点提问框旁的话筒，边读边开口提问，AI 把回答读出来，读完继续听。说话停顿约 1.5 秒算一句；可以点"说完了"立即发送、点"打断"让它停下。先在 PDF 里选中一段文字点"提问"，再开口，问的就是这段话。
- 论文内查找（Ctrl+F）、缩放（Ctrl+滚轮）、页码跳转；按住鼠标右键（或笔的侧键）拖动可以移动页面。

## 使用

双击 `release/Paper Mentor <版本号>/PaperMentor.exe`。同一时间只能开一个 Paper Mentor：换新版本前先关掉旧的窗口。

第一次使用 AI 功能前，点右上角的设置按钮，选择厂商并填写它的 API Key，再选一个模型。Key 只保存在本机，并用 Windows 账户加密。通过中转或网关访问时，在同一处填写 Base URL。请求走系统代理。

各家模型的差别：Claude 可以直接读整份 PDF（能看到图表和公式的版面，扫描版也能读）；其他厂商的模型读的是从 PDF 提取出的文字，看不到图片。

语音对话需要另外配置一个语音识别服务（设置 →"语音对话"），用来把说的话转成文字，默认是硅基流动的 SenseVoice，也可以用 OpenAI 的 Whisper 或任何兼容 `/audio/transcriptions` 的接口。朗读用 Windows 自带的中文语音，不需要 Key。用音箱外放时，朗读期间麦克风是暂停的；戴耳机时可以在设置里打开"开口就能打断"。录音只在话筒按钮亮着时进行，每句话说完后发给所配置的语音识别服务，不在本机保存。

数据保存在 `%APPDATA%\Paper Mentor\`。

## 开发

```bash
npm install
npm run dev        # 开发模式（热更新）
npm test           # 单元测试
npm run typecheck
npm run package    # 构建并打包到 release/Paper Mentor <版本号>/
```

Electron 的运行时在第一次启动时下载；网络慢时可以先设置
`ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。

端到端测试会启动真实的应用，用一个本地的假服务代替 Anthropic、OpenAI 兼容接口和语音识别接口，用一段生成的声音代替麦克风，不需要 Key，也不会出声：

```bash
npm run build
node tests/e2e/smoke.mjs <放有一个 PDF 的文件夹>
# 测试打包后的 exe：先设置环境变量 PAPER_MENTOR_EXE 为 exe 的完整路径
```

## 结构

| 路径 | 内容 |
|---|---|
| `src/main/` | Electron 主进程：窗口、文件读写（`files.ts`）、设置与每篇论文的数据（`store.ts`）、调用各家 AI、语音识别和 DeepL（`ai.ts`） |
| `src/preload/` | 暴露给界面的 `window.api` |
| `src/renderer/` | React 界面；PDF 渲染用 pdf.js；麦克风采集（`lib/voiceInput.ts`、`public/voice-worklet.js`）和朗读（`lib/speaker.ts`） |
| `src/shared/` | 两端共用的类型和厂商预设（`types.ts`）、文本整理函数（`text.ts`）、手写笔画的几何计算（`ink.ts`）、判断一句话何时说完和 WAV 编码（`audio.ts`）、把 Markdown 回答切成可朗读的句子（`speech.ts`） |

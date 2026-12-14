<div align="center">

<img src="../assets/logo.png" alt="BotArk" width="108" />

# BotArk

**把你常用的所有 Personal Agent，收进同一个原生桌面客户端。**

告别满桌面的独立应用与十几个无痕浏览器窗口，<br />
在一个干净顺手的 Linux 窗口里并排使用 **Grok Bot**、**ChatGPT Dot**、**Meta Muse**、**Hark** 与开源 **Hermes**。

<p>
  <a href="https://github.com/HengXin666/botark/releases/latest"><img src="https://img.shields.io/github/v/release/HengXin666/botark?style=flat-square&label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC&color=2563eb" alt="最新版本" /></a>
  <a href="https://github.com/HengXin666/botark/releases/latest"><img src="https://img.shields.io/badge/Linux-x64_AppImage-FCC624?style=flat-square&logo=linux&logoColor=black" alt="Linux AppImage" /></a>
  <a href="https://github.com/HengXin666/botark/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/HengXin666/botark/ci.yml?branch=main&style=flat-square&label=CI" alt="CI 状态" /></a>
  <a href="../../LICENSE"><img src="https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF%E8%AF%81-MIT-0ea5e9?style=flat-square" alt="MIT 许可证" /></a>
</p>

<h4>
  <a href="https://hengxin666.github.io/botark/">🌐 官方网站</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/HengXin666/botark/releases/latest">🐧 下载 Linux 版 (AppImage)</a>
  &nbsp;·&nbsp;
  <a href="https://github.com/HengXin666/botark/issues">💬 问题反馈</a>
</h4>

<sub>
  <a href="../../README.md">English</a> ·
  <b>简体中文</b> ·
  <a href="README_zh-TW.md">繁體中文</a> ·
  <a href="README_ja.md">日本語</a> ·
  <a href="README_ko.md">한국어</a> ·
  <a href="README_es.md">Español</a> ·
  <a href="README_fr.md">Français</a> ·
  <a href="README_de.md">Deutsch</a> ·
  <a href="README_pt-BR.md">Português</a> ·
  <a href="README_ru.md">Русский</a> ·
  <a href="README_it.md">Italiano</a> ·
  <a href="README_vi.md">Tiếng Việt</a> ·
  <a href="README_tr.md">Türkçe</a> ·
  <a href="README_ar.md">العربية</a> ·
  <a href="README_id.md">Indonesia</a> ·
  <a href="README_hi.md">हिन्दी</a>
</sub>

</div>

<br />

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../assets/botark-dark.webp" />
    <img src="../assets/botark-light.webp" alt="BotArk 三栏原生桌面工作台" width="100%" />
  </picture>
</div>

---

## ✨ 核心体验：从接入到日常协作

现在的 Personal Agent 早已不只是简单问答——它们有长期记忆、能跑后台子任务、会定时巡检、还带着各自的云端电脑和文件库。但只要你同时在用两三家平台，或者手里有工作号、个人号好几个账号，每天光是找网页、切无痕窗口、配代理就会被打断无数次。

**BotArk 把这套碎片化的日常重新理顺成了三件事：**

<table>
  <tr>
    <td width="46%" valign="middle">
      <h3>1. 不管几个平台、多少个账号，轻松收进来</h3>
      <p>无论是单号交互登录还是多号车队导入，都能用最顺手的方式一步到位：</p>
      <ul>
        <li><b>弹窗直登与默认浏览器一键授权</b>：自动遵循系统代理（无缝兼容 Clash / Surge），OAuth 验证不乱跳</li>
        <li><b>全格式凭据粘贴直连</b>：支持 Access Token、Cookie、JSON 或 API Key 粘贴即用</li>
        <li><b>批量自动导入</b>：支持 Meta Muse 邮箱自动读取验证码批量登录，以及 ChatGPT Dot 多行批量导入</li>
      </ul>
    </td>
    <td width="54%" valign="middle">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="../assets/feature-platforms-dark.webp" />
        <img src="../assets/feature-platforms-light.webp" alt="BotArk 账号导入与四大平台概览" width="100%" />
      </picture>
    </td>
  </tr>
  <tr>
    <td width="54%" valign="middle">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="../assets/feature-accounts-dark.webp" />
        <img src="../assets/feature-accounts-light.webp" alt="BotArk 多账号控制台与 Grok 单号多 Bot 展开" width="100%" />
      </picture>
    </td>
    <td width="46%" valign="middle">
      <h3>2. 底层账号彻底隔离，列表按 Bot 直观平铺</h3>
      <p>在底层，每个账号都运行在独立的 Chromium 沙盒分区与系统钥匙串加密槽位中，同一平台挂十几个账号也绝不串号，还支持在代理池中<b>一号一 IP 独立绑定</b>（代理异常自动阻断，绝不裸连暴露真实 IP）。</p>
      <p>在界面上，左侧始终以<b>单个 Bot</b> 为单位清爽排列：登录 1 个 <b>Grok Bot</b> 账号，名下所有专业 Bot 与群聊房间会自动逐个展开到侧边栏，也能直接在已有账号下新建专属 Bot。</p>
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="33%" valign="top">
      <h4>🗂️ 跨平台混编分组（<code>⌘K</code>）</h4>
      按「日常助理 / 研究写作 / 开发运维」而不是按厂商来归类你的助手；常用 Bot 一键置顶，按 <code>⌘K</code> 秒搜秒切。
    </td>
    <td width="33%" valign="top">
      <h4>🛠️ 按需展开右侧操作台（<code>⌘I</code>）</h4>
      平时收起面板保持聊天视野干净；需要查子任务进度、改长期记忆与技能、管定时任务或下载沙盒文件时，一键呼出。
    </td>
    <td width="34%" valign="top">
      <h4>🛡️ 防重发状态机 &amp; 纯本地隐私</h4>
      精确区分「发送中 / 已接收 / 失败」，平台已受理的消息绝不误判重发。无任何云端中转与遥测埋点，数据 100% 留在本机。
    </td>
  </tr>
</table>

---

## 🤖 五大平台原生能力一览

BotArk 不是简单的网页套壳，右侧操作台（`⌘I`）会根据每个平台的真实底层协议呈现对应的原生操控面板：

| 平台 | 支持的登录与导入方式 | 账号与侧边栏关系 | 右侧专属操作台（`⌘I`） |
| :--- | :--- | :--- | :--- |
| <img src="../../src/renderer/src/assets/platforms/grok.png" width="18" height="18" align="absmiddle" /> **Grok Bot** | 弹窗登录、**默认浏览器一键授权**，或粘贴 Token / Cookie / JSON / API Key | **1 个账号 → 自动展开多个 Bot**（支持直接在已有账号下新建 Bot） | 历史会话、后台子任务、自动化触发器、记忆与技能编辑、文件库、云端沙盒终端、MCP 连接器与配方导入导出 |
| <img src="../../src/renderer/src/assets/platforms/muse.svg" width="18" height="18" align="absmiddle" /> **Meta Muse** | 独立分区窗口登录，或**邮箱列表自动收码批量导入** | 1 个独立账号 → 1 个 Muse 助手（支持多号并行） | 额度实时监控、Sentinel 操作审批、多会话切换、定时任务、长期目标、记忆与技能、文件预览与云电脑视图 |
| <img src="../../src/renderer/src/assets/platforms/dot.svg" width="18" height="18" align="absmiddle" /> **ChatGPT Dot** | 网页弹窗登录，或**单条 / 多行批量粘贴 AT、RT、JSON 导入** | 1 个账号 → 1 个 Dot 助手（自带 Refresh Token 自动续期） | Orbit 角色切换、Dot / Native 双模式、核心目标编辑、**换号一键迁移目标与记忆**、Pages 页面与文件库 |
| <img src="../../src/renderer/src/assets/platforms/hark.svg" width="18" height="18" align="absmiddle" /> **Hark** | Google / 邮箱窗口登录，或**粘贴 Session Cookie 导入** | 1 个账号 → 1 个 Hark 助手 | 快捷工作流卡片、历史会话切换、定时巡检任务、生成文件下载、云端浏览器实时画面与工作区连接器 |
| <img src="../../src/renderer/src/assets/platforms/hermes.png" width="18" height="18" align="absmiddle" /> **Hermes** | **自动检测本机 `~/.hermes`**，或填写远程 API Server 地址与 `API_SERVER_KEY`（钥匙串加密保存） | 1 个实例 / Profile（`/p/<name>`）→ 1 个 Hermes 助手（支持多实例并行） | 原生 Session SSE 流式对话与工具调用、危险命令实时审批、历史会话切换、Cron 定时任务、已安装 Skills 与工具集 |

---

## 📱 原生 iOS & Android 手机伴侣端（100% 无服务器扫码同步）

把 5 大平台的 AI 智能体全部装进 **iPhone 与安卓手机**——**全程不需要任何云端服务器或中转账号**：

<div align="center">
  <table>
    <tr>
      <td align="center" width="25%">
        <img src="../assets/ios-onboarding.png" alt="BotArk iOS 扫码配对" width="100%" /><br />
        <sub><b>iOS · 扫一扫配对</b><br />无需云端账号与服务器</sub>
      </td>
      <td align="center" width="25%">
        <img src="../assets/ios-synced.png" alt="BotArk iOS 五大平台实时同步" width="100%" /><br />
        <sub><b>iOS · 五大平台同步</b><br />局域网 / Tailscale 实时直连</sub>
      </td>
      <td align="center" width="25%">
        <img src="../assets/android-chat.png" alt="BotArk Android 流式对话与审批" width="100%" /><br />
        <sub><b>Android · 对话与审批</b><br />工具调用进度 + 行内审批</sub>
      </td>
      <td align="center" width="25%">
        <img src="../assets/android-sync-settings.png" alt="BotArk Android 零服务器同步" width="100%" /><br />
        <sub><b>Android · 离线包 &amp; Keystore</b><br />加密导入 + Hermes 脱机直连</sub>
      </td>
    </tr>
  </table>
</div>

- **通道一 · 局域网 / 热点 / Tailscale 扫码实时桥接**：点击电脑端左侧栏二维码按钮开启本地同步桥，用原生 SwiftUI iOS 端（`ios/BotArk`）或原生 Jetpack Compose 安卓端（`android/BotArk`，内置离线 CameraX+ZXing 扫码，**免谷歌服务框架**）扫一扫即可点对点同步 Grok Bot、Meta Muse、ChatGPT Dot、Hark 与 Hermes 全部对话与安全审批。
- **通道二 · 离线加密同步包（`.botark-sync`）**：不在同一 Wi-Fi 时，可从电脑端导出 AES-256-GCM 加密同步包，通过 AirDrop / 互传 / USB 传到手机解密导入。
- **Hermes 脱机直连（电脑休眠可用）**：扫码时可选将 Hermes 凭据端到端加密转入 **iOS Keychain / Android Keystore**，即使电脑关机休眠也能直接流式对话，并支持免电脑添加独立 Hermes 服务器。

👉 **iOS 源码编译（2 分钟）**：[**`ios/BotArk/README.md`**](../../ios/BotArk/README.md) · **Android 源码与直接下载 APK**：[**`android/BotArk/README.md`**](../../android/BotArk/README.md) & [**GitHub Releases**](https://github.com/HengXin666/botark/releases/latest)

---

## ⚡ 30 秒快速开始

### 1. 下载安装

BotArk 只发布 Linux 版。前往 [**GitHub Releases 最新版本**](https://github.com/HengXin666/botark/releases/latest) 下载 AppImage：

| 系统平台 | 安装包 | 说明 |
| :--- | :--- | :--- |
| **Linux（x86_64）** | `BotArk-<版本号>-x86_64.AppImage` | 单文件 AppImage，`chmod +x` 后直接运行；需要 FUSE 2，或用 `--appimage-extract-and-run` |

### 2. 添加首个账号

1. 按 **`⌘N` / `Ctrl+N`**（或点击侧边栏左上角 **`＋`**）添加账号；如需批量导入或配置代理池，打开左下角 **「设置与账号」**。
2. 点击左侧任意 Bot 开始流式对话，随时按 **`⌘I` / `Ctrl+I`** 展开或收起右侧操作台。

> [!TIP]
> 初次上手？点击侧边栏左下角的 **✦ 星标图标**，随时可以打开内置的 **全屏交互式导览**。

---

## ⌨️ 常用快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `⌘K` / `Ctrl+K` | 打开**全局指令面板**，秒搜 Bot、分组、历史消息与快捷命令 |
| `⌘N` / `Ctrl+N` | 新建 Bot 或接入新账号 |
| `⌘I` / `Ctrl+I` | 展开 / 收起当前 Bot 的右侧操作台 |
| `⌘[` · `⌘]` / `Ctrl+[` · `Ctrl+]` | 切换到侧边栏上一个 / 下一个 Bot |

---

## 🧰 本地开发

环境要求：**Node.js 22.19+**（推荐 Node 24，详见 [`.nvmrc`](../../.nvmrc)）。

```bash
git clone https://github.com/HengXin666/botark.git
cd botark
npm ci
npm run dev
```

| 命令 | 用途 |
| :--- | :--- |
| `npm run dev` | 启动主进程、Preload 与 React 渲染进程（支持热更新） |
| `npm run typecheck` | 运行 Node 与前端 TypeScript 类型检查 |
| `npm test` | 运行 Vitest 单元测试套件 |
| `npm run build` | 构建生产产物至 `out/` |
| `npm run dist:linux` | 打包单文件 Linux `.AppImage` 到 `release/` |

想参与贡献或接入新的 Agent 平台？欢迎查看 [**贡献指南 (CONTRIBUTING.md)**](../../CONTRIBUTING.md) 与 [**`docs/` 协议文档**](../README.md)。

---

## 🗺️ 后续计划（Roadmap）

- [ ] **接入 Claude Duet**：原生适配 Anthropic **Claude Duet**（主动消息提醒、关键操作审批、云端虚拟机文件与记忆/技能管理）。
- [ ] **上线 Android & iOS 移动端**：支持在手机上随时与各平台 Agent 对话并接收主动通知，并**支持直接导入账号**（Token / Cookie 导入或从桌面端加密同步）。
- [ ] **多账号与效率持续增强**：完善批量导入、全局快捷键以及跨平台任务/审批统一收件箱。

---

## ❓ 常见问题

<details>
<summary><b>BotArk 是这些平台的官方客户端吗？</b></summary>

不是。BotArk 是基于 MIT 协议开源的独立桌面客户端，与 xAI、OpenAI、Meta、Hark 官方无关。你使用自己的账号登录，所有网络请求由你的电脑直接发往对应平台。

</details>

<details>
<summary><b>账号凭据保存在哪里？从旧版 BotHub 升级会丢账号吗？</b></summary>

所有会话与凭据仅加密保存在你自己的电脑本地（`~/.config/botark`）。如果你此前装过旧版 `BotHub`，BotArk 启动时会自动识别并无缝继承原有本地目录，无需重新登录。

</details>

---

## 🤝 社区与致谢

- 感谢 [**LINUX DO**](https://linux.do/) 社区与各位佬友的交流、反馈与支持 —— 真诚、友善、团结、专业，共建你我引以为荣之社区。
- 欢迎在 [**GitHub Issues**](https://github.com/HengXin666/botark/issues) 分享你的多 Agent 工作流或提议下一个想接入的平台。

---

## 📈 Star 增长趋势

<div align="center">
  <a href="https://star-history.com/#HengXin666/botark&Date">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=HengXin666/botark&type=Date&theme=dark" />
      <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=HengXin666/botark&type=Date" width="100%" />
    </picture>
  </a>
</div>

---

<div align="center">
  基于 <a href="../../LICENSE"><b>MIT 许可证</b></a> 开源。<br />
  <sub>如果 <b>BotArk</b> 让你的多 Agent 日常清爽了不少，欢迎点亮右上角的 <b>⭐ Star</b> 支持我们！</sub>
</div>

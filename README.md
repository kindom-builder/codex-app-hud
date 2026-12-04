# Codex 会话统计

在 macOS 的 Codex 输入栏查看当前会话的状态、用时、上下文占用与 Token 统计。点开 HUD 可查看主智能体、子智能体和最近一条可见消息的输出速度。指标取自本机记录，缺少数据时显示破折号。

文件预览切到全屏后，HUD 移到顶部工具栏，贴着「退出全屏视图」按钮。它继续读取这份文件背后的当前会话，弹窗向下展开。退出全屏预览后，HUD 回到输入栏。

## 安装与启动

需要安装在 `/Applications` 下的官方签名 Codex 桌面应用，以及 Node.js 22.13+（22.x）、24.x 或 26+ 和 pnpm。生成 Dock 启动器还需要 Apple Command Line Tools。

```bash
git clone https://github.com/kindom-builder/codex-app-hud.git
cd codex-app-hud
pnpm install --frozen-lockfile --ignore-scripts
pnpm start
```

首次从 HUD 启动时，先保存正在做的工作并正常退出普通方式打开的 Codex，再运行 `pnpm start`。以后可继续用这个命令启动。

想从 Dock 打开时，运行 `pnpm build:launcher`，将生成的 `dist/Codex 会话统计.app` 放入 `~/Applications` 并固定到 Dock。每天通过这个启动器打开 Codex。用 `pnpm status` 查看最近一次连接和挂载状态。

## 本地数据和兼容性

HUD 读取本机的 Codex 会话记录，通过签名验证后的本机回环调试连接，将当前已校验会话的统计发送到该窗口。能访问该回环端口的本机进程也能使用调试接口。使用普通 Codex 模式时，正常退出后从官方应用入口重新打开即可。

Codex 更新可能改变界面结构或本地记录格式。

## 开发

运行 `pnpm test`。界面测试使用独立的无头 Chrome，运行 `pnpm test:browser`。默认查找 macOS 的 Google Chrome，可用 `PARITY_TEST_CHROME` 指定其他兼容的 Chromium 可执行文件。

## 许可

项目采用 [MIT 许可证](LICENSE)。保留随附兼容代码的既有许可声明。

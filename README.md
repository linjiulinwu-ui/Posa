# Posa

![Posa 应用图标](prototype/character-fit/brand/posa-icon-128.png)

Posa 是一个 3D 摄影摆姿工具。打开本地网页就能旋转机位、浏览 500 个摄影姿势预设、给角色摆姿势并保存收藏。可选的 AI 对话支持用自然语言调整动作，使用者在设置里选择服务商、填写自己的 API Key，并决定是否允许发送内容。

本仓库基于 Posa 2.85.6，包含 Web 应用、动作引擎、摄影姿势数据、Android 原生桥和 iOS Swift 工程。社区版使用 Quaternius 角色。原发行版鱼鱼的服装、脸部表情标定和图库渲染缩略图未随仓库分发。图库在社区版显示姿势名称和占位图，具体动作支持取决于当前角色的骨架。

## 在电脑上运行

需要 Node.js 22.12 或更高版本和 npm。在仓库根目录依次执行以下命令。

```sh
npm ci
npm run build
npm start
```

在浏览器打开 [本地 Posa](http://127.0.0.1:5198)。预览时需要启用 WebGL。本地摆姿无需 API Key。服务默认只监听本机，使用 `POSA_PORT` 可更换端口。

## 图片分析和移动端

图片工作室可在本机分析参考照片。先运行 `python tools/fetch-vision.py`（Python 3.9+），下载锁定版本的 MediaPipe SDK 和模型并核对 SHA-256，再从本地应用打开图片工作室。该步骤也为移动端打包准备资源。

- **Android**　Windows 下安装 JDK 17 和 Android SDK Platform 36、Build Tools 36.0.0。设置 `JAVA_HOME` 和 `ANDROID_HOME`，在 PowerShell 运行 `./prototype/character-fit/build-apk.ps1`。脚本生成开发用 APK，使用本机调试签名。
- **iOS**　在 macOS 上安装 Xcode 和 XcodeGen。先完成网页构建和图片分析资源下载，然后进入 `prototype/character-fit/ios` 运行 `xcodegen generate`，用 Xcode 打开生成的工程。设备签名需自行配置。

## 测试

```sh
npm test
npm run test:browser
```

第一条检查对话状态、动作回执以及 JS 和 Swift 原生桥的契约。第二条在真实 Chrome 上打开已构建页面，检查拒绝或撤回 AI 同意后的外发请求、本地摆姿和 11 种语言的协议内容。浏览器测试以本地探针替代外部 AI 服务。可用 `CHROME_BIN` 指定 Chrome 或 Chromium 可执行文件。

## 源码入口

| 目录 | 内容 |
| --- | --- |
| `prototype/character-fit` | 网页组装、摆姿、机位、图库、AI 服务与隐私设置 |
| `prototype/character-fit/motion` | 骨架适配、语义动作、接触与地面测量、姿势提交 |
| `prototype/character-fit/studio` | 图片分析界面和本地推理 |
| `prototype/character-fit/android`、`ios` | 移动端原生实现 |
| `data/photography`、`web` | 摄影检索数据、网页模板、字体与 Three.js 入口 |

Posa 原创源码采用 MIT 许可。第三方模型、姿势数据和字体沿用各自的许可证。详见 [LICENSE](LICENSE) 和 [第三方来源](THIRD_PARTY.md)。

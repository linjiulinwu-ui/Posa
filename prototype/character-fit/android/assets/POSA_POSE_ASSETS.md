# Posa 姿势库扩充：2026-11-07

## 本次结果

总计 **5,950 条可加载的静态姿势记录**，使用现有同一个角色和原有蒙皮；没有重新生成角色、加入动画播放界面或向外部服务上传角色。

| 部分 | 数量 | 含义 |
|---|---:|---|
| 兼容旧库 | 200 | 保留原 ID；旧版存在语义/重定向问题，默认推荐优先新库 |
| Mesh2Motion 导入 | 5,564 | 221 段人体素材采样、去重、含左右镜像后的静态定格 |
| MakeHuman 导入 | 186 | 99 个原始静态姿势，生成镜像并排除 12 条近似/重复候选 |
| 合计 | 5,950 | 记录数，不能解释为同等数量的独立动作类别或人工验收完成数 |

Mesh2Motion 部分覆盖 206 个有贡献的源片段；其余片段在跨片段去重后未贡献新记录。共考察 11,838 个采样帧/镜像候选，排除 6,274 个近似或重复候选。仅人体素材参与导入。

默认“随机”从新库的摄影与舞姿分类抽取，并短期去重；格斗、倒地、夸张姿态等仍可检索，但不会因为扩库而成为默认摄影推荐。

## 采用与借鉴的项目

1. **Mesh2Motion**：借鉴其浏览器内完整骨骼适配的思路，导入其公开人体动画资产，冻结为静态姿势。作者分别将代码许可为 MIT、艺术资产许可为 CC0。
   - [项目](https://github.com/Mesh2Motion/mesh2motion-app)
   - [艺术资产许可证](https://github.com/Mesh2Motion/mesh2motion-app/blob/e05ca28b1f1eee067e097a776a22da0a0e86ad85/LICENSE-CC0.MD)
   - 固定提交：`e05ca28b1f1eee067e097a776a22da0a0e86ad85`。
   - 本地 `library-sources/mesh2motion/manifest.json` 保存文件地址、字节数与 SHA-256；`fetch_pose_sources.mjs` 同时核对 Git blob 哈希。
2. **MakeHuman Community / Cinevva 的公开静态姿势包**：采用其明确可下载、标明 CC0 的 99 姿势 GLB。另逐条匹配 MakeHuman 原始资产包页面的资产名及 CC0 表格行；99/99 许可证匹配通过。
   - [同类产品及公开下载入口](https://app.cinevva.com/tools/animations)
   - [逐条来源和作者](https://app.cinevva.com/rigging/clips/MakeHumanPoses.json)
   - 原始资产包：[系统姿势](https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_poses.html)、[poses01](https://static.makehumancommunity.org/assets/assetpacks/poses01.html)、[poses02](https://static.makehumancommunity.org/assets/assetpacks/poses02.html)、[poses03](https://static.makehumancommunity.org/assets/assetpacks/poses03.html)、[poses04](https://static.makehumancommunity.org/assets/assetpacks/poses04.html)、[poses05](https://static.makehumancommunity.org/assets/assetpacks/poses05.html)。
   - 下载 GLB SHA-256：`58a1975a260edde6e217b8d1b0af4194d06ada365a192c7623a6e6a0be4ffbcc`。
   - `library-sources/makehuman/license-audit.json` 保存逐条作者、来源、源包哈希、核对结果；原始包页面另有本地留档。未复制 Cinevva 应用程序代码。

CC0 资产允许修改和随 App 分发。这里的许可证结论仅覆盖姿势素材，不改变用户提供的角色、贴图、图标等其他资产的权利状态。

## 未混入的候选

- [Bandai Namco Research Motion Dataset](https://github.com/BandaiNamcoResearchInc/Bandai-Namco-Research-Motiondataset#license)：原库标为 CC BY-NC 4.0，未纳入商用分发库。
- [Mixamo](https://helpx.adobe.com/creative-cloud/faq/mixamo-faq.html)：官方允许在商业项目中使用，但本轮没有账户下载或独立素材库再分发核验，因此未抓取并混入。
- CMU、AMASS、其他姿势网站：未完成本轮下载、许可证与骨架适配验证，不能计入已交付数量。

## 为什么新导入器不同

以前把源动作压缩成有限的髋、膝、抬臂角度，脊柱、肩部、脚踝和手指信息被丢弃，导致源文件即使正确，转换后仍不像原姿势。

现在先解码真实 glTF accessor，包括 meshopt 压缩和归一化整数，再进行源/目标绑定姿态对齐、A/T 姿态补偿、世界空间旋转重定向，保留完整骨骼旋转。镜像会交换左右骨骼并反射旋转矩阵。姿势最终编码为目标 55 骨骼的 Z-X-Y 旋转，每个姿势 330 字节二进制、Base64 存储；运行时最多缓存 50 个已解码姿势。

Mesh2Motion 以 15 Hz 采样，按关节点位置与头/手掌朝向组成的特征做全局近邻去重，再排除完全相同的编码。MakeHuman 部分额外排除与已有完整骨骼记录旋转 RMS 小于 3° 的近似样本。没有随机扰动角度制造数量。

原始根节点位移没有作为动作轨迹导入；当前仍是静态摄影姿势。不同人体比例的接触误差、脚底接地、部分源姿势的语义和关节外观仍需逐项审查。小衣物穿插按用户要求后置。

## 实际检查

- 全库 **5,950 条**均已有实际渲染缩略图及数值检查结果；55 根骨骼完成小角度探针。
- 蒙皮权重/索引全量检查；每个姿势检查至少 512 个变形顶点与骨骼矩阵，未发现非有限数值或明显坐标爆炸。
- 最初 5,764 条全量运行；新增 MakeHuman 条目后，对相同姿势数据指纹复用前次结果，并实际运行新增 186 条。报告保留复用来源时间，不伪装为每次全量重测。
- 15 项本地场景/操作回归通过；新源数据加入前的 5,764 条版本完成既有 UI、收藏、PNG、设置和模拟双服务商回归。10 个真实 API 场景仍因本地没有 Key 未执行。
- 抽看了抱臂、招呼、屈膝、单膝、叉腰、时装站姿、交叉腿坐姿等实际截图。部分姿势仍有比例适配/语义误差，例如“扶肩”可能需要另一位人物；**不能把未逐项人工验收的 5,950 条称为全部合格。**

人工复核入口：`acceptance/asset-results/review.html`。逐项可标记通过、失败或能力缺失，并导出结果。自动通过只代表执行/数值检查。

## 可重复扩充流程

```powershell
node prototype/character-fit/fetch_pose_sources.mjs
python prototype/character-fit/import_full_library.py
python prototype/character-fit/import_makehuman_poses.py
node prototype/character-fit/build.mjs
node prototype/character-fit/acceptance/sweep-assets.mjs
node prototype/character-fit/acceptance/run.mjs
node prototype/character-fit/verify.mjs
```

本轮没有声称已获得“全互联网最大”的库。这里完成的是已核验来源的一轮大幅扩充，并建立了可继续接入数据的导入、去重和验收流程。

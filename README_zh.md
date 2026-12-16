<div align="center">
  <img src="static/readme/current-library.png" alt="SUNDOWNER 当前媒体库界面" width="960" />

  <h1>SUNDOWNER</h1>

  <p>
    <strong>跑在 Cloudflare 上的私有媒体库：上传、整理、搜索、直链、迁移和恢复，都收进一个明亮的控制台。</strong>
  </p>

  <p>
    Cloudflare Pages Functions | D1/KV Hybrid | Telegram Sync | R2/S3/Discord/Hugging Face
  </p>

  <p>
    <a href="README.md">English</a> |
    <a href="#开源来源">开源来源</a> |
    <a href="#产品体验">产品体验</a> |
    <a href="#当前截图">当前截图</a> |
    <a href="#存储模型">存储模型</a> |
    <a href="#快速开始">快速开始</a> |
    <a href="#运维提示">运维提示</a>
  </p>
</div>

## 开源来源

> **SUNDOWNER 是基于 [MarSeventh/CloudFlare-ImgBed](https://github.com/MarSeventh/CloudFlare-ImgBed) 的独立、长期维护的开源二次开发。** 该上游项目本身重制自 [cf-pages/Telegraph-Image](https://github.com/cf-pages/Telegraph-Image)。SUNDOWNER 延续上游的 MIT 许可证与署名要求，但由我独立维护，并非上游官方版本。

这不是只改名称或重新部署的副本。公开代码已经在原图床基础上扩展出 D1/KV 混合元数据、多存储通道、Telegram 恢复与迁移工具、WebDAV、安全加固和独立媒体库控制台。源代码、文档、部署脚本、回归测试与问题追踪都在本仓库公开，欢迎通过 Issue 和 Pull Request 参与。

[源代码](https://github.com/Aschenbath/SUNDOWNER) | [问题反馈](https://github.com/Aschenbath/SUNDOWNER/issues) | [Pull Requests](https://github.com/Aschenbath/SUNDOWNER/pulls) | [MIT 许可证](LICENSE)

## 产品体验

沿着原图床项目的基础继续开发，SUNDOWNER 已经成长为一个私有媒体驾驶舱。它不只是把文件传上去，而是把照片、视频、音频、文档、相册、影片、动态和笔记放在同一个管理界面里，方便检索、整理、访问、恢复和迁移。

| 模块 | 用途 |
| --- | --- |
| 媒体库控制台 | 在一个后台里浏览照片、视频、音频、文档、相册、影片、动态和笔记。 |
| 上传路由 | 将文件写入 Telegram、Discord、Cloudflare R2、S3 兼容存储或 Hugging Face。 |
| 恢复工具 | 修复 Telegram 导入记录，恢复真实 `file_id`，扫描孤儿文件，并把 KV 元数据迁移到 D1。 |
| 运维配置 | 管理鉴权、API token、WebDAV、公开浏览、随机 API、配额、缓存和通道配置。 |

## 当前截图

下面的截图来自本仓库本地运行的当前界面：Wrangler Pages dev + D1/KV/R2 binding + 临时 README 截图账号 + `npm run capture:readme` 生成的中性演示素材。它们不是旧上游截图，也不是用户提供的截图。

| 带本地演示素材的媒体库 | 主题与样式面板 |
| --- | --- |
| <img src="static/readme/current-library.png" alt="当前 SUNDOWNER 媒体库界面" width="460" /> | <img src="static/readme/current-style.png" alt="当前 SUNDOWNER 样式面板" width="460" /> |

| Films | Moments |
| --- | --- |
| <img src="static/readme/current-films.png" alt="当前 SUNDOWNER Films 页面" width="460" /> | <img src="static/readme/current-moments.png" alt="当前 SUNDOWNER Moments 页面" width="460" /> |

在 Windows 上，一条命令即可刷新截图：

```powershell
npm run capture:readme:local
```

这个包装脚本会用隔离的本地持久化目录启动 Wrangler，直接执行截图脚本，完成后停止本地服务。

如果需要手动分步执行，先启动本地项目：

```bash
npx wrangler pages dev ./ --kv img_url --d1 img_d1 --r2 img_r2 \
  --binding BASIC_USER=readme-admin \
  --binding BASIC_PASS=readme-password \
  --binding AUTH_CODE=readme-upload-code \
  --ip 127.0.0.1 --port 8787 \
  --persist-to D:/Codex/tmp_toDel/_sundowner-readme-data
```

然后在另一个终端运行：

```bash
npm run capture:readme
```

## 这个 Fork 的重点

- D1 是当前首选的元数据和查询路径，常规列表与搜索不再依赖昂贵的 KV `list()` 扫描。
- Hybrid 模式兼容旧 KV 部署，同时把可查询元数据迁移到 SQL。
- Telegram 同步被当作正式导入流水线处理，包括 `file_id` 与 `file_unique_id` 的恢复问题。
- 文件级 metadata 不保存敏感凭证，避免 token 扩散到普通文件记录。
- 前端已经从上传面板演进为媒体库：搜索、相册、影片、动态、笔记和文件管理在同一个界面中协作。
- 安全加固覆盖常量时间比较、配置失败 fail-closed、SSRF host allowlist、文件直链访问检查、token 响应脱敏、代理头剥离和统一 5xx 返回。

### 照片加载与失败恢复

- 原先 Telegram JPEG/PNG 网格把已存储缩略图当作模糊占位，随后自动下载每张原图。现在网格直接使用同文件的 `/file/...?preview=1` 缩略图，兼容浏览器旧媒体缓存；点开照片时仍渐进加载原图，并保留相邻照片预取。代价是网格只显示缩略图级细节，高清细节在预览中查看；没有存储缩略图的文件及 HEIC/HEIF 解码流程维持原有路径。
- Telegram `getFile` 失败仍负缓存 60 秒，避免自动请求反复冲击上游。原先手动重试也会命中这份失败缓存；现在有界的 `retry=1..3` 请求只绕过失败的文件路径缓存，成功的缩略图/路径缓存、并发请求合并和逐请求访问检查继续生效，原图及嵌入式预览回退也支持该行为。
- 文件代理在重试或替换 404 响应前取消不再使用的上游响应流，释放连接；原有 250/750 毫秒退避和尝试次数不变。
- 原先失败照片重绘后只保留错误提示，实际下载会重启、节点内重试次数也会清零。现在已失败卡片不设置网络 `src`，保留规范源/原图地址，并在页面会话内跨尺寸变化、选择和虚拟滚动保存三次手动重试预算；被移除节点的回调不能覆盖当前状态。成功加载清除失败及次数，整页刷新开启新预算；耗尽后点击卡片不会绕到大图预览继续下载。照片选择控件仍支持鼠标和键盘。
- 回归覆盖：`photoLoadingPipeline`、`photoRetryPersistence`、`telegramFilePathCache`、`fileRoutePreviewCache`、`fileToolsRetry`、`previewActions`、`entryLoader` 测试；隔离的 48 张合成照片浏览器验证覆盖明暗主题、320/390/1440/1920 像素布局、网格不下载原图、高清预览、重绘不新增失败照片请求、重试上限保留及手动恢复。这不是生产网络测速；上游可用性、缺失的 Telegram 文件 ID、文件路由限流及 Docker 空实现的边缘缓存仍是独立运行限制。

- 文件源变化时，现在连同加载/失败状态一起清除重试次数；移除文件时也回收对应记录。原先修复后的文件可能继承已耗尽的预算；源未变化的文件仍跨重绘保留三次上限。HEIC 客户端回退下载现在传递有界的手动重试参数，避免再次命中原图的失败缓存；解码任务按请求/次数合并，成功的解码结果仍按规范源地址缓存，布局变化不会重复解码。
- 单文件与批量标签更新现在使用共享的 `functions/utils/fileRouteUrl.js`，逐段编码文件 ID 后再清理缓存。原先文件名中的 `?`、`#`、`%`、空格和 `&` 可能导致清错 URL；存储 ID 与数据库键不变。验证包含完整 Mocha 套件，以及源更新、HEIC 请求/并发合并和批量标签 URL 的专门回归；模拟下载不代表真实上游可用性或编解码性能。

- 大图预览入口现在也遵守手动重试期间的持久失败状态。原先第一次点击暂时移除错误样式后，快速再次点击可能另开原图；现在等待当前尝试完成，不再绕过请求预算。验证包含专门回归与隔离浏览器中的延迟响应测试。

### 长期 404 照片

- 原先读取失败的文件会一直留在照片墙。现在文件路由把首次**原图 GET 返回 404**的时间记入独立的逐文件 `manage@sysConfig@photo404@...` 记录；至少 14 天后原图再次返回 404，才确认隐藏。单次旧失败、仅缩略图 404、HEAD、304、权限错误、429、解码失败和 5xx 均不确认隐藏。时间从功能启用后实际观察到的响应开始计算，不采用拍摄日期或上传时间。
- 普通照片墙（包括 Unsorted/相册墙）在下次列表刷新时省略已确认的长期失败项；显式搜索仍可找到并重试。不会删除或改写文件记录、文件内容、相册、存储总数、分页及回收站行为。实际读取图片成功返回 200/206（包括可用预览）就清除计时；刷新列表后恢复显示。隐藏项不会被后台定期探测，恢复需要通过搜索/手动访问被观察到。这是显示规则，不代表 404 不可逆。
- 照片库分页请求新增 `photoAvailability=true`；服务端仅给当前页附加状态，最多并发读取八个键，不做 KV 扫描或上游下载。代价是照片读取/列表项多一次状态查询；只在首次失败、到期确认或恢复时写入。状态存储故障时保留显示且不阻断下载，KV 一致性可能使跨设备同步稍有延迟。验证覆盖 KV-only、D1-only、混合存储、14 天边界、恢复、权限校验、分页及合成数据桌面/手机照片墙与搜索；不推算历史 404 时间、不删除生产照片。

### 保存与文件标识

- Mind 设置按点击保存时的快照提交。较早消息或读取请求的响应不能覆盖较新的本地保存；后台刷新和先前保存结束时，仍在编辑的设置草稿也会保留。界面继续立即响应，请求在后台排队执行；没有改动的草稿直接关闭，不发送请求。
- 媒体索引、相册与歌单成员、封面和收藏保留文件 ID 内部的空白。例如 `music/01  track.mp3` 与 `music/01 track.mp3` 会作为两个文件处理，显示标题仍可规范化。过去已经被合并的关联无法自动还原，需要重新添加受影响的文件。
- 相册与歌单缓存失效后，同一运行实例中尚未完成的旧读取不能再把旧快照写回缓存。跟踪状态按 KV namespace 隔离，并在活动操作结束后释放；KV 在不同运行实例间的一致性机制保持原状。
- `mindState`、`mediaCollectionState`、`albumsStore`、`playlistsStore` 和 `apiCache` 行为回归覆盖请求排队，以及 KV 和混合 D1 存储。

### Moments 保存

- 编辑仍立即更新卡片，没有改动的草稿静默关闭。同一条动态的保存和删除按顺序在后台提交，不同动态可并行保存。原先一次失败会恢复整个旧列表，较早的保存也可能让已删除的动态重新出现；现在只回滚该条动态到最近一次确认保存的内容。
- 首次进入和后台刷新取得列表后会更新可见内容，修复只写状态、缓存却要等下一次操作才显示的问题；刷新保留发布框的焦点和光标。列表请求如果跨越本地修改或卡片编辑，不再覆盖当前状态。保存完成时保留正在编辑的新草稿和当前日历位置，新增、删除成功后同步本地缓存。这些顺序保证作用于单个打开的页面，不包含跨设备冲突合并或持久化离线队列。
- 改动检测保留正文换行和照片 ID 内部的空白；调整照片顺序、添加图库已有照片会立即反映在卡片上。纯文字、日期及已有照片的修改不再触发全库刷新，上传新照片后仍在后台刷新媒体库。
- `momentsMutationState` 覆盖延迟读取、连续保存与失败、编辑和删除的先后关系、草稿保留及缓存更新。浏览器检查使用隔离的合成数据，不作为生产上传速度的测量。

## 存储模型

Cloudflare 绑定名是项目约定的一部分：

| 绑定名 | 类型 | 用途 |
| --- | --- | --- |
| `img_url` | KV namespace | 旧版 metadata、设置、索引 chunk 和 fallback 状态 |
| `img_d1` | D1 database | 首选 metadata、设置和查询数据库 |
| `img_r2` | R2 bucket | Cloudflare R2 文件通道 |

当 `img_url` 和 `img_d1` 同时存在时，`functions/utils/databaseAdapter.js` 会运行在 Hybrid 模式。D1 负责可查询 metadata，KV 继续承担兼容层和部分镜像状态。

不要把 token 写进文件 metadata。所有非 `manage@` 前缀 key 在写入前都会被清洗，Telegram、Discord、S3、Hugging Face 等敏感字段会被剥离。正确做法是把通道凭证放进 upload config（`manage@sysConfig@upload`）或环境变量，再通过 `ChannelName` 关联文件和通道。

## 项目结构

```text
.
+-- functions/                 Cloudflare Pages Functions 路由
|   +-- api/                   公开 API 与管理 API
|   +-- file/                  文件直链访问
|   +-- upload/                上传与分片合并流程
|   +-- dav/                   WebDAV 端点
|   +-- utils/                 数据库、鉴权、存储、同步、缓存工具
+-- js/media-library/          管理端媒体库前端模块
+-- css/                       编译样式与覆盖样式
+-- database/                  本地 SQLite/D1 初始化 SQL 与迁移
+-- server/                    模拟 Pages Functions 的本地 Node runtime
+-- test/                      Mocha 回归测试
+-- static/brand/              SUNDOWNER 品牌图
+-- static/icons/              favicon 与 PWA 图标资源
+-- static/fonts/              Web 字体资源
+-- static/legacy/img/         旧 bundle 图片资源
+-- static/readme/             README 截图
+-- static/tools/              独立运维工具页
```

关键文件：

| 文件 | 作用 |
| --- | --- |
| `functions/utils/databaseAdapter.js` | 选择 KV、D1 或 Hybrid 模式，并保护 metadata 写入。 |
| `functions/utils/d1Database.js` | 负责 D1 schema 修复、文件查询和设置读写。 |
| `functions/utils/indexManager.js` | 管理旧版 chunk index 和索引操作兼容层。 |
| `functions/utils/mediaSecurity.js` | 解析通道凭证，并剥离敏感文件 metadata。 |
| `functions/api/manage/sysConfig/upload.js` | 存储上传通道配置。 |
| `functions/api/manage/migrate/kv-to-d1.js` | 将旧 KV metadata/settings 迁移到 D1。 |
| `scripts/capture-readme-screenshots.mjs` | 注入中性本地演示数据并抓取当前 README 截图。 |
| `scripts/capture-readme-screenshots.ps1` | 启动隔离的本地 Wrangler 会话，运行截图抓取，并在结束后清理服务。 |

## 快速开始

环境要求：

- Node.js 22.x
- npm
- Cloudflare Wrangler，用于 Pages 本地开发
- 生产部署需要 Cloudflare KV `img_url`、D1 `img_d1`，以及可选的 R2 `img_r2`

安装依赖：

```bash
npm install
```

安装 Cloudflare Pages Functions 构建依赖：

```bash
npm run install
```

启动 Cloudflare Pages 本地开发服务：

```bash
npm start
```

`npm start` 会把 Wrangler 本地状态写入 `./.local/data`，避免开发生成数据散在仓库根目录。

Wrangler 默认访问地址：

```text
http://localhost:8787
```

启动本地 Node/Docker 兼容 runtime：

```bash
npm run start:docker
```

命令使用 `PATH` 中的 Node 22，默认监听 `8787`，可通过 `PORT` 改端口。容器设置 `PORT=8080`，与暴露端口和 Compose 映射一致。`/health` 和 `/health.html` 的 GET 返回 `OK`，支持 HEAD，并拒绝其它方法。`localServerRuntime` 测试会启动隔离的 Node 服务验证这些路由和端口配置。

或直接用 Docker：

```bash
docker compose up -d
```

Docker 映射地址：

```text
http://localhost:7658
```

## 部署

这个仓库不依赖提交到仓库里的 `wrangler.toml`。生产环境建议在 Cloudflare Pages 项目设置或部署流水线中配置绑定。

推荐生产绑定：

- KV namespace：`img_url`
- D1 database：`img_d1`
- R2 bucket：使用 Cloudflare R2 通道时配置 `img_r2`

常见可选配置：

- `TG_BOT_TOKEN`：当 upload config 中没有可用 Telegram token 时的兜底 bot token。
- `FETCH_RES_ALLOWED_HOSTS`：`/api/fetchRes` 的 host allowlist；不设置时该代理保持禁用。
- `ALLOW_BEARERLESS_FILE_ACCESS` / `access.allowBearerlessFileAccess`：`/file/*` 的旧部署兼容开关；默认不要设置或设为 `false`，让无 `Referer` 的文件直链请求必须带 `authCode`。
- 管理员/用户鉴权、上传通道、WebDAV、公开浏览、随机 API、API token、配额和页面选项通过系统配置 API/UI 管理，并存放在 `manage@sysConfig@...` 下。

给已有 KV 部署绑定 D1 后，用迁移接口分批迁移 metadata：

```text
POST /api/manage/migrate/kv-to-d1
```

迁移接口要求同时存在 `img_url` 和 `img_d1`。它会跳过内部 chunk/index key，可选择迁移 settings，并把迁移状态记录到 `manage@sysConfig@kvToD1Migration`。

## 测试

运行 Mocha 测试：

```bash
npm test
```

带本地 dev server 的集成式测试：

```bash
npm run ci-test
```

Docker 风格本地 server 测试：

```bash
npm run ci-test:docker
```

修改 README、截图或公开品牌展示后，运行公开文档守门测试：

```bash
npm run test:docs
```

对改动文件做快速语法检查：

```bash
node --check scripts/capture-readme-screenshots.mjs
npm run test:docs
node --check functions/utils/databaseAdapter.js
node --check js/media-library/app.js
```

部分本地环境会因为当前 Node runtime 下缺少原生 `better-sqlite3` binding，导致完整测试套件失败。只有在 focused tests 与失败标题确认没有新增回归后，才把它视为环境基线。

## 运维提示

- 新代码尽量不要依赖大范围 KV `list()` 扫描，优先使用 D1 SQL 查询或基于 chunk 的 `kv.get()` 读取。
- Telegram `file_id` 和 `file_unique_id` 不能混用；只有真实 `file_id` 可以调用 Telegram `getFile` 下载。
- 凭证放在 upload config 或环境变量中，不要放进文件 metadata。
- `/file/*` 文件直链默认不是 bearerless：使用同源/白名单 `Referer`、有效 `authCode`，或显式开启旧部署兼容开关。
- 代理第三方媒体时，不要转发入站的 `Authorization`、`Cookie` 或 `authCode` header。
- 修改前端入口时，同步维护 `index.html`、`js/entry-loader.js` 和相关测试中的 cache-bust 版本。
- 公开发布前，用本地运行的当前界面刷新 `static/readme/current-*.png`，避免沿用旧上游界面图。

## 许可证

本项目保留上游 MIT License。详见 [LICENSE](LICENSE)。

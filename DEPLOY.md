# GriffinScore 上线指南（Cloudflare Pages + D1 + Cloudflare Access）

本文把整个网站从"本地 localStorage 单机版"变成"全校共享、仅管理员可进"的线上版。
按顺序做即可，大部分是一次性配置。

> 数据层使用 Cloudflare 自家的 **D1（SQLite）**，不用 MongoDB，因此没有 Workers↔MongoDB 的 TLS 兼容问题，部署最稳。

---

## 架构概览

```
浏览器（Admin / Worker）
   │  先经过 Cloudflare Access 登录（邮箱白名单：Admin + Worker）
   ▼
Cloudflare Pages（静态页面 index.html / styles.css / script.js / house-images.js / pptx-export.js / permissions.js）
   │  _middleware.js 读取 Cf-Access-Authenticated-User-Email → 查 D1 角色
   │  /api/state   /api/me   /api/users   /api/health  →  Pages Functions
   ▼
Cloudflare D1（共享数据 state 表 + 用户角色 users 表）
```

- 登录鉴权交给 Cloudflare Access，**应用本身不存密码**。
- 角色由 `users` 表决定：`admin`（全功能）或 `worker`（只读 + 导出 PPTX）。
- 不在 Access 白名单的人**连登录都进不来**；应用层再用中间件兜底拦截一次。
- 数据全部存 D1，所有用户读写同一份；页面每 3 秒自动轮询。
- 写操作由后端 `/api/state` 强制校验，worker 无法绕过前端修改数据。

---

## 0. 前置条件

- Cloudflare 账号（已添加你的域名）
- GitHub 仓库：`GanFanRenA/GriffinScore`
- 本机已装 Node.js（≥ 18，可选，仅本地调试用）

---

## 第一步：创建 D1 数据库

1. 打开 [Cloudflare 控制台](https://dash.cloudflare.com/) → **Workers & Pages** → **D1 SQL Database**。
2. 点 **Create**，名称填 `griffin-score-db`，创建。

> 不需要手动建表：代码第一次运行时会自动 `CREATE TABLE IF NOT EXISTS`。

---

## 第二步：创建 Cloudflare Pages 项目（连 GitHub 自动部署）

1. **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
2. 授权并选择仓库 `GanFanRenA/GriffinScore`。
3. 构建设置：
   - **Production branch**：`main`
   - **Build command**：`npm install`（项目已无第三方依赖，此命令为空操作，保留即可）
   - **Build output directory**：留空或填 `/`（项目根目录）
4. 点 **Save and Deploy**，等首次构建成功。

> 之后每次 `git push` 都会自动重新部署。

---

## 第三步：把 D1 绑定到 Pages 项目（关键）

1. 进入 Pages 项目 → **Settings** → **Bindings**（有的版本在 **Functions** 下）。
2. 点 **Add binding** → 类型选 **D1 database**。
3. **Variable name** 填 `DB`（必须叫 `DB`，代码里读的是这个名字）。
4. 选择第一步创建的 `griffin-score-db`，保存。
5. 保存后到 **Deployments** → 最新一次 → **Retry deployment**（让绑定生效）。

---

## 第四步：绑定自定义域名

1. Pages 项目 → **Custom domains** → **Set up a custom domain**。
2. 输入子域名（如 `score.你的域名.com`），Cloudflare 会自动加代理（橙色云）的 DNS 记录。
3. 等状态变成 **Active**。

### 关闭 pages.dev 直连（防绕过登录）

在 **Custom domains** 页面找到 **Disable access to `*.pages.dev`**（禁用 .dev 域名访问）的开关，**打开**。

---

## 第五步：配置 Cloudflare Access（只允许 Admin + Worker 进入）

1. 打开 [Zero Trust 控制台](https://one.dash.cloudflare.com/) → **Access** → **Applications** → **Add an application** → **Self-hosted**。
2. 填写：
   - **Application name**：`GriffinScore`
   - **Domain**：第四步绑定的域名（如 `score.你的域名.com`）
3. 添加策略（Add policy）：
   - **Action**：`Allow`
   - **Include**：选 **Emails** → 填入**所有** Admin 和 Worker 的邮箱（可多个）。
4. 保存，设置 **Session duration**（如 8 小时）。

> 免费版 Zero Trust 支持最多 50 个用户。
>
> ⚠️ Access 只负责「谁能登录」。登录后是 Admin 还是 Worker，由下一步的 D1 角色名单决定。**每新增一个用户，需要同时**：① 在这里的 Include 加上他的邮箱；② 在网站「Manage Users」里加他的邮箱和角色。两处要保持一致。

## 第五步之二：配置角色名单（Admin / Worker）

角色名单存在 D1 的 `users` 表里。首次上线前，需要在 Cloudflare 后台设置两个环境变量作为「种子」（逗号分隔，大小写不敏感）：

1. Pages 项目 → **Settings** → **Environment variables** → **Add variable**（Production）。
2. 添加：
   - `ADMIN_EMAILS`：所有 Admin 邮箱（如 `280028@bjsmicschool.com, yuan_ye@bjsmicschool.com`）
   - `WORKER_EMAILS`：所有 Worker 邮箱（如 `280024@bjsmicschool.com`）
3. 保存后 **Retry deployment**。

> 这些种子邮箱会在第一次有人登录时自动写入 `users` 表。之后即可在网站里点 **👥 Users**（仅 Admin 可见）增删用户、改角色，无需再改环境变量或重新部署。
>
> `DEV_EMAIL` 仅供本地 `wrangler pages dev` 使用（生产环境**不要**设置）。

---

## 第六步：验证

1. 访问 `https://你的域名` → 跳转 Access 登录 → 登录后进入网站，右上角状态 **已保存**。
2. 打开 `https://你的域名/api/health` → 应返回 `{"ok":true,"database":"connected",...}`。
3. 改一个分数，换另一台设备/无痕窗口登录，几秒内自动同步。

---

## 常见问题排查

| 现象 | 处理 |
| --- | --- |
| `/api/health` 返回 `D1 binding 'DB' is not configured` | 第三步的 D1 绑定没设/没叫 `DB`/没 Retry deployment |
| 数据保存后不出现 / 报 409 | 正常现象：别人先改了，页面会自动刷新，重试刚才的操作 |
| 有人能绕过登录直接打开 | 检查是否已关闭 `*.pages.dev` 直连，且 Access 应用覆盖了自定义域名 |
| 登录后看到「无权访问」 | 邮箱不在 `users` 表里：确认 `ADMIN_EMAILS`/`WORKER_EMAILS` 环境变量已设置并 Retry deployment，或让 Admin 在「Manage Users」里加你 |
| Worker 看不到编辑按钮 | 正常：worker 为只读，只能看数据 + 导出 PPTX |
| 无法添加/删除用户 | 只有 Admin 能操作；确认当前账号是 `admin` 角色 |
| 删除最后一个 Admin 报错 | 保护机制：不允许删除/降级最后一个 admin，防止全员被锁死 |
| 构建失败 | 确认 Build command 是 `npm install`、输出目录是根目录 |

---

## 本地开发（可选）

```bash
npm install
npm run dev   # 打开 http://127.0.0.1:8788
```

本地调试 D1 时，需要给 `wrangler pages dev` 一个本地 D1 绑定（在 `wrangler.toml` 里临时加一段 `[[d1_databases]]`，测试完删掉即可；线上用的是控制台里第三步的绑定，两者互不影响）。

本地没有 Cloudflare Access，所以用 `.dev.vars` 里的 `DEV_EMAIL` 模拟登录身份（`wrangler pages dev` 读的是 `.dev.vars`，不是 `wrangler.toml` 的 `[vars]`）。仓库已带 `.dev.vars`，内容如下，把它改成你要测试的邮箱即可在本地验证 Admin / Worker 两种界面：

```
ADMIN_EMAILS=280028@bjsmicschool.com,yuan_ye@bjsmicschool.com,ELENA_CHEN@bjsmicschool.com,Joyce_Chi@bjsmicschool.com
WORKER_EMAILS=280024@bjsmicschool.com
DEV_EMAIL=280028@bjsmicschool.com
```

`DEV_EMAIL` 只在 `localhost` 生效，生产环境不会触发；`.dev.vars` 已在 `.gitignore` 中，不会提交。

---

## 目录结构说明

```
GriffinScore/
├── index.html            前端页面（含身份徽标 + 管理用户弹窗）
├── styles.css            样式
├── script.js             前端逻辑（数据读写走 /api/state，3 秒轮询同步，按角色裁剪 UI）
├── permissions.js        前端角色权限矩阵（单一来源，避免硬编码）
├── house-images.js       House 图标清单加载 + 随机选图（供 PPTX 导出使用）
├── pptx-export.js        PPTX 导出（Who Will Win / 分数（行多时自动分页）/ Winning House，无依赖）
├── asset/images/houseImg House 图标 + manifest.json
├── functions/
│   ├── _middleware.js    鉴权中间件（读邮箱头 → 查角色 → 拦截其他人）
│   ├── api/state.js      共享数据的读取 / 保存（乐观锁 + 角色校验）
│   ├── api/me.js         返回当前用户 { email, role }
│   ├── api/users.js      用户管理（仅 Admin：列 / 增 / 改 / 删）
│   ├── api/health.js     连通性检查
│   └── _lib/
│       ├── db.js         D1 访问 + 建表（state / users）
│       ├── auth.js       身份解析（邮箱规范化 / 读取 Access 头）
│       └── users.js      角色查询 / 用户 CRUD / 种子
├── wrangler.toml         Pages/Functions 配置 + 角色种子变量
├── _routes.json          让 /、/index.html、/api/* 走 Functions（中间件拦截），其余静态资源走 CDN
└── package.json          脚本（无第三方依赖）
```

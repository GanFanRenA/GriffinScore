# GriffinScore 上线指南（Cloudflare Pages + D1 + Cloudflare Access）

本文把整个网站从"本地 localStorage 单机版"变成"全校共享、仅管理员可进"的线上版。
按顺序做即可，大部分是一次性配置。

> 数据层使用 Cloudflare 自家的 **D1（SQLite）**，不用 MongoDB，因此没有 Workers↔MongoDB 的 TLS 兼容问题，部署最稳。

---

## 架构概览

```
浏览器（管理员）
   │  先经过 Cloudflare Access 登录（邮箱 OTP / Google / SSO 白名单）
   ▼
Cloudflare Pages（静态页面 index.html / styles.css / script.js / pptx-export.js）
   │  /api/state   /api/health  →  Pages Functions
   ▼
Cloudflare D1（共享数据，存在 state 表的一行里，带乐观锁 rev）
```

- 数据全部存 D1，所有管理员读写同一份。
- 页面每 3 秒自动轮询，别的管理员保存后会自动刷新。
- 登录鉴权完全交给 Cloudflare Access，应用本身不存密码。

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

## 第五步：配置 Cloudflare Access（只允许管理员进入）

1. 打开 [Zero Trust 控制台](https://one.dash.cloudflare.com/) → **Access** → **Applications** → **Add an application** → **Self-hosted**。
2. 填写：
   - **Application name**：`GriffinScore`
   - **Domain**：第四步绑定的域名（如 `score.你的域名.com`）
3. 添加策略（Add policy）：
   - **Action**：`Allow`
   - **Include**：选 **Emails** → 填入管理员邮箱（可多个）；或选 **Emails ending in** → 填 `@你的学校域名`。
4. 保存，设置 **Session duration**（如 8 小时）。

> 免费版 Zero Trust 支持最多 50 个用户。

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
| 构建失败 | 确认 Build command 是 `npm install`、输出目录是根目录 |

---

## 本地开发（可选）

```bash
npm install
npm run dev   # 打开 http://127.0.0.1:8788
```

本地调试 D1 时，需要给 `wrangler pages dev` 一个本地 D1 绑定（在 `wrangler.toml` 里临时加一段 `[[d1_databases]]`，测试完删掉即可；线上用的是控制台里第三步的绑定，两者互不影响）。

---

## 目录结构说明

```
GriffinScore/
├── index.html            前端页面
├── styles.css            样式
├── script.js             前端逻辑（数据读写走 /api/state，3 秒轮询同步）
├── pptx-export.js        PPTX 导出（无依赖）
├── functions/
│   ├── api/state.js      共享数据的读取 / 保存（乐观锁）
│   ├── api/health.js     连通性检查
│   └── _lib/db.js        D1 访问（各文件各司其职）
├── wrangler.toml         Pages/Functions 配置
├── _routes.json          只让 /api/* 走 Functions，静态资源走 CDN
└── package.json          脚本（无第三方依赖）
```

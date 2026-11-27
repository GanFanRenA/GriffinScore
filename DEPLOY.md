# GriffinScore 上线指南（Cloudflare Pages + MongoDB Atlas + Cloudflare Access）

本文把整个网站从"本地 localStorage 单机版"变成"全校共享、仅管理员可进"的线上版。
按顺序做即可，大部分是一次性配置。

---

## 架构概览

```
浏览器（管理员）
   │  先经过 Cloudflare Access 登录（邮箱 OTP / Google / SSO 白名单）
   ▼
Cloudflare Pages（静态页面 index.html / styles.css / script.js / pptx-export.js）
   │  /api/state   /api/health  →  Pages Functions
   ▼
MongoDB Atlas（共享数据，存在 griffin_score 数据库的 state 集合，单文档 + 乐观锁）
```

- 数据全部存 MongoDB，所有管理员读写同一份。
- 页面每 3 秒自动轮询，别的管理员保存后会自动刷新。
- 登录鉴权完全交给 Cloudflare Access，应用本身不存密码。

---

## 0. 前置条件

- Cloudflare 账号（已添加你的域名）
- MongoDB Atlas 账号 + Cluster
- GitHub 仓库：`GanFanRenA/GriffinScore`
- 本机已装 Node.js（≥ 18）

---

## 第一步：MongoDB Atlas 配置

### 1.1 创建数据库用户

1. 打开 [Atlas 控制台](https://cloud.mongodb.com/) → 左侧 **Database Access** → **Add New Database User**。
2. Authentication Method 选 **Password**。
3. 填一个用户名（如 `griffin`）和强密码，记下来。
4. 权限（Database User Privileges）选 **Read and write to any database**（`readWriteAnyDatabase`）。
5. **Add User**。

### 1.2 配置网络访问（重要）

1. 左侧 **Network Access** → **Add IP Address**。
2. 选 **Allow access from anywhere**（即 `0.0.0.0/0`），保存。

> 为什么必须是 `0.0.0.0/0`：Cloudflare Workers/Pages 的出网 IP 不固定，无法用固定 IP 白名单。
> 数据安全靠「强密码 + 网站整站被 Cloudflare Access 挡住」来保证，不靠 IP 白名单。

### 1.3 拿到连接串

1. 左侧 **Database** → 点你的 Cluster 的 **Connect** → **Drivers**。
2. 复制连接串，把 `<password>` 替换成 1.1 里设置的密码，例如：

```
mongodb+srv://griffin:你的密码@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority
```

> 数据库名和集合名**不需要手动建**，第一次写入时会自动创建（默认库名 `griffin_score`）。

> 备用方案：如果线上 `mongodb+srv://`（SRV 格式）报 SRV/DNS 相关错误，
> 在 Atlas 的 Drivers 页切换成 **standard 连接串**（`mongodb://` 开头、含多个 `host:port`），
> 把那一串作为 `MONGODB_URI` 即可，代码两种都支持。

---

## 第二步：本地安装依赖（可选，用于本地调试）

```bash
npm install
```

本地调试需要临时密钥文件 `.dev.vars`（已被 `.gitignore` 忽略，不会上传）：

```bash
# 在项目根目录新建 .dev.vars，内容：
MONGODB_URI="mongodb+srv://griffin:你的密码@cluster0.xxxxx.mongodb.net/?retryWrites=true&w=majority"
```

启动本地开发服务器：

```bash
npm run dev
```

打开 http://127.0.0.1:8788 测试。`/api/health` 返回 `{"ok":true,...}` 表示数据库连通。

---

## 第三步：创建 Cloudflare Pages 项目（连 GitHub 自动部署）

1. 打开 [Cloudflare 控制台](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Pages** → **Connect to Git**。
2. 授权并选择仓库 `GanFanRenA/GriffinScore`。
3. 构建设置：
   - **Production branch**：`main`（或你实际的分支）
   - **Build command**：`npm install`（⚠️ 必须填，否则 Functions 依赖不会安装）
   - **Build output directory**：留空或填 `/`（项目根目录）
   - 其余保持默认。
4. 点 **Save and Deploy**，等待首次构建成功。

> 项目名建议用 `griffin-score`（下文命令都按这个名字）。之后每次 `git push` 都会自动重新部署。

### 确认 Functions 的兼容性设置

项目创建后，进入该 Pages 项目 → **Settings** → **Functions**，确认：

- **Compatibility date**：设为 `2025-03-20` 或更新的日期（仓库里的 `wrangler.toml` 已写好 `2025-03-20`）。
- **Compatibility flags**：包含 `nodejs_compat`（仓库 `wrangler.toml` 已写好）。

> 这两个是让 MongoDB 官方驱动在 Workers 上跑起来的关键（需要 `node:net`/`node:tls`）。

---

## 第四步：设置 MONGODB_URI 密钥

在项目根目录执行（需先登录 Cloudflare）：

```bash
npx wrangler@latest login
npx wrangler@latest pages secret put MONGODB_URI --project-name=griffin-score
# 粘贴第一步的连接串后回车
```

设完后 Cloudflare 会自动重新部署，密钥只在服务端可用，不会暴露给浏览器。

---

## 第五步：绑定你的自定义域名

1. 进入 Pages 项目 → **Custom domains** → **Set up a custom domain**。
2. 输入你要用的域名（如 `score.yourschool.edu`），Cloudflare 会自动创建并开启代理（橙色云）的 DNS 记录。

### 关闭 pages.dev 直连（防绕过）

1. Pages 项目 → **Settings**，找到 **`*.pages.dev` 访问** 相关选项，**关闭/禁用**直接访问。
2. 这样别人无法通过 `xxx.pages.dev` 绕过 Access 直接访问站点。

---

## 第六步：配置 Cloudflare Access（只允许管理员进入）

1. 打开 [Zero Trust 控制台](https://one.dash.cloudflare.com/) → **Access** → **Applications** → **Add an application** → 选 **Self-hosted**。
2. 应用配置：
   - **Application name**：如 `GriffinScore`
   - **Domain**：填第五步绑定的自定义域名（如 `score.yourschool.edu`）
   - 其余默认，点 Next。
3. 添加策略（Policy）：
   - **Action**：`Allow`
   - **Include**：选 **Emails** → 填入允许进入的管理员邮箱（可多个）；或选 **Emails ending in** 填 `@yourschool.edu` 一次性放行全校教职员邮箱。
4. 保存。回到应用，设置 **Session duration**（如 8 小时）。
5. 如学校用 Google Workspace，可在 **Settings → Authentication → Login methods** 添加 **Google** 作为登录方式；否则用默认的 **One-time PIN**（发验证码到邮箱）即可。

> 免费版 Zero Trust 支持最多 50 个用户，对学校管理员数量通常足够。

完成后，访问自定义域名会先跳转到 Access 登录页，验证通过才能看到网站。

---

## 第七步：验证上线

1. 浏览器访问 `https://你的域名`：
   - 首次应跳到 Cloudflare Access 登录页。
   - 用白名单邮箱登录后进入网站，右上角状态显示 **已保存**。
2. 改一个比分，状态短暂变 **保存中…** 后回到 **已保存**。
3. 另开一个无痕窗口，用另一台设备/另一个管理员登录，几秒内应看到刚才的改动自动同步。

---

## 常见问题排查

| 现象 | 处理 |
| --- | --- |
| `/api/health` 返回 500 / `MONGODB_URI is not configured` | 密钥没设好：重新跑 `wrangler pages secret put MONGODB_URI --project-name=griffin-score` |
| `/api/health` 返回 `server selection timed out` | Atlas 网络访问没放行 `0.0.0.0/0`，或连接串密码/主机有误 |
| 连接报 SRV / DNS 错误 | 改用 Atlas 的 standard 连接串（`mongodb://` 开头）作为 `MONGODB_URI` |
| 部署后 Functions 报 `Cannot find module 'mongodb'` | 构建命令没设 `npm install`，或 `functions/` 目录没在根目录 |
| 出现 `nodejs_compat` 相关报错 | 检查 Settings → Functions 的 Compatibility date/flags |
| 有人能绕过登录直接打开 | 检查是否已关闭 `*.pages.dev` 直连，且 Access 应用覆盖了自定义域名 |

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
│   └── _lib/mongo.js     数据库连接（各文件各司其职）
├── wrangler.toml         Pages/Functions 配置（compatibility_date + nodejs_compat）
├── _routes.json          只让 /api/* 走 Functions，静态资源走 CDN
└── package.json          依赖（mongodb）
```

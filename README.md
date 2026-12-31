# 自建 PDF 下载代理（Cloudflare Worker 白名单模板）

大多数刀具厂商官网不返回 `Access-Control-Allow-Origin` 响应头，因此浏览器会阻止前端网页 `fetch()` 读取 PDF 字节，并且跨站点的 `<a download>` 也会被 Safari / Chrome 忽略（直接在新标签页打开，无法保存到本地）。

**没有任何纯前端 JS 库（如 FileSaver.js / StreamSaver.js）能绕过浏览器 CORS 策略。** 如果想在 **iPad PWA** 里真正实现「点一下下载 → 自动存进本机秒开」及「Mozilla PDF.js 在线按页流式加载」，可以花 2 分钟在自己的 Cloudflare 免费账号上部署此模板。

## 安全设计
- **严格域名白名单**：只允许转发 `catalogDirectory.ts` 与 `builtin-datasets.json` 中已收录的 28 个官方目录域名（无通配符）。
- **防 SSRF**：拒绝私网 IP、非标准端口、非白名单跳转（最多 3 次 redirect 且每一跳重新校验白名单）。
- **来源限制**：仅允许 `https://ouseyibb-sys.github.io` 和本地 `localhost` / `127.0.0.1` 跨域访问（可通过环境变量 `ALLOWED_ORIGIN` 覆盖）。
- **不要使用未鉴权的开放代理**（如默认部署的 `cors-anywhere`，存在 SSRF 漏洞风险：`GHSA-9wmg-93pw-fc3g`）。

## 方式 A：一键部署（推荐，无需粘贴代码）
[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ouseyibb-sys/cnc-tool-library-pwa/tree/main/worker)

1. 点击上方按钮登录免费 Cloudflare 账号，点击 **Deploy**。
2. 部署完成后复制生成的 `https://...workers.dev` 地址。
3. 打开加工刀具库「目录」页 → **「下载器 / 跨域」** → 粘贴地址并点 **「测试并保存」**。

## 方式 B：手动粘贴 2 分钟部署
1. 登录 [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create** → **Create Worker**。
2. 随便起个名字（例如 `cnc-pdf-proxy`），点击 **Deploy**。
3. 点击 **Edit code**，将 [`pdf-proxy.js`](./pdf-proxy.js) 全文粘贴覆盖，点击 **Deploy**。
4. 复制得到的 URL（例如 `https://cnc-pdf-proxy.<你的子域>.workers.dev`）。
5. 打开加工刀具库「目录」页 → 点击顶栏 **「下载器 / 跨域」** → 粘贴 URL 并点击 **「测试并保存」**。

## 支持的参数
- `?url=<URL编码后的官方PDF地址>`：透传 `Range` 请求头，支持 Mozilla PDF.js 分段秒开。
- `&download=1&filename=<文件名>`：附加 `Content-Disposition: attachment`，强制浏览器下载保存而不是直接预览。

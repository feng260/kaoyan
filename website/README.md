# 日拱官网

纯静态站点，零依赖、零外部请求（无 CDN、无字体外链），可直接部署到任意静态托管或服务器目录。

## 目录

```text
website/
├── index.html            # 首页（Hero / 为什么做 / 计划 / 专注 / 复盘 / 怎么排的 / 适合谁 / 坦诚说明 / 下载 / FAQ）
├── privacy.html          # 隐私政策（内容与 server/public/privacy.html 同源，内联样式，配色与首页一致）
├── terms.html            # 用户协议（内容与 server/public/terms.html 同源，内联样式，配色与首页一致）
└── assets/
    ├── style.css         # 设计系统与首页全部样式（纸色 #FBF5EC / 墨色 #241F3A / 珊瑚 #D9482E，文字与按钮用 --coral-ink）
    ├── app.js            # 导航高亮、阅读进度、滚动显现、便签勾选、模式切换、小票重播、FAQ、下载版本读取
    ├── icon.svg          # 应用图标（靛紫款，浏览器标签与页内 logo）
    ├── apple-touch-icon.png  # 180×180 主屏图标（全幅渐变，无透明圆角，交给 iOS 裁切）
    ├── fonts/
    │   ├── noto-serif-sc-700.woff2   # 思源宋体 700 子集（约 115 KB）
    │   └── noto-serif-sc-900.woff2   # 思源宋体 900 子集（约 115 KB）
    └── img/
        ├── art-climb.webp / art-plan.webp / art-focus.webp / art-shield.webp   # App 开屏引导插画（720×1067）
        ├── app-home.webp   # 今日页（模拟器实拍）
        ├── app-tasks.webp  # 今日待办（模拟器实拍）
        ├── app-plan.webp   # 计划页：AI 面谈建议 + 全程计划草稿 + 今日计划（模拟器实拍）
        ├── app-focus.webp  # 专注页：自由专注正计时 10:07（模拟器实拍）
        ├── app-stats.webp  # 统计页：今日概览、本周执行、科目占比（模拟器实拍）
        ├── app-charts.webp # 统计页：24 小时分布、一周节奏、15 周热力图（模拟器实拍）
        └── og.jpg          # 分享封面 1200×630
    └── ../robots.txt       # 允许收录；域名确定后再补 Sitemap 绝对地址
```

## 素材说明

- 手机框里的界面全部来自本机 Android 模拟器（Pixel_6a，API 34）里真实运行的日拱 App：测试账号完成 4 步引导 → 本地服务端跑通 AI 面谈与计划生成（374 天 / 4 阶段 / 1889 条任务）→ 注入 64 天专注历史 → 逐屏截取，原始 PNG 在仓库根目录 `.screenshots/cap-*.png`、`onboard-*.png`。
- 插画取自 App 自身的开屏引导页，未使用任何网络图片，避免版权与「图库感」。
- 字体是 Google Fonts 按页面实际用字生成的思源宋体子集。**改动标题文案后**，若出现个别字回退到系统宋体，可按 `index.html` 里的汉字集合重新生成（`fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@700;900&text=...`，取返回的 woff2）。
- 统计页「本周执行」卡来自服务端体检接口，截图时是全新账号（计划当日生效），所以显示 0/40，属于真实状态。

## 交互与动效

全部用原生 JS + CSS 实现，不引第三方库；`prefers-reduced-motion` 下自动退化为静态阅读。

- **首屏入场**：`html.js .hero-copy / .hero-art` 的 CSS 动画，只做透明度和位移。
- **滚动显现**：32 处 `data-reveal="延迟ms"` 元素由 IntersectionObserver 触发；脚本就绪后才给 `<html>` 加 `reveal-ready` 隐藏初始态，脚本失败或减动效时内容照常可见。
- **顶部阅读进度 + 导航高亮**：`.site-head` 下的 `.head-progress` 随滚动缩放；六个导航项按当前版块加 `.is-active`。
- **回到顶部**：右下角 `.to-top`，滚动超过 680px 出现，外圈进度环由 `--ring` 驱动。
- **便利贴勾选**：首屏便签三个任务改成 `<button class="sticky-item" aria-pressed>`，点击打勾、划线并更新右上角 `0/3`；三项全勾后落款换成「三下都拱完了，去吃饭。」。
- **学霸模式切换**：`.mode-btn[data-mode]` 在标准/严格间切换，同步更新 `.mode-line` 文案（`aria-live`）与 `.rules [data-rule]` 的高亮行。
- **小票重播**：`.slip` 进入视口时逐条点亮（`motion-ready` 门控），标题栏「重播」可重放。
- **FAQ**：仍是一次只展开一项，展开时 `.faq-body` 有轻微淡入。
- **移动端菜单**：展开时顶栏加 `.menu-open` 变成纸色磨砂底；页面一滚动、尺寸越过 900px 或点击外部/按 Esc 都会收起。
- **悬停**：手机、拍立得、草稿纸、小票等只用 `@media (hover: hover) and (pointer: fine)` 做扶正 + 微抬，触屏不会粘住状态。

### 可读性与排版细节

- 小字与按钮底用 `--coral-ink: #BE3A22`（纸色上对比度 5.1:1），装饰性的笔触、圆点、进度环仍用 `--coral` 保持鲜亮；`--muted` 为 `#6B6481`（纸色上约 5:1）。
- 深色区的小字透明度不低于 `.58`（页脚底栏、`engine-foot`）。
- `.mode-line` 用 `text-wrap: balance` 均衡两行；正文段落用 `text-wrap: pretty` 避免孤字成行，旧浏览器自动忽略。

### 颜色分区（改版时注意）

页面底色按「纸色 → 暖色带 → 纸色 → 深靛 → 纸色 → 深色收尾」组织，**不要用 `border-top` 或硬切色块**：

1. 纸色：首屏、写在前面、计划、复盘、适合谁。
2. 专注（`.chapter-tint`）：暖色带，上下各用一段纸色线性渐变淡入淡出。
3. 引擎（`.engine`）：深靛块，`::before` 里上下各叠一层纸色渐变，模拟「天黑」。
4. 坦诚说明（`.honest`）：纸色上叠一层更深的暖调，上下同样渐隐。
5. 下载 → FAQ → 页脚：连成同一片深色收尾。`.download` 顶部由 `.dl-glow` 淡入；`.faq` 背景顶部那枚紫色径向渐变的圆心故意放在 `50% -80px`，与下载区底部 `50% 112%` 的余晖接成同一片光；`.faq` 的底色渐变终点 `#1B1830` 与页脚同色，中间没有接缝。

## 本地预览

直接双击打开 `index.html` 即可；或起一个静态服务：

```bash
cd website
npx serve .          # 或 python -m http.server 8080
```

## 下载按钮如何工作

- 页面内所有 `.js-download` 按钮默认指向 `https://api.sunpush.top/api/v1/app/download/25`（1.0.0-beta14）。
- 打开页面时会请求 `GET https://api.sunpush.top/api/v1/app/latest`，成功后自动把按钮替换为最新版本的 `downloadUrl`，并更新版本号与包大小；接口不可达或跨域受限时保留静态兜底，不影响下载。

## 部署

### 方式一：独立静态托管（推荐，最简单）

把整个 `website/` 目录上传到对象存储静态网站、Nginx、Caddy 或任意静态托管即可。页面不依赖任何服务端能力。

### 方式二：同域名并入现有 Caddy（api.sunpush.top）

把 `website/` 上传到服务器（例如 `/opt/yanzhong-site`），在 `Caddyfile` 的 `api.sunpush.top` 块里让静态页与 API 共存：

```caddyfile
api.sunpush.top {
    handle /api/* {
        reverse_proxy 127.0.0.1:3000 {
            header_up X-Forwarded-For {remote_host}
            header_up X-Real-IP {remote_host}
            header_up X-Forwarded-Proto {scheme}
        }
    }
    handle /legal/* {
        reverse_proxy 127.0.0.1:3000
    }
    handle /admin* {
        reverse_proxy 127.0.0.1:3000
    }
    handle /docs* {
        reverse_proxy 127.0.0.1:3000
    }
    handle /healthz {
        reverse_proxy 127.0.0.1:3000
    }
    handle {
        root * /opt/yanzhong-site
        file_server
        try_files {path} {path}/ /index.html
    }
    header Strict-Transport-Security "max-age=31536000"
}
```

注意：修改 Caddy 前先备份原配置；修改后 `caddy validate` 再 reload。APK 客户端只依赖 `/api/*`，静态页不影响 App 使用。

## 备案上线前待办

- **og:image / canonical 写成绝对地址**：`index.html` 里 `og:image` 目前是相对路径 `assets/img/og.jpg`，`og:url` / `canonical` 尚未填写。域名确定后（备案通过、绑定完成）改成 `https://你的域名/...`，否则微信、微博等平台的分享卡片抓不到封面。
- **备案号与公安备案**：页脚已放 `豫ICP备2026063625号-1A` 并链接工信部备案系统；若后续要求公安联网备案，在页脚同一行补充公安备案号与图标。
- **HTTPS**：托管或 Caddy 需启用 HTTPS，`api.sunpush.top/api/v1/app/latest` 为 HTTPS，混合内容会被浏览器拦截。

## 头部信息与搜索引擎

- `index.html` 里有两段 JSON-LD：`SoftwareApplication`（应用信息，脚本会同步 `softwareVersion`）和 `FAQPage`（7 问，文案与页面 FAQ 一一对应）。**改 FAQ 文案时两处要一起改**，否则结构化数据与可见内容对不上。
- 分享标签已包含 `og:locale`、`og:image` 的宽高与 alt、`twitter:title/description/image/alt`；`og:image`、`twitter:image` 仍是相对路径，域名确定后统一改绝对地址。
- 字体预加载 700 与 900 两档（首屏 h1 用 900、logo 及其他标题用 700）。
- `apple-touch-icon.png` 由 `icon.svg` 去掉圆角裁切、全幅铺满渐变后导 180×180；若改图标，记得重导这张 PNG（iOS 会自己切圆角，PNG 本身不要透明）。
- `robots.txt` 目前只写 `Allow: /`；上线后可在末尾补 `Sitemap: https://你的域名/sitemap.xml`。

## 维护约定

- **协议同源**：`privacy.html`、`terms.html` 的正文来自 `server/public/`，只额外加了站点头部与品牌配色。协议内容更新时，请两边同步；站内两页之间的链接已改为相对路径 `privacy.html` / `terms.html`。
- **下载版本**：`index.html` 里写死的 `versionCode 25 / 1.0.0-beta14` 只作兜底；发新版后页面会自动读取最新版本。页脚「当前版本」也由脚本同步。
- **截图**：手机框内素材统一 540×1200（2:5），来自 1080×2400 原图等比缩小。更新时保持相同比例，并同步改 `<img>` 的 `width`/`height` 与 `alt` 里的数字（例如「373 天 21 时」「3 小时 50 分」）。
- **字体**：正文走系统无衬线，只有标题与便利贴等「纸上文字」用思源宋体，改版时不要把正文也切到衬线子集上，否则字数一多就会缺字。
- **备案号**：页脚链接到工信部备案系统，备案号为 `豫ICP备2026063625号-1A`，请勿删除。

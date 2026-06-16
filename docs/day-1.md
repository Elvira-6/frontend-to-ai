# Day 1：Next.js 入门 — frontend-to-ai

基于 Next.js 16 + React 19 + TypeScript，接入 DeepSeek API 实现流式 AI 聊天。

---

## 1. Next.js vs 纯 React SPA

### SPA（单页应用）— 如 Vite / CRA

- 只有 **1 个 HTML 文件**：`<div id="root"></div>`
- 页面切换靠 `react-router-dom` 用 JS 替换组件，URL 用 `history.pushState` 假装变化
- 浏览器从未真正导航到新 HTML
- 首屏要等 JS bundle 下载完才渲染，SEO 差
- 手动写 `createRoot(document.getElementById('root')!).render(<App />)`

### Next.js — 多页应用框架

- `app/` 下每个 `page.tsx` 是一个**真实的独立路由**
- 浏览器访问 `/about` → 服务端渲染 `about/page.tsx` → 返回完整 HTML
- 不需要 react-router，Next.js 自动生成路由
- 不需要写 `createRoot`，框架自动处理
- 首屏是服务端渲染好的 HTML，快且 SEO 友好

### SSR → Hydration 流程

```
浏览器请求 GET /
  → Next.js 服务端执行 React 组件，产出完整 HTML
  → 浏览器立即显示页面（即使 JS 还没加载完）
  → 下载 JS bundle
  → Hydration（水合）：React 在浏览器端"接管"已有的 DOM，绑定事件监听器
  → 页面变为可交互
```

---

## 2. App Router 约定文件

| 文件名 | 作用 | 是否必须 |
|---|---|---|
| `layout.tsx` | 布局外壳，包裹子页面，切换页面时保持不销毁 | ✅ 根布局必须 |
| `page.tsx` | 具体页面的内容 | 路由核心 |
| `route.ts` | API 端点（返回 JSON / SSE 而非 HTML） | 可选 |
| `loading.tsx` | 加载中骨架屏 | 可选 |
| `error.tsx` | 错误边界 | 可选 |

**文件即路由**：`app/about/page.tsx` → 自动对应 `/about`，无需手写路由配置。

**嵌套规则**：

```
app/
  layout.tsx        ← 根布局，提供 <html> + <body>
  page.tsx          ← /
  about/
    layout.tsx      ← 只作用于 /about/*
    page.tsx        ← /about
```

### `"use client"` 指令

- 标记组件需要浏览器 API（`useState`、`useEffect`、`fetch`、事件处理等）
- 组件**仍然在服务端渲染首屏 HTML**，但在客户端激活（Hydration）
- 不加 `"use client"` 默认是 Server Component（只在服务端运行，不产生 JS bundle）

---

## 3. Tailwind CSS 快速映射

核心理念：**class 名就是 CSS 属性的简写**，把样式写在 HTML 上。

### 命名规则

```
{属性缩写}{方向?}-{大小}

属性缩写：m=margin, p=padding, w=width, text=color, bg=background
方向：l/r/t/b/x/y（x=左右, y=上下）
大小：基于 4px 单位，如 p-4=16px, p-8=32px
```

### 常用对照

| Tailwind | CSS |
|---|---|
| `mx-auto` | `margin-left: auto; margin-right: auto` |
| `p-8` | `padding: 2rem (32px)` |
| `max-w-2xl` | `max-width: 42rem (672px)` |
| `text-2xl` | `font-size: 1.5rem (24px)` |
| `font-bold` | `font-weight: 700` |
| `bg-blue-600` | `background-color: #2563eb` |
| `rounded` | `border-radius: 0.25rem` |
| `flex` | `display: flex` |
| `gap-2` | `gap: 0.5rem` |
| `mb-4` | `margin-bottom: 1rem` |

### vs Less/SCSS 思维差异

| Less/SCSS | Tailwind |
|---|---|
| 样式写独立 `.scss` 文件 | 样式写 HTML className 上 |
| 要取名（`.card`, `.card__title`）| 不用取名 |
| 重用靠 mixin/extend | 重用靠 React 组件 |

---

## 4. SSE 流式响应 — 数据如何逐字到达

### 完整链路

```Bash：避免用它来跑 find、grep、cat、head 等命令，应使用专用工具
前端 page.tsx                         后端 route.ts                     DeepSeek API
  ──────────────────────────────────────────────────────────────────────────
  fetch("/api/chat",
    { messages, temperature })
    ──────────── POST ───────────→fetch("https://api.deepseek.com/...",
                                         { model, messages, stream: true, temperature })
                                                    ──────────────────────→
                                         ←─── SSE stream ───────────────
                                       new Response(r.body,
                                         { Content-Type: text/event-stream })
        ←─── SSE stream ────────────
  reader.read() → TextDecoder
    → split("\n") → filter("data:")
    → JSON.parse → delta.content
    → setMessages(追加到 assistant)
```

### SSE 数据格式

每行是一个 `data:` 前缀的 JSON：

```
data: {"choices":[{"delta":{"content":"你好"}}]}
data: {"choices":[{"delta":{"content":"！"}}]}
data: [DONE]
```

### `TextDecoder` 的 `{ stream: true }` 参数

```ts
const dec = new TextDecoder()
dec.decode(value, { stream: true })
//                   ↑
//   "这是流的一部分，多字节字符（如中文）如果被截断在中间，
//    不要报错，先缓冲起来等下一个 chunk 补全"
```

---

## 5. 多轮对话 — 状态管理设计

### 为什么用 `messages` 数组而不是单个 `reply` 字符串

| 单个 reply | messages 数组 |
|---|---|
| 只能显示最新一条 AI 回复 | 保留完整对话历史 |
| 无法回看用户说了什么 | 用户和 AI 消息交替显示 |
| 无法发给 API 做上下文 | 每次请求把整个数组发给 API |

### 消息结构

```ts
type Message = { role: "user" | "assistant"; content: string }
```

### 为什么发送时要追加一条空 assistant

发送"你好"时：

```ts
setMessages([
  ...messages,
  { role: "user", content: "你好" },      // 用户消息
  { role: "assistant", content: "" },      // ← 空的占位槽！
])
```

**原因**：流式 chunk 来的时候，代码是 `copy[copy.length - 1].content += chunk`——始终修改数组**最后一条消息**。不先塞空 assistant，chunk 就会追加到 user 消息上。

```
流式到来前： [{ user: "你好" }, { assistant: "" }]  ← 空槽等着
chunk "你"  → [{ user: "你好" }, { assistant: "你" }]
chunk "好！"→ [{ user: "你好" }, { assistant: "你好！" }]
```

### AbortController — 中止生成

```ts
const controllerRef = useRef<AbortController | null>(null)

// 发送时
const controller = new AbortController()
controllerRef.current = controller
fetch("/api/chat", { signal: controller.signal })

// 停止按钮
controllerRef.current?.abort()

// 捕获 AbortError
if (e instanceof DOMException && e.name === "AbortError") {
  // 在消息末尾标注 [已中止]
}
```

### 错误处理 + 重试

- `try/catch` 包裹整个 fetch + 流式读取
- `error` state 存错误信息，UI 显示红色提示 + 重试按钮
- `handleRetry()` 逻辑：找到最后一条 user 消息，扔掉之后的（未完成的 assistant），用相同参数重新 `send()`

---

## 6. 温度参数 — 原理与陷阱

### 什么在变

LLM 给 10 万个候选词打分，温度控制"分数差距被放大还是缩小"：

```
原始分数：  [tokenA: 0.5,  tokenB: 0.2,  tokenC: 0.1, ...]

温度 = 0.3  → 差距放大 → tokenA 几乎必选
           → 效果：保守、确定、简短、扣题

温度 = 0.7  → 默认，概率适中
           → 效果：自然

温度 = 1.5  → 差距缩小 → 低分 token 也有机会被选
           → 效果：随机、跳跃、容易跑偏
```

### 三个典型症状的根因

| 症状 | 为什么 |
|---|---|
| **答非所问** | 每个 token 随机选 → 几步后偏离语义轨道 → 滚雪球 |
| **停不下来** | "该停了"本身是概率决策 → 高温噪声淹没停止信号 → 永远选"继续说" |
| **不连贯** | 前一个 token 偏了 → 后续基于偏的上下文继续偏 → 越来越离谱 |

### 解决方案

- 日常对话：温度 0.6 ~ 1.0
- 创意写作：温度 1.2 ~ 1.5
- **永远配 `max_tokens` 兜底**：即使模型疯了也有 4096 token 硬上限

---

## 项目文件速查

```
ai-playground/
  app/
    layout.tsx          ← 根布局：字体、metadata、<html><body>
    page.tsx            ← 首页：聊天 UI（useState + fetch + SSE）
    globals.css         ← Tailwind 导入 + 亮暗主题变量
    api/chat/
      route.ts          ← POST /api/chat：代理 DeepSeek API + temperature + max_tokens
  .env.local            ← DEEPSEEK_API_KEY（已 gitignore）
  package.json          ← 依赖：next, react, tailwindcss
  tsconfig.json         ← TypeScript 严格模式
  next.config.ts        ← Next.js 配置（allowedDevOrigins）
```

---

## 启动

```bash
cd ai-playground
npm run dev
# → http://localhost:3000
```

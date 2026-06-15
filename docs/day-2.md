# Day 2：从手工 SSE 到 Vercel AI SDK — frontend-to-ai

将 Day 1 中手工实现的流式处理替换为 Vercel AI SDK v6，代码从 206 行缩减到 164 行，同时修复了错误处理、状态一致性、AbortController 清理等多个隐患。

---

## 1. 为什么要替换 — 旧代码的四个天花板

Day 1 的实现在功能上是完整的，但每一个"手工"决策都埋了扩展性问题：

| Day 1 做法 | 问题 | Day 2 解法 |
|---|---|---|
| `fetch` + `new Response(r.body)` 透传 | 不检查 `r.ok`，API 错误被当作正常 SSE | `streamText` 内置错误流 |
| 手动 `ReadableStream.getReader()` + `TextDecoder` + `split("\n")` | 每 token 一次 `setState`，500 token = 500 次 re-render | AI SDK 内部 throttle |
| 4 个 `useState` + 1 个 `useRef` 模拟状态机 | 状态一致性靠开发者手工保证，遗漏了 cleanup | `useChat` 单一状态机，自动清理 |
| `JSON.parse(line).choices[0].delta.content` | 裸解析无校验，畸形数据导致整个流断掉 | `zod` schema 校验每一帧 |
| `handleRetry()` 13 行手工裁剪消息数组 | `reverse().findIndex()` + `slice()` + `filter()` 边界 case 多 | `regenerate()` 一行 |

**核心教训**：流式 I/O + 实时 UI 更新是最容易出隐蔽 bug 的场景之一。手工实现的生产级 SSE 客户端至少需要 500+ 行。AI SDK 把这些职责交给了经过社区验证的抽象层。

---

## 2. AI SDK v6 架构

### 三个包的分工

```
@ai-sdk/deepseek          ai (核心)               @ai-sdk/react
───────────────────────────────────────────────────────────────
deepseek("deepseek-chat")   streamText()            useChat()
   ↑                          ↑                       ↑
 模型提供商               流式调用引擎            前端状态管理
                        convertToModelMessages()   DefaultChatTransport
                           ↑                       ↑
                      消息格式转换              HTTP 传输层
```

### 数据流（替换前后对比）

**Day 1 手动流**：
```
page.tsx                          route.ts                     DeepSeek API
  fetch → POST ─────→ fetch → POST ────────────→
  ← reader.read() ─── ← new Response(r.body) ─── ← SSE (data: {...})
  → TextDecoder
  → split("\n")
  → JSON.parse → choices[0].delta.content
  → setMessages
```

**Day 2 AI SDK 流**：
```
page.tsx                               route.ts                   DeepSeek API
  sendMessage({ text }) ──────→ req.json()
  ← DefaultChatTransport ───── ← toUIMessageStreamResponse()
    .processResponseStream()       ↑
       ↑                       streamText({ model, messages })
  自动解析 UIMessageChunk          ↑
  → messages 自动更新          convertToModelMessages()
```

关键变化：前端不再关心 SSE 格式、行分割、JSON 解析；后端不再手动构造 fetch、设置 headers。

---

## 3. 后端：`streamText` + `convertToModelMessages`

### 文件：`app/api/chat/route.ts`

```ts
import { streamText, convertToModelMessages } from "ai"
import { deepseek } from "@ai-sdk/deepseek"

export async function POST(req: Request) {
  const { messages, temperature } = await req.json()

  const result = streamText({
    model: deepseek("deepseek-chat"),
    messages: await convertToModelMessages(messages),   // ← 注意 async
    temperature: temperature ?? 0.7,
    maxOutputTokens: 4096,                               // ← 不是 max_tokens
  })

  return result.toUIMessageStreamResponse()
}
```

### 三个关键细节

#### ① `convertToModelMessages()` 是 async，且必须调用

```ts
// useChat 发来的消息格式（UIMessage）：
{ id: "abc123", role: "user", parts: [{ type: "text", text: "你好" }] }

// DeepSeek API 期望的格式（ModelMessage）：
{ role: "user", content: "你好" }

// convertToModelMessages 做的事：
// 1. 剥离 id、createdAt 等前端字段（否则 DeepSeek 返回 400）
// 2. parts[] → content 字符串的聚合
// 3. 保留 role 字段
```

**踩坑记录**：第一次写的时候忘了 `await`，TypeScript 报 `Promise<ModelMessage[]>` 不能赋给 `ModelMessage[]`。

#### ② `maxOutputTokens` 不是 `max_tokens`

| Day 1（手动） | Day 2（AI SDK） |
|---|---|
| `max_tokens: 4096` | `maxOutputTokens: 4096` |

AI SDK 统一了参数命名：`maxOutputTokens`、`temperature`、`topP` 等在所有 provider 间保持一致，不再跟随各厂商的原始 API 命名。

#### ③ `toUIMessageStreamResponse()` 的输出格式

旧代码返回 DeepSeek 原生的 OpenAI 兼容 SSE：
```
data: {"choices":[{"delta":{"content":"你好"}}]}
data: [DONE]
```

新代码返回 AI SDK 的 UI Stream 协议：
```
data: {"type":"start"}
data: {"type":"text-delta","id":"txt-0","delta":"你"}
data: {"type":"text-delta","id":"txt-0","delta":"好"}
data: {"type":"text-end","id":"txt-0"}
data: {"type":"finish"}
```

这个格式是 `useChat` + `DefaultChatTransport` 的"通用语"，与具体的 AI 厂商解耦。

---

## 4. 前端：`useChat` 状态机

### 函数签名

```ts
const {
  messages,        // UIMessage[] — 每条消息有唯一 id，key 终于不用 index 了
  sendMessage,     // (message, options?) => Promise<void> — 发送新消息
  regenerate,      // (options?) => Promise<void> — 重试最后一条
  stop,            // () => void — 中止生成
  status,          // 'submitted' | 'streaming' | 'ready' | 'error'
  error,           // Error | undefined
} = useChat({
  transport: new DefaultChatTransport({
    api: "/api/chat",                    // API 端点
    // body 也可以在这里设（但温度是动态的，见下文）
  }),
})
```

### Status 状态机

```
         sendMessage()
  ready ──────────────→ submitted
    ↑                      │
    │                      ↓
    │                  streaming
    │                      │
    ├──────────────────────┤
    │    finish / error    │
    ↓                      ↓
  ready                  error
    ↑                      │
    └── clearError() ──────┘
```

推导 `isLoading`：
```ts
const isLoading = status === "submitted" || status === "streaming"
```

`useChat` 没有直接给 `isLoading: boolean`，而是暴露 `status`，因为"在加载中"在不同场景有不同的含义。比如工具调用时 `status === 'streaming'` 但 UI 不应该禁用输入框——这需要业务层自己判断。

### `sendMessage` 入参设计

```ts
sendMessage(
  // 第一个参数：消息内容（3 种形式）
  { text: "你好" },                        // ① 文本简写（最常用）
  // { files: [file1] },                   // ② 文件消息
  // { text: "修正后", messageId: "..." }, // ③ 替换指定消息

  // 第二个参数：请求选项（可选）
  { body: { temperature: 0.7 } }           // 合并到 POST body
)
```

| 参数 | 作用 | 进入消息历史？ | 发送到服务端？ |
|---|---|---|---|
| `message.text` | 用户输入的内容 | ✅ 是 | ✅ 是 |
| `options.body` | 本次请求的附加配置 | ❌ 否 | ✅ 是（合并到 JSON body） |
| `options.headers` | 本次请求额外的 HTTP 头 | ❌ 否 | ✅ 是 |

**为什么 temperature 放 body 而不放 message？**

temperature 是"这次请求怎么处理"，不属于对话内容。如果放在 message 里，它会被当作对话历史的一部分存下来，下次请求时又带回去，造成语义混乱。`body` 恰好是一个只影响当次 API 调用、不进消息数组的通道。

### 温度传递：为什么不用 ref？

最初尝试：
```ts
const temperatureRef = useRef(temperature)
temperatureRef.current = temperature  // ← React 19 报错：禁止 render 中写 ref

useChat({
  transport: new DefaultChatTransport({
    body: () => ({ temperature: temperatureRef.current })  // ← 同样报错
  })
})
```

React 19 严格模式禁止在 render 期间读写 ref。最终方案：在事件处理中直接传参，因为 `temperature` 在事件处理里是最新的 state 值：

```ts
function handleSend() {
  sendMessage(
    { text: input.trim() },
    { body: { temperature } },  // 事件处理中读取 state，不是 render 中读 ref
  )
}

function handleRetry() {
  regenerate({ body: { temperature } })
}
```

### 消息渲染：`parts` 数组取代 `content` 字符串

AI SDK v6 的 `UIMessage` 用 `parts` 数组支持多模态：

```ts
// Day 1: 纯文本
type Message = { role: "user" | "assistant"; content: string }
m.content  // "你好"

// Day 2: parts 数组
interface UIMessage {
  id: string
  role: "user" | "assistant"
  parts: Array<
    { type: "text"; text: string }
    | { type: "file"; url: string; mediaType: string }
    | { type: "tool-call"; toolCallId: string; toolName: string; input: unknown }
    // ... 更多类型
  >
}
```

提取纯文本的辅助函数：
```ts
function getMessageText(m: typeof messages[number]): string {
  return m.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map(p => p.text)
    .join("")
}
```

对于 DeepSeek 这种纯文本模型，`parts` 里永远只有 `{ type: "text", text: "..." }`。但当未来接入 GPT-4V（图片理解）或 Claude（工具调用）时，同一个 `parts` 数组能自然地承载文本、图片、工具调用结果等混合内容。

---

## 5. API 对比：旧 vs 新

### 后端 route.ts

| 步骤 | Day 1 | Day 2 |
|---|---|---|
| 调用 API | `fetch("https://api.deepseek.com/...")` 手动构造请求 | `streamText({ model: deepseek("...") })` |
| 鉴权 | `` Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` `` | `@ai-sdk/deepseek` 自动读取 `DEEPSEEK_API_KEY` |
| 流式参数 | `stream: true, max_tokens: 4096` | `maxOutputTokens: 4096`（命名统一） |
| 返回 | `new Response(r.body, { headers })` 盲目管道 | `result.toUIMessageStreamResponse()` |
| 错误处理 | 无（不检查 `r.ok`） | 内置（非 2xx → 生成 error 帧） |

### 前端 page.tsx

| 职责 | Day 1（手工，110 行逻辑） | Day 2（useChat，60 行逻辑） |
|---|---|---|
| 消息数组 | `useState<Message[]>([])` | `useChat().messages` |
| 消息唯一 ID | 无（用 `key={i}`） | `m.id`（UUID） |
| 输入框 | `useState("")` + `onChange` | `useState("")` + `onChange`（保留） |
| 加载状态 | `useState(false)`，手动在 try/finally 中 toggle | `status === "submitted" \|\| status === "streaming"` |
| 错误状态 | `useState<string \| null>(null)`，手动 `setError` | `useChat().error`（`Error \| undefined`） |
| AbortController | `useRef` 手动创建/abort/清 null，无 cleanup | `useChat().stop()`，hook 内部自动清理 |
| SSE 解析 | `ReadableStream` + `TextDecoder` + `split("\n")` + `JSON.parse` | `DefaultChatTransport.processResponseStream()` |
| 发送消息 | `handleSend(): 4 行` + `send(): 40 行` | `sendMessage({ text })` |
| 重试 | `handleRetry(): 13 行数组裁剪` | `regenerate({ body: { temperature } })` |
| 中止 | `controllerRef.current?.abort()` + 手动追加 `[已中止]` | `stop()` |

---

## 6. 项目文件速查

```
ai-playground/
  app/
    layout.tsx          ← 根布局：字体、metadata、<html><body>
    page.tsx            ← 首页：聊天 UI（useChat + sendMessage）
    globals.css         ← Tailwind 导入 + 亮暗主题变量
    api/chat/
      route.ts          ← POST /api/chat：streamText + convertToModelMessages
  docs/
    day-1.md            ← Day 1 学习笔记
    day-2.md            ← Day 2 学习笔记（本文档）
  .env.local            ← DEEPSEEK_API_KEY（已 gitignore）
  package.json          ← 依赖：next, react, ai, @ai-sdk/react, @ai-sdk/deepseek
  tsconfig.json         ← TypeScript 严格模式
```

**新增依赖**：
```json
{
  "ai": "^6.0",
  "@ai-sdk/react": "^3.0",
  "@ai-sdk/deepseek": "^2.0"
}
```

---

## 7. 核心收获

1. **不要手工实现 SSE 客户端**。它看起来简单（几十行），但要做到生产级（错误恢复、重连、throttle、多字节字符、abort 清理）至少 500+ 行。AI SDK 帮你做了这些。

2. **`sendMessage` 的两个参数有明确的分工**：第一个参数是"消息内容"（进入对话历史），第二个 `options.body` 是"请求配置"（只影响当次调用）。把 temperature 放在 `body` 而不是 `message.text` 里，是这个分工的直接体现。

3. **状态机优于散落的 boolean**。`status: 'submitted' | 'streaming' | 'ready' | 'error'` 比 `isLoading: boolean` + `error: string | null` 的组合更能表达互斥状态——你不可能同时 `isLoading === true` 且 `error !== null`，但旧代码的数据模型允许这种非法组合存在。

4. **React 19 不允许 render 期间读写 ref**。Day 2 踩了这个坑，最终通过事件处理中直接传 state 的方式解决温度传递问题。

5. **`parts` 数组是未来的扩展点**。虽然现在只有 `type: "text"`，但当需要多模态、工具调用、推理过程展示时，同一个数据结构能承载所有内容类型，不需要重构消息模型。

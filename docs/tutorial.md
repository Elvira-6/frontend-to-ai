# AI Playground 逐步讲解：从 0 到 ReAct Agent

从最原始的 `fetch` 调用开始，一步步叠加功能：流式输出 → 多轮对话 → 停止/重试/温度 → AI SDK 迁移 → ReAct 工具调用。每一步解决一个具体问题。

---

## Step 0: 最小 Demo — 一次最简单的 LLM 调用

**新增能力**：让 Node.js 后端能调用 LLM。

```ts
// app/api/chat/route.ts — Step 0
export async function POST(req: Request) {
  const { prompt } = await req.json()

  const response = await fetch("https://api.deepseek.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${process.env.DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({
      model: "deepseek-chat",
      messages: [{ role: "user", content: prompt }],
    }),
  })

  const data = await response.json()
  return Response.json({ reply: data.choices[0].message.content })
}
```

前端：最简单的 `<input>` + `<button>`，`fetch("/api/chat", { body: { prompt } })`，显示 `data.reply`。

**问题**：用户必须等完整响应（可能 10 秒+），体验差。

---

## Step 1: 添加流式输出（SSE）

**新增能力**：让文字像 ChatGPT 一样逐字「打出来」。

### 后端改动

```ts
// app/api/chat/route.ts — Step 1
export async function POST(req: Request) {
  const { prompt } = await req.json()

  const response = await fetch("https://api.deepseek.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${process.env.DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({
      model: "deepseek-chat",
      messages: [{ role: "user", content: prompt }],
      stream: true,        // ← 关键：开启流式
      max_tokens: 4096,
    }),
  })

  // 把 DeepSeek 的 SSE 流直接管道转发给前端
  return new Response(response.body, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    },
  })
}
```

### 前端手动解析 SSE

```ts
// 前端 — Step 1
async function send(prompt: string) {
  setLoading(true)

  const response = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt }),
    signal: controller.signal,
  })

  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffer = ""

  while (true) {
    const { done, value } = await reader.read()
    if (done) break

    // TextDecoder 的 { stream: true } 参数：
    // 多字节字符（如中文）被截断在 chunk 边界时不会报错，
    // 而是先缓冲起来，等下一个 chunk 补全
    buffer += decoder.decode(value, { stream: true })

    // SSE 格式: "data: {...}\n\n"
    const lines = buffer.split("\n")
    buffer = lines.pop() || ""  // 最后一个可能是不完整的行，留在 buffer

    for (const line of lines) {
      if (!line.startsWith("data: ")) continue
      const json = JSON.parse(line.slice(6))  // 去掉 "data: " 前缀
      const delta = json.choices?.[0]?.delta?.content
      if (delta) {
        setReply(prev => prev + delta)  // 逐字追加
      }
    }
  }
  setLoading(false)
}
```

### SSE 数据格式

DeepSeek 返回的原始内容：

```
data: {"choices":[{"delta":{"content":"你"}}]}
data: {"choices":[{"delta":{"content":"好"}}]}
data: {"choices":[{"delta":{"content":"！"}}]}
data: [DONE]
```

### 涉及的技术点

- **`ReadableStream.getReader()`** — 浏览器原生流式读取 API
- **`TextDecoder` 的 `{ stream: true }`** — 处理多字节字符跨 chunk 截断问题（如中文 UTF-8 3 字节编码被切在两段之间）
- **行分割 + `data:` 过滤 + `JSON.parse`** — SSE 协议的手动解析
- **`buffer = lines.pop()`** — 保留不完整的最后一行，等下一批数据补全

**问题**：只能一问一答，没有对话历史。

---

## Step 2: 添加多轮对话

**新增能力**：支持连续对话，模型能记住上文。

### 核心状态设计

```ts
// 消息结构
type Message = { role: "user" | "assistant"; content: string }

const [messages, setMessages] = useState<Message[]>([])
```

### 发送消息 — 关键技巧：空 assistant 占位

```ts
// 前端 — Step 2
async function send(text: string) {
  const userMsg: Message = { role: "user", content: text }

  // 先追加用户消息 + 空的 assistant 占位符
  // 为什么？因为流式 chunk 到来时，代码总是修改数组最后一条：
  //   messages[messages.length - 1].content += delta
  // 不先塞空 assistant，delta 就追加到 user 消息上了
  setMessages(prev => [...prev, userMsg, { role: "assistant", content: "" }])

  // 把完整 messages 发给 API（DeepSeek 就能"记住"上下文）
  const response = await fetch("/api/chat", {
    method: "POST",
    body: JSON.stringify({ messages: [...messages, userMsg] }),
    // ...
  })
}
```

流式 chunk 追加过程：

```
发送前: [{ user: "你好" }, { assistant: "" }]  ← 空槽等着
chunk "你" → [{ user: "你好" }, { assistant: "你" }]
chunk "好！"→ [{ user: "你好" }, { assistant: "你好！" }]
```

### 后端改动

```ts
// app/api/chat/route.ts — Step 2
export async function POST(req: Request) {
  const { messages } = await req.json()
  // messages: [{ role: "user", content: "..." }, { role: "assistant", content: "..." }, ...]

  const response = await fetch("https://api.deepseek.com/v1/chat/completions", {
    body: JSON.stringify({
      model: "deepseek-chat",
      messages,          // ← 完整对话历史
      stream: true,
    }),
    // ...
  })
  return new Response(response.body, {
    headers: { "Content-Type": "text/event-stream" },
  })
}
```

### 涉及的技术点

- **`messages` 数组 vs 单个 `reply` 字符串**：数组保留完整对话历史，可以回看、可以发给 API 做上下文
- **空 assistant 占位符模式**：流式追加必须有一个「目标槽位」
- **后端无状态**：每次请求携带完整上下文，不依赖服务端 session

**问题**：错误处理粗糙、无法停止生成、无法控制随机性。

---

## Step 3: 添加停止/重试/温度控制/错误处理

**新增能力**：让聊天体验接近生产可用。

这一步暴露了手动状态管理的复杂度——**4 个 `useState` + 1 个 `useRef`**：

```ts
// Step 3: 手动状态管理的全部变量
const [messages, setMessages] = useState<Message[]>([])       // 消息列表
const [input, setInput] = useState("")                        // 输入框
const [isLoading, setIsLoading] = useState(false)             // 加载中
const [error, setError] = useState<string | null>(null)       // 错误
const [temperature, setTemperature] = useState(0.7)           // 温度
const controllerRef = useRef<AbortController | null>(null)    // 中止控制器
```

### AbortController — 停止生成

```ts
const controllerRef = useRef<AbortController | null>(null)

async function send(text: string) {
  const controller = new AbortController()
  controllerRef.current = controller

  try {
    const response = await fetch("/api/chat", {
      signal: controller.signal,  // ← 关联 AbortController
      // ...
    })
    // ... 流式读取
  } catch (e) {
    // 区分「用户主动停止」和「真正的网络错误」
    if (e instanceof DOMException && e.name === "AbortError") {
      setMessages(prev => {
        const copy = [...prev]
        copy[copy.length - 1].content += "\n\n[已中止]"
        return copy
      })
    } else {
      setError(String(e))
    }
  }
}

function handleStop() {
  controllerRef.current?.abort()  // 触发 AbortError
}
```

### 重试逻辑

```ts
function handleRetry() {
  // 从末尾往前找最后一条 user 消息
  const lastUserIndex = messages.map(m => m.role).lastIndexOf("user")
  if (lastUserIndex === -1) return

  const lastUserMsg = messages[lastUserIndex]

  // 丢弃 user 消息之后的（未完成的 assistant + 错误等）
  setMessages(prev => prev.slice(0, lastUserIndex))

  // 用相同内容重新发送
  send(lastUserMsg.content)
}
```

### Temperature 控制

```ts
const [temperature, setTemperature] = useState(0.7)

// 前端滑块
<input type="range" min="0" max="2" step="0.1" value={temperature}
  onChange={e => setTemperature(Number(e.target.value))} />

// 发送时把 temperature 传到后端
fetch("/api/chat", {
  body: JSON.stringify({ messages, temperature }),
})
```

### 温度原理

```
原始分数: [tokenA: 0.5, tokenB: 0.2, tokenC: 0.1, ...]

温度 = 0.3 → 差距放大 → tokenA 几乎必选 → 保守、确定
温度 = 0.7 → 默认，概率适中 → 自然
温度 = 1.5 → 差距缩小 → 低分 token 也有机会 → 随机、跳跃、容易跑偏
```

| 症状 | 为什么 |
|---|---|
| **答非所问** | 每个 token 随机选 → 几步后偏离语义轨道 → 滚雪球 |
| **停不下来** | "该停了"本身是概率决策 → 高温噪声淹没停止信号 |
| **不连贯** | 前一个 token 偏了 → 后续基于偏的上下文继续偏 |

**解决方案**：日常对话 0.6~1.0，创意写作 1.2~1.5，**永远配 `max_tokens` 兜底**。

### Step 3 暴露的根本问题

流式 I/O + 实时 UI 更新是最容易出隐蔽 bug 的场景之一。手工实现的生产级 SSE 客户端至少需要 500+ 行：

| 隐患 | 说明 |
|---|---|
| 状态一致性 | 4 个 useState + 1 个 useRef，状态关系靠开发者手工保证 |
| 性能 | 每 token 触发一次 `setState`，500 token = 500 次 re-render |
| 错误处理 | 不检查 `response.ok`，API 错误被当作正常 SSE 解析 |
| AbortController 清理 | 组件卸载时 `controllerRef` 未清理，内存泄漏 |
| 重试边界 case | `reverse().findIndex()` + `slice()` + `filter()` 逻辑脆弱 |

---

## Step 4: 迁移到 Vercel AI SDK v6

**新增能力**：代码从 ~206 行缩减到 ~164 行，同时修复了错误处理、状态一致性、AbortController 清理等多个隐患。

### 新增依赖

```json
{
  "ai": "^6.0",
  "@ai-sdk/react": "^3.0",
  "@ai-sdk/deepseek": "^2.0"
}
```

### 三个包的分工

```
@ai-sdk/deepseek          ai (核心)               @ai-sdk/react
──────────────────────────────────────────────────────────────
deepseek("deepseek-chat")  streamText()            useChat()
   ↑                          ↑                       ↑
 模型提供商               流式调用引擎            前端状态管理
                        convertToModelMessages()   DefaultChatTransport
                           ↑                       ↑
                      消息格式转换              HTTP 传输层
```

### 后端：`streamText()` 替代手动 fetch + 管道

```ts
// app/api/chat/route.ts — Step 4
import { streamText, convertToModelMessages } from "ai"
import { deepseek } from "@ai-sdk/deepseek"

export async function POST(req: Request) {
  const { messages, temperature } = await req.json()

  const result = streamText({
    model: deepseek("deepseek-chat"),            // 自动读取 DEEPSEEK_API_KEY
    messages: await convertToModelMessages(messages),  // ← async！剥离 UI 字段
    temperature: temperature ?? 0.7,
    maxOutputTokens: 4096,                       // SDK 统一命名，不是 max_tokens
  })

  return result.toUIMessageStreamResponse()      // 输出 UI Stream 协议
}
```

### `convertToModelMessages()` 做了什么（必须 await！）

```
useChat 发来的 UIMessage 格式:
{ id: "abc123", role: "user", parts: [{ type: "text", text: "你好" }] }

DeepSeek API 期望的 ModelMessage 格式:
{ role: "user", content: "你好" }

convertToModelMessages 做的事：
1. 剥离 id、createdAt 等前端字段（否则 DeepSeek 返回 400）
2. parts[] → content 字符串的聚合
```

**踩坑记录**：第一次写的时候忘了 `await`，TypeScript 报 `Promise<ModelMessage[]>` 不能赋给 `ModelMessage[]`。

### `maxOutputTokens` 不是 `max_tokens`

| Step 3（手动） | Step 4（AI SDK） |
|---|---|
| `max_tokens: 4096` | `maxOutputTokens: 4096` |

AI SDK 在所有 provider 间统一参数命名，不再跟随各厂商的原始 API 命名。

### `toUIMessageStreamResponse()` 的输出格式变化

```
旧（DeepSeek 原生 SSE）:
data: {"choices":[{"delta":{"content":"你好"}}]}
data: [DONE]

新（AI SDK UI Stream 协议）:
data: {"type":"start"}
data: {"type":"text-delta","id":"txt-0","delta":"你"}
data: {"type":"text-delta","id":"txt-0","delta":"好"}
data: {"type":"text-end","id":"txt-0"}
data: {"type":"finish"}
```

这个格式是 `useChat` + `DefaultChatTransport` 的"通用语"，与具体的 AI 厂商解耦。

### 前端：`useChat` 替代 4 个 useState + 1 个 useRef

```tsx
// app/page.tsx — Step 4
"use client"
import { useState } from "react"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"

export default function Home() {
  const [input, setInput] = useState("")
  const [temperature, setTemperature] = useState(0.7)

  const {
    messages,        // UIMessage[] — 每条消息有唯一 id
    sendMessage,     // (message, options?) => void
    regenerate,      // (options?) => void — 重试最后一条
    stop,            // () => void — 替代 controller.abort()
    status,          // 'submitted' | 'streaming' | 'ready' | 'error'
    error,           // Error | undefined
  } = useChat({
    transport: new DefaultChatTransport({ api: "/api/chat" }),
  })

  const isLoading = status === "submitted" || status === "streaming"

  function handleSend() {
    if (!input.trim() || isLoading) return
    sendMessage(
      { text: input.trim() },     // 消息内容 → 进入对话历史
      { body: { temperature } },  // 请求配置 → 只影响当次调用
    )
    setInput("")
  }

  function handleRetry() {
    regenerate({ body: { temperature } })
  }
  // ...
}
```

### 为什么 temperature 放在 `sendMessage` 的第二个参数 `body` 里？

| 参数位置 | 作用 | 进入消息历史？ | 发送到服务端？ |
|---|---|---|---|
| 第一个参数 `{ text }` | 用户输入的内容 | ✅ 是 | ✅ 是 |
| 第二个参数 `{ body }` | 请求附加配置 | ❌ 否 | ✅ 是（合并到 JSON body） |

temperature 是「这次请求怎么处理」，不属于对话内容。放在 body 里恰好是一个只影响当次调用、不进消息数组的通道。

> **React 19 踩坑**：最初尝试用 `useRef` 传递 temperature，但 React 19 严格模式禁止 render 期间读写 ref，最终采用事件处理中直接传 state 的方案。

### `status` 状态机 vs 散落的 boolean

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

`status: 'submitted' | 'streaming' | 'ready' | 'error'` 是互斥的——你不可能同时 `isLoading === true` 且 `error !== null`，但旧代码的 `isLoading: boolean + error: string | null` 数据模型允许这种非法组合存在。

### `parts[]` 替代 `content` 字符串

```ts
// AI SDK v6 的消息结构
interface UIMessage {
  id: string
  role: "user" | "assistant"
  parts: Array<
    { type: "text"; text: string }
    // 未来可扩展：{ type: "file"; ... }, { type: "tool-calculator"; ... }
  >
}

// 提取纯文本的辅助函数
function getMessageText(m: typeof messages[number]): string {
  return m.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map(p => p.text)
    .join("")
}
```

对于 DeepSeek 这种纯文本模型，`parts` 里只有 `type: "text"`。但当接入 GPT-4V（图片理解）或 Claude（工具调用）时，同一个 `parts` 数组能自然承载文本、图片、工具调用结果等混合内容——不需要重构消息模型。

### SDK 替你做的一览

| 职责 | Step 3 手工 | Step 4 SDK |
|---|---|---|
| 调用 AI API | 手动 `fetch` + `Authorization` header | `deepseek()` 自动鉴权 |
| 流式解析 | `ReadableStream` + `TextDecoder` + `split` + `JSON.parse` | `DefaultChatTransport.processResponseStream()` |
| 消息状态 | 4 个 useState + 1 个 useRef | `useChat` 单一状态机，自动清理 |
| 中止生成 | `controllerRef.current?.abort()` + 手动处理 AbortError | `stop()` |
| 重试 | `handleRetry()` 13 行数组裁剪 | `regenerate()` 一行 |
| 消息 ID | 无，用 `key={i}` | `m.id`（UUID） |
| 错误处理 | 不检查 `r.ok`，手动 try/catch | 内置错误流 + zod 校验 |

---

## Step 5: 添加 Tool Calling / ReAct 范式

**新增能力**：让模型能调用外部工具，从「纯聊天」升级为「能调用工具的 agent」。

### 为什么需要工具

| 模型能做 | 模型做不了 |
|---|---|
| 从训练数据中推理 | 获取实时信息（时间、天气、股价） |
| 基础数学（有时对有时错） | 精确计算（123456789 × 987654321 = ?） |
| 文本生成 | 调用外部 API、操作数据库 |

**ReAct 解决的就是这个问题**：给模型装上"手和脚"。

### 核心概念：Think → Act → Observe 循环

**ReAct = Reasoning + Acting**，由 Yao et al. 2022 提出：

> 推理（Thought）和行动（Action）是互补的。推理指导行动，行动结果为推理提供事实依据。

```
用户: "现在几点了？"
  → 🤔 Thought: "我需要知道当前时间，但我没有这个信息"
  → 🎬 Action: 调用 getCurrentDateTime 工具
  → 👀 Observation: { iso: "2026-06-15T13:38:30Z", local: "21:38" }
  → 💬 Final: "现在是北京时间 21:38"
```

### ReAct ≠ Tool Calling

- **ReAct** 是循环范式（**何时**做）：Think → Act → Observe → 循环
- **Tool Calling** 是执行手段（**如何**做）：模型输出结构化 tool_calls，程序执行函数
- 两者正交：没有 Tool Calling 模型只能想不能做；没有 ReAct 循环模型会调工具但无法纠错

用一个例子说明本质差异：

> 问："2024 年诺贝尔物理学奖得主是谁？"

| | 纯 Tool Calling（一锤子） | ReAct（交叠编排） |
|---|---|---|
| 行为 | 搜一次 → 念结果 | 搜 → 观察到结果有点意外 → 换关键词再搜验证 → 确认后回答 |
| 纠错 | 搜索返回不相关内容时照念不误 | 每轮观察后重新评估，必要时调整策略 |

### 工具定义 — `app/api/chat/tools.ts`

三个工具，演示三种 ReAct 复杂程度：

| 工具 | ReAct 行为 | 教学目的 |
|---|---|---|
| `calculator` | **退化形态** — 结果精确，2 步结束 | 展示最简单的工具调用 |
| `getCurrentDateTime` | **标准两步** — 调用→回答 | 展示"模型需要工具获取实时信息" |
| `searchMock` | **完整 ReAct 多轮** — 宽泛查询返回矛盾结果，迫使模型精搜验证 | **核心教学工具** |

```ts
import { tool } from "ai"
import { z } from "zod"

// ─── 工具 1: calculator — 退化形态（一步就够）───
export const calculator = tool({
  description:
    "Evaluate a mathematical expression. Use this for arithmetic " +
    "calculations like '123 * 456'. Supports +, -, *, /, **, %, and parentheses.",

  inputSchema: z.object({
    expression: z.string().describe("The math expression, e.g. '123 * 456'"),
  }),

  execute: async ({ expression }) => {
    // 安全校验：只允许数字、运算符、空格、括号、小数点
    if (!/^[\d\s+\-*/().%e]+$/.test(expression)) {
      return { error: `Invalid expression: contains disallowed characters.` }
    }
    try {
      const result = new Function(`"use strict"; return (${expression})`)() as number
      return { expression, result: Number(result.toFixed(10)) }
    } catch (e) {
      return { error: `Failed to evaluate "${expression}": ${String(e)}` }
    }
  },
})

// ─── 工具 2: getCurrentDateTime — 标准两步（调用→回答）───
export const getCurrentDateTime = tool({
  description:
    "Get the current date and time. Use this when the user asks " +
    "about the current time, today's date, or needs a timestamp.",

  inputSchema: z.object({
    timezone: z.string().optional().describe(
      "IANA timezone name (e.g. 'Asia/Shanghai'). Defaults to local if omitted."
    ),
  }),

  execute: async ({ timezone }) => {
    const now = new Date()
    return {
      iso: now.toISOString(),
      local: now.toString(),
      timezone: timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      timestampMs: now.getTime(),
    }
  },
})

// ─── 工具 3: searchMock — 完整 ReAct 多轮（核心教学工具）───
// 设计目的：故意对宽泛查询返回矛盾结果，迫使模型观察→精搜→验证→回答

const FUZZY_R2 = [
  { title: "DeepSeek R2 Expected to Launch in Q3 2026",
    snippet: "Industry insiders suggest Q3 2026, but unconfirmed." },
  { title: "DeepSeek: No Official Release Date for R2 Yet",
    snippet: "No release date announced, still under development." },
  { title: "Analyst: DeepSeek R2 May Be Delayed to Early 2027",
    snippet: "Compute constraints may push release to Q1 2027." },
]

const CLEAR_R2 = [
  { title: "DeepSeek Officially Announces R2 Release Date",
    snippet: "R2 confirmed for August 25, 2026. 1M context window, multimodal." },
]

function isRefinedQuery(q: string): boolean {
  const lower = q.toLowerCase()
  const refinementWords = ["official", "confirmed", "announcement", "announced"]
  const wordCount = q.split(/\s+/).filter(Boolean).length
  return wordCount > 3 || refinementWords.some(w => lower.includes(w))
}

export const searchMock = tool({
  description:
    "Search the web for current information. " +
    "IMPORTANT: If results seem contradictory or uncertain " +
    "(check _quality and _hint), refine your query and search again — don't guess.",

  inputSchema: z.object({
    query: z.string().describe(
      "The search query. If results were unclear, add words " +
      'like "official", "confirmed", or "announcement" to narrow down.'
    ),
  }),

  execute: async ({ query }) => {
    const q = query.toLowerCase()
    let results, quality: "low" | "high", hint: string | null

    if (q.includes("deepseek") && (q.includes("r2") || q.includes("new model"))) {
      if (isRefinedQuery(q)) {
        results = CLEAR_R2; quality = "high"; hint = null
      } else {
        results = FUZZY_R2; quality = "low"
        hint = "Results are contradictory. Consider refining with 'official announcement'."
      }
    } else {
      results = DEFAULT_RESULTS; quality = "high"; hint = null
    }

    return {
      query,
      _quality: quality,     // ← 模型根据此字段判断是否需要再次搜索
      _hint: hint,           // ← 告诉模型如何优化搜索词
      answerBox: quality === "high" ? results[0]?.snippet : null,
      organicResults: results.map((r, i) => ({
        position: i + 1, title: r.title, snippet: r.snippet,
        url: `https://example.com/result-${i + 1}`,
      })),
    }
  },
})

// 注册所有工具（key = 工具名，SDK 自动构建索引）
export const tools = { calculator, getCurrentDateTime, searchMock } as const
```

### searchMock 触发的典型 ReAct 多轮场景

```
用户: "When will DeepSeek-R2 be released?"

Round 1:
  🎬 searchMock("DeepSeek-R2") → _quality: "low"
     [Q3 2026 / 未公布 / 延期到 2027] — 三个结果互相矛盾
  👀 Observation: 结果矛盾！

Round 2:
  🤔 Thought: "结果矛盾，我需要更精确的关键词"
  🎬 searchMock("DeepSeek-R2 official announcement confirmed") → _quality: "high"
     [官方确认 2026 年 8 月 25 日发布]
  👀 Observation: 权威信息已确认

Round 3:
  💬 Final: "DeepSeek-R2 预计 2026 年 8 月 25 日发布，新特性包括 1M context window..."
```

控制台日志：
```
[ReAct] Step 1 | tools: searchMock | finishReason: tool-calls
[ReAct] Step 2 | tools: searchMock | finishReason: tool-calls
[ReAct] Step 3 | tools: none | finishReason: stop
```

**核心洞察**：calculator 只是"走循环"，searchMock 才展示了 ReAct 论文的真正贡献——**基于观察结果的动态策略调整**。

### ReAct 后端 — route.ts 完整版

```ts
// app/api/chat/route.ts — Step 5
import { streamText, convertToModelMessages, stepCountIs } from "ai"
import { deepseek } from "@ai-sdk/deepseek"
import { tools } from "./tools"

export async function POST(req: Request) {
  const { messages, temperature } = await req.json()

  const result = streamText({
    model: deepseek("deepseek-chat"),

    system:
      "You are a helpful assistant with access to external tools. " +
      "Follow the ReAct (Reasoning + Acting) pattern:\n" +
      "1. **Think**: Analyze the user's request.\n" +
      "2. **Act**: If you need computation or external info, call a tool.\n" +
      "3. **Observe**: Review the tool result carefully:\n" +
      '   - Check "_quality": "low" means results are contradictory.\n' +
      '   - Read "_hint" for suggestions on how to refine your search.\n' +
      "   - If quality is low, do NOT guess — refine and search again.\n" +
      "4. **Loop or Finish**: If contradictory → refine. If reliable → answer.",

    messages: await convertToModelMessages(messages),

    tools,                              // ← SDK 自动转为 JSON Schema 发给模型
    stopWhen: stepCountIs(5),           // ← 最多 5 轮 Think→Act→Observe
    temperature: temperature ?? 0.7,
    maxOutputTokens: 4096,

    onStepFinish: (event) => {
      const toolNames = event.toolCalls?.map(tc => tc.toolName) ?? []
      console.log(
        `[ReAct] Step ${event.stepNumber} | ` +
        `tools: ${toolNames.join(", ") || "none"} | ` +
        `finishReason: ${event.finishReason}`,
      )
    },
  })

  return result.toUIMessageStreamResponse()
}
```

SDK 内部循环逻辑：
```
for step in 1..5:
  call DeepSeek with messages + tools
  if tool_calls returned:
    execute tool functions       // ← 调你的 execute()
    append results to messages   // ← 自动追加到上下文
    continue loop
  else:
    return final text            // ← 模型认为信息够了
```

### 前端 Tool Parts 渲染

AI SDK v6 的 `UIMessage.parts[]` 能承载不同类型的内容。`renderPart()` 函数根据 part 类型渲染不同视觉效果：

```tsx
function renderPart(
  part: (typeof messages)[number]["parts"][number],
): React.ReactNode {
  const p = part as any

  // ── 文本 ──
  if (p.type === "text") {
    return <span className="whitespace-pre-wrap">{p.text}</span>
  }

  // ── 已注册工具（type = "tool-<name>"）──
  if (typeof p.type === "string" && p.type.startsWith("tool-")) {
    const toolName = p.type.replace("tool-", "")

    // 工具调用中 — 蓝色卡片
    // 对应 Python 书: 🎬 Action: Search[...]
    if (p.state === "input-streaming" || p.state === "input-available") {
      return (
        <div className="my-2 p-2 border border-blue-300 rounded bg-blue-50 text-sm">
          <div className="flex items-center gap-2 text-blue-700 font-medium">
            <span>⚙</span> <span>调用工具: {toolName}</span>
          </div>
          {p.input != null && (
            <pre className="mt-1 text-xs text-zinc-600">
              {JSON.stringify(p.input, null, 2)}
            </pre>
          )}
        </div>
      )
    }

    // 工具结果 — 绿色卡片
    // 对应 Python 书: 👀 Observation: ...
    if (p.state === "output-available") {
      return (
        <div className="my-2 p-2 border border-green-300 rounded bg-green-50 text-sm">
          <div className="flex items-center gap-2 text-green-700 font-medium">
            <span>✓</span> <span>工具结果: {toolName}</span>
          </div>
          <pre className="mt-1 text-xs text-zinc-600 max-h-32 overflow-x-auto">
            {JSON.stringify(p.output, null, 2)}
          </pre>
        </div>
      )
    }

    // 工具错误 — 红色卡片
    if (p.state === "output-error") {
      return (
        <div className="my-2 p-2 border border-red-300 rounded bg-red-50 text-sm">
          <span>✗</span> 工具错误 ({toolName}): {p.errorText}
        </div>
      )
    }
  }

  // ── reasoning（DeepSeek-R1 推理过程 — 紫色斜体）──
  if (p.type === "reasoning") {
    return (
      <div className="my-2 p-2 border border-purple-300 rounded bg-purple-50 text-sm italic">
        {p.text}
      </div>
    )
  }

  return null
}
```

**Tool Part 状态机**：

```
input-streaming → input-available → output-available（成功 ✅ 绿色卡片）
                                  → output-error（失败 ❌ 红色卡片）
```

**Part 类型与 Python 书的对应**：

| part.type | state | 视觉效果 | Python 书对应 |
|---|---|---|---|
| `"text"` | — | 普通文字气泡 | 💬 最终答案 |
| `"tool-<name>"` | `input-streaming` / `input-available` | 🔵 蓝色卡片：⚙ 调用工具 | 🎬 Action |
| `"tool-<name>"` | `output-available` | 🟢 绿色卡片：✓ 工具结果 | 👀 Observation |
| `"tool-<name>"` | `output-error` | 🔴 红色卡片：✗ 工具错误 | ❌ |
| `"reasoning"` | — | 🟣 紫色斜体 | 🤔 Thought |

### AI SDK v6 vs Python 手工 ReAct 对比

| 概念 | Python 手工版 | AI SDK v6 |
|---|---|---|
| 工具注册 | `ToolExecutor.registerTool(name, desc, func)` 字符串注册 | `tool({ description, inputSchema, execute })` Zod schema 类型安全 |
| 告诉模型有什么工具 | 把描述字符串拼进 Prompt | 把 Zod schema 转为 JSON Schema 发给 API |
| 模型表达"我要用工具" | 文本中写 `Action: Search[xxx]` | API 返回 `tool_calls: [{function: {name, arguments}}]` |
| 程序解析意图 | 正则表达式抠文本 | 解析 JSON 结构 |
| 执行工具 | `toolExecutor.getTool(name)(input)` | SDK 自动调 `execute(input)` |
| 结果喂回模型 | `history.append("Observation: ...")` | SDK 自动追加 tool result 到 messages |
| 什么时候停 | `action.startswith("Finish")` 或达到 max_steps | 模型不再返回 tool_calls 或达到 `stepCountIs(n)` |
| 循环 | 手写 `while step < max_steps` | SDK 内部循环，`onStepFinish` 可观测 |

**核心结论**：AI SDK v6 没有发明新东西，它只是把 ReAct 论文里的 while 循环 + 工具管理 + 结果回传**工程化**了。

---

## Step 6: 完整架构总览

```
┌─ BROWSER ─────────────────────────────────────────────────────────┐
│  app/page.tsx ("use client")                                       │
│  ┌──────────────────────────────────────────────────────────────┐ │
│  │  useChat({ transport: new DefaultChatTransport({             │ │
│  │    api: "/api/chat"                                          │ │
│  │  })})                                                        │ │
│  │                                                              │ │
│  │  sendMessage({ text }, { body: { temperature } })            │ │
│  │       │                                                      │ │
│  │       ▼                                                      │ │
│  │  DefaultChatTransport ──── POST /api/chat ───────────────┐   │ │
│  │  .processResponseStream() ◄── UI Stream ─────────────────┐   │ │
│  │       │                                                  │   │ │
│  │       ▼                                                  │   │ │
│  │  messages[] 自动更新                                      │   │ │
│  │  status: submitted|streaming|ready|error                 │   │ │
│  │  renderPart() → text | tool-* 卡片 | reasoning            │   │ │
│  └──────────────────────────────────────────────────────────┘   │ │
└─────────────────────────────────────────────────────────────────┘ │
                                                                    │
┌─ NEXT.JS SERVER ──────────────────────────────────────────────────┘
│  app/api/chat/route.ts
│  ┌──────────────────────────────────────────────────────────────┐
│  │  POST handler                                                │
│  │  1. req.json() → { messages, temperature }                   │
│  │  2. convertToModelMessages(messages) ← 剥离 UI 字段          │
│  │  3. streamText({                                            │
│  │       model: deepseek("deepseek-chat"),                     │
│  │       system: "...ReAct...",                                 │
│  │       messages, tools,                                       │
│  │       stopWhen: stepCountIs(5),                              │
│  │       temperature, maxOutputTokens: 4096,                    │
│  │       onStepFinish: log                                      │
│  │     })                                                       │
│  │  4. toUIMessageStreamResponse()                              │
│  └──────────────────────────────────────────────────────────────┘
│       │
│       │  SDK 内部 ReAct 循环（最多 5 轮）:
│       │  ┌─────────────────────────────────────────┐
│       │  │ for step in 1..5:                       │
│       │  │   call DeepSeek with messages + tools    │
│       │  │   if tool_calls returned:                │
│       │  │     execute tool functions               │
│       │  │     append results to messages           │
│       │  │     continue loop                        │
│       │  │   else: return final text                │
│       │  └─────────────────────────────────────────┘
│       │
│  app/api/chat/tools.ts
│  ┌──────────────────────────────────────────────────────────────┐
│  │  calculator       → new Function() eval (safe regex guard)   │
│  │  getCurrentDateTime → new Date()                              │
│  │  searchMock       → fuzzy vs clear mock results              │
│  └──────────────────────────────────────────────────────────────┘
└────────────────────────────────────────────────────────────────────┘
       │
       ▼
┌─────────────┐     ┌──────────────────┐
│ .env.local   │────▶│ @ai-sdk/deepseek │────▶ api.deepseek.com
│ DEEPSEEK_    │     │ (auto-reads key) │      (deepseek-chat model)
│ API_KEY      │     └──────────────────┘
└─────────────┘
```

### 各层职责划分

| 层 | 谁的事 | 做了什么 |
|---|---|---|
| DeepSeek API | 模型厂商 | 接收 messages + tools → 推理 → 返回 tool_calls 或 text |
| `@ai-sdk/deepseek` | AI SDK | 自动鉴权、参数命名统一、provider 适配 |
| `ai` 核心 | AI SDK | streamText 流式引擎、ReAct 循环、UI Stream 协议 |
| `@ai-sdk/react` | AI SDK | useChat 状态机、DefaultChatTransport 传输层、part 解析 |
| `route.ts` | 你的代码 | 选择模型、system prompt、注册 tools、stopWhen/temperature |
| `tools.ts` | 你的代码 | 工具 description、Zod schema、execute 函数 |
| `page.tsx` | 你的代码 | UI 布局、温度滑块、renderPart 视觉呈现 |

---

## 测试用例

启动 `npm run dev`，在聊天界面中测试：

| # | 输入 | 预期 ReAct 行为 | 预期 UI |
|---|---|---|---|
| 1 | `What is 123 * 456?` | Step 1: calculator → Step 2: 回答 | 蓝卡片 → 绿卡片 → 文本（退化形态） |
| 2 | `What time is it?` | Step 1: getCurrentDateTime → Step 2: 回答 | 蓝卡片 → 绿卡片 → 带时间的回复 |
| 3 | `Search DeepSeek latest news` | Step 1: searchMock → Step 2: 总结 | 蓝卡片 → 绿卡片 → 总结 |
| 4 | `Calculate (15+23)*7 and tell me the current time` | Step 1: calculator + getCurrentDateTime **并行** → Step 2: 合成 | 两组蓝→绿卡片，然后文本合成 |
| 5 | **`When will DeepSeek-R2 be released?`** | **Step 1: searchMock → `_quality: low` → Step 2: 精搜 → `_quality: high` → Step 3: 回答** | **两组蓝→绿卡片（第一次模糊 + 第二次明确），然后详细回答** |
| 6 | `Hello!` | Step 1: 直接回复，不调用工具 | 纯文本，无工具卡片 |

测试 #5 的控制台日志：
```
[ReAct] Step 1 | tools: searchMock | finishReason: tool-calls
[ReAct] Step 2 | tools: searchMock | finishReason: tool-calls
[ReAct] Step 3 | tools: none | finishReason: stop
```

---

## 核心收获

1. **不要手工实现 SSE 客户端**——它看起来简单（几十行），但做到生产级（错误恢复、重连、throttle、多字节字符、abort 清理）至少 500+ 行。AI SDK 帮你做了这些。

2. **状态机优于散落的 boolean**——`status: 'submitted' | 'streaming' | 'ready' | 'error'` 是互斥的，不会出现「同时 isLoading 又有 error」的非法状态。

3. **`sendMessage` 的两个参数有明确分工**——第一个参数是「消息内容」（进对话历史），第二个 `options.body` 是「请求配置」（只影响当次调用）。temperature 放 body 就是这个分工的体现。

4. **ReAct 和 Tool Calling 是正交概念**——ReAct 是循环范式（**何时**做），Tool Calling 是执行手段（**如何**做）。calculator 只是走循环，searchMock 才展示了 ReAct 论文的真正贡献——基于观察结果的动态策略调整。

5. **AI SDK 没有发明新东西**——它只是把 ReAct 论文里的 while 循环 + 工具管理 + 结果回传**工程化**了。学原理看手工版（[day-3.md](day-3.md) 里的 Python/TS 手搓实现），生产用 SDK 版。两者结合是最佳学习路径。

6. **`parts` 数组是未来的扩展点**——虽然现在只有 `type: "text"` 和工具卡片，但当需要多模态（图片、文件）、更多工具类型、推理过程展示时，同一个数据结构能承载所有内容，不需要重构消息模型。

---

## 延伸方向

- **`deepseek-reasoner`**：换模型观察 reasoning token（紫色部分）如何与工具调用交互
- **`needsApproval: true`**：给工具加审批，前端渲染「批准/拒绝」按钮——human-in-the-loop 模式
- **真实搜索 API**：替换 searchMock 为 Tavily / SerpApi / Brave Search
- **更多工具**：数据库查询、代码执行器、天气 API 等
- **多 Provider**：同时接入 OpenAI / Anthropic，对比不同模型在 ReAct 场景下的行为差异

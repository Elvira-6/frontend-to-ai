"use client"

import { useState } from "react"
import { useChat } from "@ai-sdk/react"
import { DefaultChatTransport } from "ai"

/**
 * AI Playground — 使用 Vercel AI SDK v6 的 useChat hook
 *
 * 相比之前手动管理 state/ref 的做法，useChat 提供了：
 *   - messages           — 消息数组（每条消息有 id，React key 终于不用 index 了）
 *   - sendMessage        — 发送新消息
 *   - status             — 'submitted' | 'streaming' | 'ready' | 'error'
 *   - error              — 错误对象
 *   - stop               — 中止生成，对应旧的 controller.abort()
 *   - regenerate         — 重试最后一条消息，对应旧的 handleRetry
 */
export default function Home() {
  const [input, setInput] = useState("")
  const [temperature, setTemperature] = useState(0.7)

  const {
    messages,
    sendMessage,
    regenerate,
    stop,
    status,
    error,
  } = useChat({
    transport: new DefaultChatTransport({
      api: "/api/chat",
    }),
  })

  const isLoading = status === "submitted" || status === "streaming"

  /** 发送新消息（temperature 通过 body 选项传递） */
  function handleSend() {
    if (!input.trim() || isLoading) return
    sendMessage(
      { text: input.trim() },
      { body: { temperature } },
    )
    setInput("")
  }

  /** 重试最后一条消息（同样传递当前温度） */
  function handleRetry() {
    regenerate({ body: { temperature } })
  }

  /**
   * 提取消息的纯文本内容（用于加载占位符等只需要文字的场景）
   *
   * AI SDK v6 用 parts 数组而非 content 字符串。
   * 每个 part 可以是 text | tool-call | tool-result | tool-error 等类型。
   */
  function getMessageText(m: typeof messages[number]): string {
    return m.parts
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map(p => p.text)
      .join("")
  }

  /**
   * ReAct 范式前端渲染（day-3）
   *
   * 对应 Python 书中 print("🎬 Action: ...") / print("👀 Observation: ...")
   *
   * AI SDK v6 的 UI Part 类型和 core 层不同：
   * - typed tool:   type = `tool-${name}`（如 tool-calculator），name 嵌入 type 中
   * - dynamic tool:  type = "dynamic-tool"，name 在 toolName 字段
   * - state:         "input-streaming" | "input-available" | "output-available"
   *                  | "output-error" | "approval-requested" | ...
   *
   * 注意：TS 无法完美窄化 `${string}` 模板字面量的联合类型，
   * 因此对 state/input/output 等字段使用了 as 断言——在运行时这些字段确实存在。
   *
   * 不需要正则解析，不需要手动管理状态——SDK 自动处理。
   */
  function renderPart(
    part: (typeof messages)[number]["parts"][number],
  ): React.ReactNode {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = part as any

    // ── 文本 ──
    if (p.type === "text") {
      return (
        <span key={p.text} className="whitespace-pre-wrap">
          {p.text}
        </span>
      )
    }

    // ── 已注册工具（typed tool）：type = "tool-<name>" ──
    if (typeof p.type === "string" && p.type.startsWith("tool-")) {
      const toolName: string = p.type.replace("tool-", "")

      // 工具调用（模型决定使用工具，正在传入参数 / 参数已就绪）
      // 对应 Python: 🎬 Action: Search[Huawei latest phone]
      if (p.state === "input-streaming" || p.state === "input-available") {
        return (
          <div
            key={p.toolCallId}
            className="my-2 p-2 border border-blue-300 dark:border-blue-700 rounded bg-blue-50 dark:bg-blue-950 text-sm"
          >
            <div className="flex items-center gap-2 text-blue-700 dark:text-blue-300 font-medium">
              <span>⚙</span>
              <span>调用工具: {toolName}</span>
              {p.state === "input-streaming" && (
                <span className="text-xs text-zinc-400">...</span>
              )}
            </div>
            {p.input != null && (
              <pre className="mt-1 text-xs text-zinc-600 dark:text-zinc-400 overflow-x-auto">
                {JSON.stringify(p.input, null, 2)}
              </pre>
            )}
          </div>
        )
      }

      // 工具结果（执行完毕）
      // 对应 Python: 👀 Observation: [1] Huawei Official...
      if (p.state === "output-available") {
        return (
          <div
            key={p.toolCallId}
            className="my-2 p-2 border border-green-300 dark:border-green-700 rounded bg-green-50 dark:bg-green-950 text-sm"
          >
            <div className="flex items-center gap-2 text-green-700 dark:text-green-300 font-medium">
              <span>✓</span>
              <span>工具结果: {toolName}</span>
            </div>
            <pre className="mt-1 text-xs text-zinc-600 dark:text-zinc-400 overflow-x-auto max-h-32">
              {JSON.stringify(p.output, null, 2)}
            </pre>
          </div>
        )
      }

      // 工具错误
      if (p.state === "output-error") {
        return (
          <div
            key={p.toolCallId}
            className="my-2 p-2 border border-red-300 dark:border-red-700 rounded bg-red-50 dark:bg-red-950 text-sm"
          >
            <div className="text-red-700 dark:text-red-300">
              <span>✗</span> 工具错误 ({toolName}): {p.errorText}
            </div>
          </div>
        )
      }

      return null
    }

    // ── 动态工具（未注册的 / 无法识别的工具调用）──
    if (p.type === "dynamic-tool") {
      if (p.state === "output-error") {
        return (
          <div
            key={p.toolCallId}
            className="my-2 p-2 border border-red-300 dark:border-red-700 rounded bg-red-50 dark:bg-red-950 text-sm"
          >
            <div className="text-red-700 dark:text-red-300">
              <span>✗</span> 工具错误 ({p.toolName}): {p.errorText}
            </div>
          </div>
        )
      }
      return null
    }

    // ── reasoning（DeepSeek-R1 等推理模型的思考过程）──
    if (p.type === "reasoning") {
      return (
        <div
          key={String(p.text).slice(0, 20)}
          className="my-2 p-2 border border-purple-300 dark:border-purple-700 rounded bg-purple-50 dark:bg-purple-950 text-sm text-zinc-500 dark:text-zinc-400 italic"
        >
          {p.text}
        </div>
      )
    }

    return null
  }

  return (
    <div className="max-w-2xl mx-auto p-8 h-screen flex flex-col">
      <h1 className="text-2xl font-bold mb-4">AI Playground</h1>

      {/* 温度滑块 */}
      <div className="flex items-center gap-3 mb-4 text-sm">
        <span>🌡 温度</span>
        <input
          type="range"
          min="0"
          max="2"
          step="0.1"
          value={temperature}
          onChange={e => setTemperature(Number(e.target.value))}
          className="flex-1 max-w-[200px]"
        />
        <span className="font-mono w-8">{temperature.toFixed(1)}</span>
      </div>

      {/* 消息区域 */}
      <div className="flex-1 border rounded p-4 mb-4 overflow-y-auto dark:bg-zinc-800 min-h-[300px]">
        {messages.length === 0 ? (
          <p className="text-zinc-400 text-center mt-24">发送消息开始对话</p>
        ) : (
          messages.map(m => {
            const hasContent = m.parts.length > 0
            const isLastAssistant =
              m.role === "assistant" && m === messages[messages.length - 1]

            return (
              <div
                key={m.id}
                className={`mb-3 flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
              >
                {m.role === "user" ? (
                  /* 用户消息：只渲染文本 */
                  <div className="max-w-[80%] rounded-lg px-4 py-2 bg-blue-600 text-white whitespace-pre-wrap">
                    {getMessageText(m)}
                  </div>
                ) : (
                  /* 助手消息：包含文本 + 工具调用/结果/错误 cards */
                  <div className="max-w-[80%]">
                    {hasContent ? (
                      m.parts.map((part, i) => (
                        <div key={i}>
                          {renderPart(part) ?? (
                            /* fallback：未知 part 类型用 JSON 兜底 */
                            <pre className="text-xs text-zinc-400">
                              {JSON.stringify(part, null, 2)}
                            </pre>
                          )}
                        </div>
                      ))
                    ) : (
                      /* 流式传输刚开始，还没有任何 part 时显示省略号 */
                      isLastAssistant && isLoading ? (
                        <div className="rounded-lg px-4 py-2 bg-zinc-200 dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100">
                          ...
                        </div>
                      ) : null
                    )}
                  </div>
                )}
              </div>
            )
          })
        )}
      </div>

      {/* 错误提示 */}
      {error && (
        <div className="flex items-center gap-3 mb-3 text-red-600 dark:text-red-400 text-sm">
          <span>❌ {error.message || "请求失败"}</span>
          <button onClick={handleRetry} className="underline hover:no-underline">
            重试
          </button>
        </div>
      )}

      {/* 输入栏 */}
      <div className="flex gap-2">
        <input
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => e.key === "Enter" && !e.shiftKey && handleSend()}
          disabled={isLoading}
          className="flex-1 border rounded px-3 py-2 dark:bg-zinc-800 disabled:opacity-50"
          placeholder="输入消息..."
        />
        {isLoading ? (
          <button onClick={stop}
            className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700">
            ⏹ 停止
          </button>
        ) : (
          <button onClick={handleSend} disabled={!input.trim()}
            className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">
            发送
          </button>
        )}
        {!isLoading && messages.length > 0 && (
          <button onClick={handleRetry}
            className="px-3 py-2 border rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-sm">
            重试
          </button>
        )}
      </div>
    </div>
  )
}

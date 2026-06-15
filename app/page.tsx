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

  /** 提取消息的纯文本内容（AI SDK v6 用 parts 数组而非 content 字符串） */
  function getMessageText(m: typeof messages[number]): string {
    return m.parts
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map(p => p.text)
      .join("")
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
          messages.map(m => (
            <div
              key={m.id}
              className={`mb-3 flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
            >
              <div className={`max-w-[80%] rounded-lg px-4 py-2 whitespace-pre-wrap ${
                m.role === "user"
                  ? "bg-blue-600 text-white"
                  : "bg-zinc-200 dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100"
              }`}>
                {getMessageText(m) ||
                  (m.role === "assistant" && isLoading && m === messages[messages.length - 1] ? "..." : "")}
              </div>
            </div>
          ))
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

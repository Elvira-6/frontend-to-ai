"use client"
import { useState, useRef } from "react"

type Message = { role: "user" | "assistant"; content: string }

export default function Home() {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState("")
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [temperature, setTemperature] = useState(0.7)
  const controllerRef = useRef<AbortController | null>(null)

  /** 发送 / 重试 共用 */
  async function send(messagesToSend: readonly Message[]) {
    if (isLoading) return
    setError(null)
    setIsLoading(true)

    // 每次发送创建新的 AbortController
    const controller = new AbortController()
    controllerRef.current = controller

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: messagesToSend, temperature }),
        signal: controller.signal,
      })

      if (!res.ok) {
        throw new Error(`请求失败 (${res.status})`)
      }

      // 流式读取
      const reader = res.body!.getReader()
      const dec = new TextDecoder()
      let buf = ""

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        const lines = buf.split("\n")
        buf = lines.pop() || ""
        for (const line of lines) {
          if (!line.startsWith("data: ") || line === "data: [DONE]") continue
          try {
            const chunk = JSON.parse(line.slice(6)).choices[0].delta.content || ""
            setMessages(prev => {
              const copy = [...prev]
              copy[copy.length - 1] = {
                ...copy[copy.length - 1],
                content: copy[copy.length - 1].content + chunk,
              }
              return copy
            })
          } catch { /* 忽略解析异常 */ }
        }
      }
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === "AbortError") {
        // 用户主动中止 — 在消息末尾标记
        setMessages(prev => {
          const copy = [...prev]
          const last = copy[copy.length - 1]
          copy[copy.length - 1] = { ...last, content: last.content + " [已中止]" }
          return copy
        })
      } else {
        setError(e instanceof Error ? e.message : "未知错误")
      }
    } finally {
      setIsLoading(false)
      controllerRef.current = null
    }
  }

  /** 发送新消息 */
  function handleSend() {
    if (!input.trim() || isLoading) return
    const userMsg: Message = { role: "user", content: input.trim() }
    const assistantMsg: Message = { role: "assistant", content: "" }
    const newMessages: Message[] = [...messages, userMsg, assistantMsg]
    setMessages(newMessages)
    setInput("")
    send(newMessages)
  }

  /** 重试：去掉最后一条 assistant 消息，重新发送 */
  function handleRetry() {
    if (isLoading) return
    // 找到最后一条 user 消息的位置
    const lastUserIdx = [...messages].reverse().findIndex(m => m.role === "user")
    if (lastUserIdx === -1) return
    const trimmed = messages.slice(0, messages.length - lastUserIdx)
    // 去掉末尾可能残留的 assistant 空消息，追加新的空 assistant
    const clean = trimmed.filter(m => !(m.role === "assistant" && m.content === ""))
    const toSend: Message[] = [...clean, { role: "assistant" as const, content: "" }]
    setMessages(toSend)
    send(toSend)
  }

  /** 中止生成 */
  function handleStop() {
    controllerRef.current?.abort()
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
          messages.map((m, i) => (
            <div key={i} className={`mb-3 flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
              <div className={`max-w-[80%] rounded-lg px-4 py-2 whitespace-pre-wrap ${
                m.role === "user"
                  ? "bg-blue-600 text-white"
                  : "bg-zinc-200 dark:bg-zinc-700 text-zinc-900 dark:text-zinc-100"
              }`}>
                {m.content || (m.role === "assistant" && isLoading && i === messages.length - 1 ? "..." : "")}
              </div>
            </div>
          ))
        )}
      </div>

      {/* 错误提示 */}
      {error && (
        <div className="flex items-center gap-3 mb-3 text-red-600 dark:text-red-400 text-sm">
          <span>❌ {error}</span>
          <button onClick={handleRetry} className="underline hover:no-underline">重试</button>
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
          <button onClick={handleStop}
            className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700">
            ⏹ 停止
          </button>
        ) : (
          <button onClick={handleSend} disabled={!input.trim()}
            className="px-4 py-2 bg-blue-600 text-white rounded disabled:opacity-50">
            发送
          </button>
        )}
        {/* 非加载状态下也有重试入口：最后一条是 user 消息时可用 */}
        {!isLoading && messages.length > 0 && messages[messages.length - 1].role === "user" && (
          <button onClick={handleRetry}
            className="px-3 py-2 border rounded hover:bg-zinc-100 dark:hover:bg-zinc-800 text-sm">
            重试
          </button>
        )}
      </div>
    </div>
  )
}

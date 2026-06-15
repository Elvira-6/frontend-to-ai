import { streamText, convertToModelMessages } from "ai"
import { deepseek } from "@ai-sdk/deepseek"

/**
 * POST /api/chat
 *
 * AI-SDK 版聊天路由。相比之前手动 fetch + ReadableStream 管道的做法：
 * - streamText()       — AI SDK 替我们处理流式请求、SSE 格式化、错误处理
 * - convertToModelMessages() — 去掉 useChat 附加的 id/createdAt 等字段，
 *   否则 DeepSeek API 会 reject 请求（注意：这是个 async 函数）
 * - toUIMessageStreamResponse() — 把内部流转换成 useChat 能消费的标准格式
 */
export async function POST(req: Request) {
  const { messages, temperature } = await req.json()

  const result = streamText({
    model: deepseek("deepseek-chat"),
    messages: await convertToModelMessages(messages),
    temperature: temperature ?? 0.7,
    maxOutputTokens: 4096,
  })

  return result.toUIMessageStreamResponse()
}

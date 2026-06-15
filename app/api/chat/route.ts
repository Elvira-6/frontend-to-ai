import { streamText, convertToModelMessages, stepCountIs } from "ai"
import { deepseek } from "@ai-sdk/deepseek"
import { tools } from "./tools"

/**
 * POST /api/chat
 *
 * AI-SDK 版聊天路由 — ReAct 范式
 *
 * 基础能力（day-2）：
 * - streamText()       — AI SDK 替我们处理流式请求、SSE 格式化、错误处理
 * - convertToModelMessages() — 去掉 useChat 附加的 id/createdAt 等字段，
 *   否则 DeepSeek API 会 reject 请求（注意：这是个 async 函数）
 * - toUIMessageStreamResponse() — 把内部流转换成 useChat 能消费的标准格式
 *
 * ReAct 范式（day-3）：
 * - tools               — 3 个工具：calculator, getCurrentDateTime, searchMock
 * - stopWhen            — stepCountIs(5)，允许至多 5 轮「思考→行动→观察」循环
 * - onStepFinish        — 服务端日志，可观测每一步的工具调用情况
 *
 * Py → TS 核心对比：
 *   Python 书中用 while 循环 + 正则解析 Thought:/Action: 文本
 *   AI SDK v6 用原生 function calling —— 模型直接输出结构化 tool_calls
 *   底层原理一致（观察 → 推理 → 行动 → 循环），但实现更可靠、类型安全
 */
export async function POST(req: Request) {
  const { messages, temperature } = await req.json()

  const result = streamText({
    model: deepseek("deepseek-chat"),

    // ReAct 系统指令：引导模型遵循 Think → Act → Observe 模式
    // 注意：这不是强制格式（模型用 function calling，不用文本格式）
    // 而是帮助模型理解它的角色和工具使用策略
    system:
      "You are a helpful assistant with access to external tools. " +
      "Follow the ReAct (Reasoning + Acting) pattern:\n" +
      "1. **Think**: Analyze the user's request. What information do you need?\n" +
      "2. **Act**: If you need computation or external info, call a tool.\n" +
      "3. **Observe**: Review the tool result carefully:\n" +
      '   - Check the "_quality" field: "low" means results are contradictory or uncertain.\n' +
      '   - Read the "_hint" field for suggestions on how to refine your search.\n' +
      "   - If quality is low, do NOT guess — refine your query and search again.\n" +
      "4. **Loop or Finish**:\n" +
      "   - If results are contradictory → refine keywords and search again.\n" +
      "   - If you now have reliable information → give your final answer.\n\n" +
      "Available tools:\n" +
      "- **calculator**: Evaluate math expressions like '123 * 456'\n" +
      "- **getCurrentDateTime**: Get the current date and time\n" +
      "- **searchMock**: Search the web. The response includes _quality " +
      '("low" = fuzzy/contradictory, "high" = authoritative) and ' +
      '_hint (suggestions for refinement if quality is low). ' +
      "When quality is low, refine your query with more specific keywords " +
      '(e.g. add "official", "confirmed", "announcement") and search again.\n\n' +
      "Only use tools when necessary — if the user just says hello, respond directly.",

    messages: await convertToModelMessages(messages),

    // 注册工具（对应 Python 书中 ToolExecutor.registerTool）
    tools,

    // 最多 5 轮 ReAct 循环（对应 Python 书中 max_steps=5）
    // 默认是 stepCountIs(1)，只允许一轮，必须显式设置才能多轮
    stopWhen: stepCountIs(5),

    temperature: temperature ?? 0.7,
    maxOutputTokens: 4096,

    // 服务端日志：每一步完成后打印工具调用情况
    // 对应 Python 书中 print(f"--- Step {current_step} ---") 的观察方式
    onStepFinish: (event) => {
      const toolNames = event.toolCalls?.map((tc) => tc.toolName) ?? []
      console.log(
        `[ReAct] Step ${event.stepNumber} | ` +
          `tools: ${toolNames.join(", ") || "none"} | ` +
          `finishReason: ${event.finishReason}`,
      )
    },
  })

  return result.toUIMessageStreamResponse()
}

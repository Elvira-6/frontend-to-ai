import { tool } from "ai"
import { z } from "zod"

// ============================================================
// ReAct 工具定义
// ============================================================
// 参考《Hello Agents》第 4 章：ToolExecutor 注册模式
//
// Python:  ToolExecutor.registerTool(name, description, func)
//          → 字符串描述 + 手动分发
//
// TS/SDK:  tool({ description, inputSchema, execute })
//          → Zod 校验输入 + 类型安全 + SDK 自动分发
// ============================================================

/**
 * 工具 1: 数学计算器
 *
 * 对应书中「习题 3 — 添加计算器工具」。
 * 让模型把算术交给确定性的 JS 引擎，避免 LLM 算错。
 */
export const calculator = tool({
  description:
    "Evaluate a mathematical expression. Use this for arithmetic " +
    "calculations like '123 * 456' or '(2 + 3) * 4 / 7'. " +
    "Supports +, -, *, /, **, %, and parentheses.",

  inputSchema: z.object({
    expression: z
      .string()
      .describe("The math expression to evaluate, e.g. '123 * 456'"),
  }),

  execute: async ({ expression }) => {
    // 简易安全校验：只允许数字、运算符、空格、括号、小数点
    if (!/^[\d\s+\-*/().%e]+$/.test(expression)) {
      return {
        error:
          `Invalid expression: contains disallowed characters. ` +
          `Only digits, +, -, *, /, **, %, (), ., and spaces are allowed.`,
      }
    }
    try {
      // eslint-disable-next-line no-new-func
      const result = new Function(`"use strict"; return (${expression})`)() as number
      return { expression, result: Number(result.toFixed(10)) }
    } catch (e) {
      return { error: `Failed to evaluate "${expression}": ${String(e)}` }
    }
  },
})

/**
 * 工具 2: 获取当前时间
 *
 * 对应书中 ReAct 能回答"实时问题"的核心价值——
 * 模型自身没有实时信息，需要借助工具获取。
 */
export const getCurrentDateTime = tool({
  description:
    "Get the current date and time. Use this when the user asks " +
    "about the current time, today's date, or needs a timestamp.",

  inputSchema: z.object({
    timezone: z
      .string()
      .optional()
      .describe(
        "IANA timezone name (e.g. 'Asia/Shanghai', 'America/New_York'). " +
          "Defaults to the server's local timezone if omitted.",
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

/**
 * 工具 3: 模拟搜索（支持多轮 ReAct 试探）
 *
 * 对应书中 SerpApi 搜索工具。
 * 使用 mock 数据避免付费 API 依赖，同时完整展示搜索 → 解析 → 返回的流程。
 *
 * ## ReAct 多轮试探设计
 *
 * 和 calculator（结果永远精确）不同，搜索引擎的返回往往模糊、矛盾、
 * 需要交叉验证。这正是 ReAct 范式发挥价值的地方：
 *
 *   用户问 "DeepSeek-R2 什么时候发布？"
 *     → 第 1 轮搜索 "DeepSeek-R2"（宽泛关键词）
 *     → 返回矛盾信息（Q3 2026 / 未公布 / 可能延期到 2027）
 *     → 🤔 Thought: "结果矛盾，我需要更精确的关键词"
 *     → 第 2 轮搜索 "DeepSeek-R2 official announcement confirmed"（精确关键词）
 *     → 返回明确信息（官方确认 2026 年 8 月）
 *     → 💬 Final Answer: "DeepSeek-R2 预计 2026 年 8 月发布"
 *
 * 匹配逻辑（模拟真实搜索引擎的行为）：
 *   - 宽泛/短查询 → fuzzy 结果（矛盾、不确定，包含 _quality: "low" 标记）
 *   - 精确/长查询 → clear 结果（权威、明确，包含 _quality: "high" 标记）
 *
 * Python 书中的解析逻辑：
 *   answer_box → knowledge_graph → organic_results[:3]
 * 此处模拟类似的返回结构，并额外增加 _quality 字段供模型判断是否需要继续搜索。
 */

// ── 模糊结果集（宽泛查询时返回，模拟真实搜索中信息矛盾的情况）──
const FUZZY_R2 = [
  {
    title: "DeepSeek R2 Expected to Launch in Q3 2026",
    snippet:
      "Industry insiders suggest DeepSeek R2 will launch in Q3 2026, " +
      "featuring enhanced reasoning and a larger context window. " +
      "However, this timeline has not been officially confirmed.",
  },
  {
    title: "DeepSeek: No Official Release Date for R2 Yet",
    snippet:
      "A DeepSeek spokesperson stated that the company has not yet " +
      "announced a release date for R2. The model is still under " +
      "active development.",
  },
  {
    title: "Analyst: DeepSeek R2 May Be Delayed to Early 2027",
    snippet:
      "Citing compute resource constraints, some analysts speculate " +
      "that DeepSeek R2 could be pushed back to Q1 2027 — though " +
      "the company has not responded to these claims.",
  },
]

// ── 明确结果集（精确查询时返回，模拟找到权威信息）──
const CLEAR_R2 = [
  {
    title: "DeepSeek Officially Announces R2 Release Date",
    snippet:
      "In a blog post dated June 10, 2026, DeepSeek confirmed that " +
      "R2 will be released in late August 2026. The new model features " +
      "a 1M token context window, native multimodal support, and " +
      "significant improvements in code generation and mathematical reasoning.",
  },
  {
    title: "DeepSeek R2: What We Know — Official Confirmation",
    snippet:
      "DeepSeek R2 has been officially confirmed for August 25, 2026. " +
      "Key upgrades over R1 include: 1M context window, vision-language " +
      "capabilities, 40% improvement on MATH benchmark, and open-weight release.",
  },
  {
    title: "DeepSeek R2 Architecture Details Revealed",
    snippet:
      "Alongside the release date announcement, DeepSeek shared that " +
      "R2 uses a novel mixture-of-experts architecture with 128 experts, " +
      "activating 8 per token. Training cost was reportedly under $10M.",
  },
]

// ── 通用默认结果（与 ReAct 无关的普通搜索）──
const DEFAULT_RESULTS = [
  {
    title: "DeepSeek - Official Website",
    snippet:
      "DeepSeek is an AI research company focused on building advanced " +
      "large language models. Their flagship models include DeepSeek-V3 " +
      "and DeepSeek-R1, known for competitive performance at lower cost.",
  },
  {
    title: "DeepSeek-R1: Reasoning Model Breakthrough",
    snippet:
      "DeepSeek-R1 uses reinforcement learning to enhance chain-of-thought " +
      "reasoning. It matches or exceeds o1-level performance on math, code, " +
      "and scientific reasoning benchmarks while being open-weight.",
  },
  {
    title: "DeepSeek-V3: Large-Scale MoE Model",
    snippet:
      "DeepSeek-V3 is a Mixture-of-Experts model with 671B total parameters " +
      "(37B activated per token). It supports a 128K context window, " +
      "multi-tool calling, and structured JSON output.",
  },
]

const HUAWEI_RESULTS = [
  {
    title: "华为 Mate 80 系列旗舰手机",
    snippet:
      "华为 Mate 80 搭载麒麟 9100 芯片，支持卫星通信 2.0、XMAGE 影像系统，" +
      "配备 6.8 英寸 LTPO OLED 屏幕，IP68 防水，HarmonyOS NEXT 系统。",
  },
  {
    title: "华为 Pura 90 Pro - 先锋影像旗舰",
    snippet:
      "Pura 90 Pro 采用 1 英寸大底主摄，10 倍光学变焦潜望镜头，AI 影像引擎，" +
      "支持双向北斗卫星消息，5000mAh 电池 + 100W 有线快充。",
  },
  {
    title: "HarmonyOS NEXT 生态进展",
    snippet:
      "HarmonyOS NEXT 已拥有超过 2 万原生应用，覆盖社交、购物、出行等场景，" +
      "分布式架构实现手机/平板/车机无缝协同，AI 助手小艺全面升级。",
  },
]

/**
 * 判断 query 是"宽泛试探"还是"精确深挖"。
 *
 * 模拟真实搜索引擎的行为：
 * - 短 query（≤ 3 个词）且没有限定词 → 返回模糊/矛盾结果
 * - 长 query 或包含限定词 → 返回明确/权威结果
 */
function isRefinedQuery(q: string): boolean {
  const lower = q.toLowerCase()
  // 精确限定词：表示用户在交叉验证或深挖
  const refinementWords = [
    "official", "confirmed", "announcement", "announced",
    "latest", "exact", "specific", "权威", "官方", "确认",
  ]
  const wordCount = q.split(/\s+/).filter(Boolean).length
  const hasRefinement = refinementWords.some((w) => lower.includes(w))
  return wordCount > 3 || hasRefinement
}

export const searchMock = tool({
  description:
    "Search the web for current information. Use this when you need to " +
    "answer questions about recent events, facts, or anything outside your " +
    "training data. " +
    "IMPORTANT: If search results seem contradictory or uncertain " +
    "(check the _quality field and _hint), refine your query with more " +
    "specific keywords and search again — don't guess.",

  inputSchema: z.object({
    query: z
      .string()
      .describe(
        "The search query. Use specific keywords for better results. " +
          'If previous results were unclear, add words like "official", ' +
          '"confirmed", or "announcement" to narrow down.',
      ),
  }),

  execute: async ({ query }) => {
    const q = query.toLowerCase()
    let results: { title: string; snippet: string }[]
    let quality: "low" | "high"
    let hint: string | null

    // ── DeepSeek R2 话题：刻意制造多轮 ReAct 场景 ──
    if (
      q.includes("deepseek") &&
      (q.includes("r2") || q.includes("next") || q.includes("new model"))
    ) {
      if (isRefinedQuery(q)) {
        results = CLEAR_R2
        quality = "high"
        hint = null // 信息明确，无需再搜
      } else {
        results = FUZZY_R2
        quality = "low"
        hint =
          "Results are contradictory (Q3 2026 vs no date vs delayed to 2027). " +
          'Consider refining your search with keywords like "official announcement" ' +
          'or "confirmed release date" to find authoritative information.'
      }
    }
    // ── Huawei 话题 ──
    else if (q.includes("huawei") || q.includes("华为")) {
      results = HUAWEI_RESULTS
      quality = "high"
      hint = null
    }
    // ── 默认搜索 ──
    else {
      results = DEFAULT_RESULTS
      quality = "high"
      hint = null
    }

    return {
      query,
      _quality: quality,
      _hint: hint,
      // 模拟 SerpApi 的智能解析结构
      answerBox: quality === "high" ? results[0]?.snippet : null,
      knowledgeGraph: quality === "high" ? results[0]?.snippet : null,
      organicResults: results.map((r, i) => ({
        position: i + 1,
        title: r.title,
        snippet: r.snippet,
        url: `https://example.com/result-${i + 1}`,
      })),
    }
  },
})

// ============================================================
// 工具注册表
// ============================================================
// Python:  toolExecutor = ToolExecutor()
//          toolExecutor.registerTool("Search", desc, searchFunc)
//
// TS/SDK:  export const tools = { calculator, getCurrentDateTime, searchMock }
//          → key 即工具名，SDK 自动构建工具索引
// ============================================================

export const tools = {
  calculator,
  getCurrentDateTime,
  searchMock,
} as const

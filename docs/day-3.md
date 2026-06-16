# Day 3：ReAct 范式深入讲解 — frontend-to-ai

从第一性原理出发，逐层剥开 ReAct，最后再看 AI SDK v6 替你做了什么。今天将《Hello Agents》第 4 章的 ReAct 范式从 Python 手工版迁移到 TypeScript，集成到 Next.js + AI SDK v6 技术栈中。项目从"纯聊天"升级为**能调用工具的 agent**。

---

## 1. 没有 ReAct 之前：模型的天花板

先想一个最简单的场景：你问 ChatGPT "**现在几点了？**"

模型怎么回答？它的回答来自**训练数据**，训练数据截止到某个日期。它不知道"现在"是什么时候。这就是大模型的**先天缺陷**：

| 模型能做 | 模型做不了 |
|---|---|
| 从训练数据中推理 | 获取实时信息（时间、天气、股价） |
| 基础数学计算（有时对有时错） | 精确计算（123456789 × 987654321 = ?） |
| 文本生成 | 调用外部 API、操作数据库 |

**ReAct 解决的就是这个问题**：给模型装上"手和脚"，让它能调用外部工具。

---

## 2. ReAct 的核心思想：Think → Act → Observe 循环

**ReAct = Reasoning + Acting**，由 Yao et al. 2022 提出。核心理念：

> 推理（Thought）和行动（Action）是互补的。推理指导行动，行动结果为推理提供事实依据。

人类解决问题的方式不是闭眼瞎猜，而是：

```
🤔 "我需要知道现在几点"（思考）
→ 🔧 拿起手机看时间（行动）
→ 👀 "哦，21:38"（观察结果）
→ 🤔 "现在可以回答用户了"（思考）
→ 💬 "现在是晚上9点38分"
```

ReAct 就是把这三个步骤做成一个**自动循环**：

```
┌─────────────────────────────────────────┐
│  用户: "现在几点了？"                      │
└──────────────┬──────────────────────────┘
               ▼
┌──────────────────────┐
│ 🤔 Thought（思考）    │  "我需要知道当前时间，但我没有这个信息"
│                      │  "我应该调用 getCurrentDateTime 工具"
└──────────┬───────────┘
           ▼
┌──────────────────────┐
│ 🎬 Action（行动）     │  getCurrentDateTime()
└──────────┬───────────┘
           ▼
┌──────────────────────┐
│ 👀 Observation（观察）│  { iso: "2026-06-15T13:38:30Z", local: "21:38" }
└──────────┬───────────┘
           ▼
   ┌───────┴───────┐
   │ 信息够了吗？     │
   └───┬───────┬───┘
  不够   │       够
  回到   ▼
 循环   ┌──────────────────────┐
        │ 💬 最终答案           │  "现在是北京时间 21:38"
        └──────────────────────┘
```

**书中故事**：用 ReAct 回答"华为最新手机是什么？"——模型知道自己不知道，主动调用搜索工具获取信息，再总结答案。

### 2.1 ReAct ≠ Tool Calling

一个常见的误解是把 ReAct 等同于"能调工具的大模型"。实际上：

> **ReAct 是循环范式（何时做），Tool Calling 是执行手段（怎么做）。两者是正交概念。**

```
ReAct 范式
┌──────────────────────────────────────────────┐
│                                              │
│  🤔 Think ──→ 🎬 Act ──→ 👀 Observe         │
│      ↑                        │              │
│      └──────── 循环 ──────────┘              │
│                                              │
│           Act 这一步靠 Tool Calling 实现       │
│                                              │
└──────────────────────────────────────────────┘
```

- **没有 Tool Calling**：模型只能"想"，不能"做"——纯推理，容易幻觉。
- **没有 ReAct 循环**：模型会调工具，但一锤子买卖，结果不对也无法纠错。
- **两者结合**：边想边做、边做边看、看完了再想——这才是一个能自纠正的 agent。

用一个例子说明本质差异：

> 问："2024 年诺贝尔物理学奖得主是谁？"

| | 纯 Tool Calling（一锤子） | ReAct（交叠编排） |
|---|---|---|
| 行为 | 搜一次 → 念结果 | 搜 → 观察到结果有点意外 → 换关键词再搜验证 → 确认后回答 |
| 纠错 | 搜索返回不相关内容时照念不误 | 每轮观察后重新评估，必要时调整策略 |
| 思考 | 隐式（不可见） | 显式（Thought 轨迹可审计） |

**一句话总结**：Tool Calling 让模型有了手，ReAct 教会了它什么时候出手、出手之后怎么根据反馈调整下一步。

---

## 3. Python 手工实现——看穿底层

书中用了最"原始"的方式让你看清每根骨头。这里从书中提炼出核心骨架。

### 3.1 第一步：定义工具

```python
# 工具就是一个函数 + 一段描述
def search(query: str) -> str:
    """用 SerpApi 搜索网页"""
    # 调用搜索 API，返回结果字符串
    ...

# 注册到工具箱
toolExecutor = ToolExecutor()
toolExecutor.registerTool("Search", "搜索网页的工具，输入搜索词", search)
```

关键：**描述决定了模型什么时候调用这个工具**。如果你写"这是一个工具"，模型不知道用它干嘛。你要写"当你需要搜索实时信息时使用此工具"。

### 3.2 第二步：Prompt 模板——指挥模型按格式输出

这是 ReAct 最核心的部分。这个模板强制模型输出**结构化文本**：

```
你的角色：一个能调用外部工具的智能助手。

可用工具：
- Search: 搜索网页的工具，输入搜索词

你必须严格按以下格式回复：

Thought: <你的思考过程>
Action: <你要执行的操作>

操作格式有两种：
- Search[搜索词]    → 调用搜索工具
- Finish[最终答案]  → 给出最终答案

用户问题：{question}
历史记录：{history}
```

这样模型输出时就会写 `Thought:` 说明想法，再写 `Action:` 说明要做什么。然后程序**用正则表达式解析这些文本**，提取出动作。

### 3.3 第三步：While 循环——驱动 ReAct

这才是真正的主循环，每一轮都对着 prompt 模板填参数 → 调 LLM → 解析 → 执行工具 → 追加历史 → 再循环：

```python
class ReActAgent:
    def run(self, question: str):
        self.history = []          # 历史记录（每次 Action + Observation 都往里塞）
        current_step = 0

        while current_step < self.max_steps:    # 最多 5 轮，防止死循环
            current_step += 1

            # --- ① 格式化 Prompt ---
            # 把工具列表、用户问题、历史记录填进模板
            tools_desc = self.toolExecutor.getAvailableTools()
            history_str = "\n".join(self.history)
            prompt = REACT_PROMPT_TEMPLATE.format(
                tools=tools_desc,
                question=question,
                history=history_str
            )

            # --- ② 调用 LLM ---
            # 把整个 prompt 作为用户消息发给大模型
            messages = [{"role": "user", "content": prompt}]
            response_text = self.llm_client.think(messages=messages)

            # 模型返回的原始文本类似：
            # "Thought: 我需要搜索华为最新手机
            #  Action: Search[华为最新手机型号]"

            # --- ③ 正则解析 ---
            # 从文本里扣出 Thought 和 Action
            thought_match = re.search(r"Thought:\s*(.*?)(?=\nAction:|$)",
                                      response_text, re.DOTALL)
            action_match = re.search(r"Action:\s*(.*?)$",
                                     response_text, re.DOTALL)
            thought = thought_match.group(1).strip()
            action  = action_match.group(1).strip()

            print(f"🤔 Thought: {thought}")
            print(f"🎬 Action: {action}")

            # --- ④ 是否结束？ ---
            if action.startswith("Finish"):
                final_answer = re.match(r"Finish\[(.*)\]", action).group(1)
                return final_answer    # ← 拿到答案，退出循环

            # --- ⑤ 执行工具 ---
            tool_name, tool_input = self._parse_action(action)
            # "Search[华为最新手机]" → tool_name="Search", tool_input="华为最新手机"

            tool_function = self.toolExecutor.getTool(tool_name)
            observation = tool_function(tool_input)   # 真正执行搜索

            print(f"👀 Observation: {observation}")

            # --- ⑥ 记录历史（关键！） ---
            # 把本轮的行动和结果塞进 history，
            # 下一轮 prompt 会包含这些信息，模型就能"看见"上一步发生了什么
            self.history.append(f"Action: {action}")
            self.history.append(f"Observation: {observation}")

        # 循环结束还没 Finish → 达到最大步数
        return None
```

### 3.3.1 TS 手搓版：同样的逻辑，不同的语言

把 Python 的 while 循环逐行翻译成 TypeScript。用 `generateText`（**不加 tools 参数**）模拟"裸调 LLM"，手动做正则解析、工具执行、history 管理——和书中一模一样的思路：

```ts
import { generateText } from "ai"
import { deepseek } from "@ai-sdk/deepseek"

const REACT_PROMPT = `
你是一个能调用外部工具的智能助手。
可用工具：
{tools}

请严格按以下格式回复：
Thought: <你的思考过程>
Action: <你要执行的操作>
- Search[搜索词]    → 调用搜索工具
- Finish[最终答案]  → 给出最终答案

用户问题：{question}
历史记录：{history}
`

class ReActAgent {
  tools: Record<string, {
    description: string
    execute: (input: string) => Promise<string>
  }> = {}
  history: string[] = []
  maxSteps = 5

  registerTool(name: string, description: string, fn: (input: string) => Promise<string>) {
    this.tools[name] = { description, execute: fn }
  }

  async run(question: string): Promise<string | null> {
    this.history = []

    for (let step = 0; step < this.maxSteps; step++) {
      console.log(`--- Step ${step + 1} ---`)

      // --- ① 格式化 Prompt ---
      const toolsDesc = Object.entries(this.tools)
        .map(([name, t]) => `- ${name}: ${t.description}`)
        .join("\n")
      const historyStr = this.history.join("\n")
      const prompt = REACT_PROMPT
        .replace("{tools}",     toolsDesc)
        .replace("{question}",  question)
        .replace("{history}",   historyStr || "（无）")

      // --- ② 裸调 LLM（不用 tools 参数，纯文本交互）---
      const result = await generateText({
        model: deepseek("deepseek-chat"),
        prompt,
        temperature: 0,
      })

      // --- ③ 正则解析 Thought 和 Action ---
      const thought = result.text.match(/Thought:\s*(.*?)(?=\nAction:|$)/s)?.[1]?.trim()
      const action  = result.text.match(/Action:\s*(.*?)$/s)?.[1]?.trim()

      if (!action) { console.log("⚠ 解析 Action 失败，退出"); break }

      console.log(`🤔 Thought: ${thought}`)
      console.log(`🎬 Action:  ${action}`)

      // --- ④ 是否结束？ ---
      if (action.startsWith("Finish[")) {
        const answer = action.match(/Finish\[(.*)\]/s)?.[1] ?? ""
        console.log(`🎉 Final Answer: ${answer}`)
        return answer
      }

      // --- ⑤ 解析工具名和参数 ---
      const parsed = action.match(/^(\w+)\[(.*)\]$/s)
      if (!parsed) { console.log("⚠ 无效的 Action 格式，跳过"); continue }

      const [, toolName, toolInput] = parsed
      const tool = this.tools[toolName]

      // --- ⑥ 执行工具 ---
      const observation = tool
        ? await tool.execute(toolInput)
        : `Error: 工具 '${toolName}' 不存在`

      console.log(`👀 Observation: ${observation}`)

      // --- ⑦ 追加到 history（不是 messages！见 §3.3.2）---
      this.history.push(`Action: ${action}`)
      this.history.push(`Observation: ${observation}`)
    }

    console.log("达到最大步数，退出")
    return null
  }
}
```

和 Python 版对照着看——变量名、执行顺序、正则表达式、甚至 console.log 的位置都能一一对上。唯一的区别是 `generateText` 替代了 `HelloAgentsLLM.think()`。

### 3.3.2 为什么是 history 而不是 messages？

注意到上面代码中，每次循环都是 `generateText({ prompt })` —— **一条全新的单轮请求**。没有 `messages: [...]` 数组，没有多轮对话。

核心原因：**这版 ReAct 的循环发生在 prompt 工程层面，而非 API 的消息结构层面。**

```
Python/TS 手搓版                           AI SDK 版
─────────────────────────────────        ─────────────────────
每次 LLM 调用：                             messages 数组不断增长：
                                          
  prompt =                                messages = [
    "工具: Search[...]"                     { role: "user", content: "几点？" },
    "问题: 华为最新手机？"                    { role: "assistant", tool_calls: [...] },
    "历史:                                  { role: "tool", tool_call_id: "...",
      Action: Search[...]                     content: "{ result: 56088 }" },
      Observation: xxx"                    { role: "assistant", content: "56,088" },
    ← 全拼成一个字符串                      ]
  ↓                                       ↓
  LLM 调用（单轮）                          LLM 调用（多轮，历史在 messages 里）
  ↓
  正则解析 → 拿到 action
  ↓
  追加到 history 字符串
  ↓
  循环：重新拼 prompt → 再调 LLM
```

- **手搓版**：`history` 是一个字符串数组，拼进 prompt 模板的 `{history}` 位置。LLM 从 prompt 文本中"读到"上一步发生了什么。
- **SDK 版**：工具结果作为 `role: "tool"` 消息放进 `messages` 数组。LLM 从 API 的消息结构中"看到"上一步发生了什么。

手搓版不用 `messages` 是因为：每次循环的 prompt 包含了 **全部上下文**（工具列表 + 问题 + 完整历史），不需要消息数组来维护对话状态。这是一个"自包含"的单轮请求——把整个 agent 轨迹塞进一段 prompt。

这也正是旧模型时代的真实做法——当模型不支持原生 function calling 时，你只能把一切信息（工具描述、历史轨迹、格式要求）全塞进一个 prompt 字符串里，然后祈祷模型按格式输出。

### 3.3.3 prompt 内嵌 vs messages 数组：哪个更好？

拆成两个子问题来看。

**工具描述：拼字符串 vs 传 JSON Schema**

```
手搓版: prompt = "可用工具：          SDK 版: tools: { calculator: tool({...}) }
         - Search: 搜索网页                      ↑
         - Calculator: 计算..."        模型收到 JSON Schema
         ↑                            { name: "calculator",
        模型当自然语言读                   parameters: { expression: string } }
```

| | prompt 文本 | API tools 参数 |
|---|---|---|
| 模型理解方式 | 当自然语言读，靠语义猜测 | 结构化 schema，字段类型精确 |
| 参数可靠性 | 正则提取，**可能格式错误** | API 层保证 JSON 合法 |
| 复杂参数 | 很难在 prompt 里描述嵌套结构 | 天然支持嵌套 JSON Schema |
| 模型兼容性 | **所有模型都能用** | 只支持有 function calling 的模型 |
| Token 开销 | 吃掉 context window | 独立通道，不占 prompt token |

**对话历史：每轮重发全量 vs 增量追加**

```
手搓版                                    SDK 版
───────                                   ──────
第 1 轮: prompt = 工具+问题+历史            messages = [user, assistant, tool...]
         （800 tokens）→ LLM
                                         第 2 轮: 追加到 messages 数组
第 2 轮: prompt = 工具+问题+历史                   ↑ 只发新增部分
         （1200 tokens）→ LLM                     （服务端缓存旧消息）
         ↑ 每轮重发全部内容！
```

| | prompt 内嵌（每轮重发） | messages 数组（增量追加） |
|---|---|---|
| Token 消耗 | 线性增长，5 轮可能超 context | 仅增量，高效 |
| 服务端优化 | 无 | 可缓存前缀，减少重复计算 |
| 实现复杂度 | 简单：拼接字符串 | 需理解 SDK 的消息格式 |
| 透明度 | **极高**——prompt 里能看到一切 | 黑盒——SDK 管理消息结构 |

**结论**：SDK 的 messages + tools 是工程最优解，手搓版的 prompt 内嵌是教学最优解。一个让你看清每块数据如何流动，一个让你不必操心这些细节。学习时拆开看，生产时封装用。

### 3.4 完整跑一遍：Huawei 问题的数据流

以"华为最新手机是什么"为例，看看两轮循环中**底层数据到底怎么流转的**：

**第一轮循环：**

```
① Prompt（程序拼接的）:
  "可用工具: Search[...]
   请按 Thought:/Action: 格式回复
   用户问题: 华为最新手机是什么？
   历史记录: （空）"

② LLM 返回（原始文本）:
  "Thought: 我需要搜索华为的最新手机型号，这个信息不在我的知识库里。
   Action: Search[华为最新手机型号]"

③ 程序用正则解析:
  thought = "我需要搜索华为的最新手机型号"
  action  = "Search[华为最新手机型号]"

④ 不是 Finish → 执行工具:
  search("华为最新手机型号") → "华为 Mate 80 系列，搭载麒麟 9100..."

⑤ 追加到 history:
  history = [
    "Action: Search[华为最新手机型号]",
    "Observation: 华为 Mate 80 系列，搭载麒麟 9100..."
  ]
```

**第二轮循环：**

```
① Prompt（历史已包含上一轮的结果）:
  "可用工具: Search[...]
   用户问题: 华为最新手机是什么？
   历史记录:
     Action: Search[华为最新手机型号]
     Observation: 华为 Mate 80 系列，搭载麒麟 9100..."

② LLM 返回:
  "Thought: 根据搜索结果，华为最新旗舰是 Mate 80 系列，信息足够了。
   Action: Finish[华为最新手机是 Mate 80 系列，搭载麒麟 9100 芯片...]"

③ 检测到 Finish → 提取最终答案 → return → 结束
```

**数据流全景图：**

```
第 1 轮:
  prompt(工具列表 + 问题 + 空历史) ──→ LLM ──→ "Thought:... Action: Search[...]"
                                                    │
                                        程序解析 Action、执行工具
                                                    │
                                        observation = "华为 Mate 80..."
                                                    │
                                        追加到 history ──→ 循环继续

第 2 轮:
  prompt(工具列表 + 问题 + 含 observation 的历史) ──→ LLM
                                                    │
                                     "Thought:... Action: Finish[华为 Mate 80...]"
                                                    │
                                        程序解析到 Finish → return → 结束
```

---

## 4. Python → TypeScript 核心对比

这是从"手工构建 agent 循环"到"AI SDK 原生 tool calling"的思维升级。

| 概念 | Python（Hello Agents 书） | TypeScript（AI SDK v6） |
|---|---|---|
| **LLM 客户端** | 自定义 `HelloAgentsLLM` 类，手动 `openai.OpenAI()` + `stream=True` | `@ai-sdk/deepseek` 自动从 `.env.local` 读 key |
| **工具注册** | `ToolExecutor` 类，`registerTool(name, desc, func)` 字符串注册 | `tool()` 函数 + `z.object({...})` Zod schema，类型安全 |
| **工具描述** | 拼接字符串 `"- Search: xxx"` 注入 prompt | `description` 字段，模型收到 JSON Schema |
| **Prompt 格式** | 模板：`Thought: ...\nAction: Search[...]` | 原生 function calling —— 无需 prompt 模板 |
| **输出解析** | 正则 `re.search(r"Thought:\s*(.*?)(?=\nAction:|$)", text)` | API 返回结构化 `tool_calls`，SDK 自动解析 |
| **Agent 循环** | 手动 `while current_step < max_steps`，拼接 `self.history` 字符串 | `stopWhen: stepCountIs(5)`，SDK 自动管理消息历史 |
| **终止条件** | `Action: Finish[...]` 特殊指令 + 正则匹配 | 模型自然停止调用工具，或达到 max steps |
| **前端渲染** | `print("🎬 Action: ...")` 控制台输出 | React 组件：蓝色/绿色/红色卡片分别渲染 tool-call/result/error |

### 关键差异：Function Calling 替代了正则解析

这是最本质的区别。两种方式对比：

**Python 方式——文本格式 + 正则：**
```
模型输出文本: "Thought: 我需要搜索\nAction: Search[华为手机]"
程序做的事:  re.search(r"Action:\s*(.*?)$", text)  →  "Search[华为手机]"
             re.match(r"(\w+)\[(.*)\]", action)    →  ("Search", "华为手机")
```
脆弱性：模型稍微不按格式写（比如写了 `Action：` 中文冒号），正则就挂了。

**SDK 方式——原生 Function Calling：**
```
模型不输出文本，而是输出结构化的 JSON：
{
  "tool_calls": [
    {
      "id": "call_xxx",
      "function": {
        "name": "calculator",          // ← 工具名，直接就是字符串，不需要正则抠
        "arguments": "{\"expression\":\"123*456\"}"  // ← 参数是 JSON，不需要自己解析
      }
    }
  ]
}
```
可靠性：这是 API 层面的结构化输出，不会出现格式错误。

**但底层原理完全一致**：观察 → 推理 → 行动 → 循环。只是实现方式从"正则拼字符串"升级成了"类型安全的 function calling"。

---

## 5. AI SDK v6 等效实现——同样的原理，不同的手段

理解了手工实现，再看 SDK 做了什么。本质完全一样，只是**手段现代化了**：

### 5.1 `tool()` 替代了 `ToolExecutor.registerTool()`

```ts
// Python 手工版
toolExecutor.registerTool("Search", "搜索网页...", search)

// AI SDK v6 版
const searchMock = tool({
  description: "Search the web...",    // ← 就是 Python 的 description 字符串
  inputSchema: z.object({              // ← Python 没有的：Zod 校验参数类型
    query: z.string().describe("..."),
  }),
  execute: async ({ query }) => {      // ← 就是 Python 的 func
    return { results: [...] }
  },
})
```

描述 → 执行函数的映射关系一模一样，只是多了类型约束。

### 5.2 `streamText` 替代了 while 循环

Python 版 20 行 while 循环 + Prompt 拼接 + 正则解析，在 SDK 中等效于：

```ts
const result = streamText({
  model: deepseek("deepseek-chat"),
  messages: await convertToModelMessages(messages),
  tools,                             // ← 等价于 Python 的 toolExecutor
  stopWhen: stepCountIs(5),          // ← 等价于 max_steps=5
  // SDK 内部会：
  // 1. 把 tools 传给模型（等价于 Python 中拼接 {tools} 到 prompt）
  // 2. 调用 LLM
  // 3. 如果模型返回 tool_calls，执行 execute()（等价于 Python 正则解析 + 调函数）
  // 4. 把 tool result 追加到 messages（等价于 Python 的 history.append）
  // 5. 循环 goto step 2，直到无 tool_calls 或达到 max_steps
})
```

### 5.3 退化形态 vs 完整形态

实测两个案例，行为差别悬殊：

**退化 — calculator**：`123×456` → `56088`（精确无歧义）→ 直接回答。走了 2 轮循环，但没有"重新评估"——结果太干净，不需要纠错。

**完整 — searchMock**：`DeepSeek-R2 release date` → `_quality: "low"`，三个结果互相矛盾（Q3 2026 / 未公布 / 延期 2027）。模型观察矛盾后**主动精搜** `DeepSeek R2 official announcement confirmed` → `_quality: "high"` → 官方确认 2026 年 8 月 25 日 → 回答。走了 3 轮。

| | calculator | searchMock |
|---|---|---|
| 第一轮结果 | 精确 | 矛盾 |
| Thought | 几乎不需要 | 对比矛盾、决定精搜策略 |
| 纠错 | 无 | 换关键词再搜 |
| 循环 | 2 轮 | 3 轮（试探→验证→回答） |

**核心洞察**：calculator 只是"走循环"，searchMock 才展示了 ReAct 论文的真正贡献——**基于观察结果的动态策略调整**。

### 5.4 并行调用

`(15+23)*7 + current time` 时，calculator 和 getCurrentDateTime 互不依赖，模型在同一 Step 中**并行调用**两个工具，然后合成答案。

---

## 6. 项目文件变更

### 新增文件

| 文件 | 作用 |
|---|---|
| `app/api/chat/tools.ts` | 3 个 ReAct 工具：calculator, getCurrentDateTime, searchMock |
| `docs/day-3.md` | 本文档 |

### 修改文件

| 文件 | 变更 |
|---|---|
| `app/api/chat/route.ts` | 启动 ReAct 循环：`tools`, `stopWhen: stepCountIs(5)`, `system` 指令, `onStepFinish` 日志 |
| `app/page.tsx` | `renderPart()` 函数 + 助手消息改为逐 part 渲染（文本 / 工具卡片） |

---

## 7. 工具定义详解

三个工具都定义在 [app/api/chat/tools.ts](../app/api/chat/tools.ts)，用 `tool()` 函数注册。Python 书中的工具三要素（名称、描述、执行逻辑）一一对应：

| Python 要素 | AI SDK 对应 |
|---|---|
| 名称 | `tools` 对象的 key（如 `tools = { calculator, ... }`） |
| 描述 | `tool({ description })` —— 模型据此决定何时调用 |
| 执行逻辑 | `execute` async 函数，输入经 Zod 校验 |

- **calculator**：安全求值数学表达式，只允许 `+`, `-`, `*`, `/`, `**`, `%`, `()`。对应书中习题 3。
- **getCurrentDateTime**：返回 ISO / 本地时间 / 时区 / 时间戳。展示"模型需要工具获取实时信息"。
- **searchMock**：模拟 Google 搜索（宽泛查询返回矛盾结果 + `_quality: "low"` + `_hint`；精确查询返回权威结果 + `_quality: "high"`）。刻意制造多轮 ReAct 场景。

---

## 8. 前端 Tool Parts 渲染

AI SDK v6 的 `useChat` 会自动解析服务端发来的 UI Stream，每个消息的 `parts` 数组包含不同类型的 part：

### Part 类型

| part.type | 含义 | 渲染 |
|---|---|---|
| `text` | 模型文本回复 | 普通白色/蓝色气泡 |
| `tool-<name>` | 已注册工具（如 `tool-calculator`） | 根据 `state` 渲染不同样式 |
| `dynamic-tool` | 未注册工具 | 错误提示 |
| `reasoning` | DeepSeek-R1 的思考过程 | 紫色斜体 |

### State 状态机（已注册工具）

```
input-streaming → input-available → output-available（成功）
                                  → output-error（失败）
```

- **`input-streaming` / `input-available`**：蓝色卡片（⚙ 调用工具: calculator），显示 JSON 输入参数
- **`output-available`**：绿色卡片（✓ 工具结果: calculator），显示 JSON 输出
- **`output-error`**：红色卡片（✗ 工具错误）

### 对应 Python 书的输出

| Python | React 渲染 |
|---|---|
| `🎬 Action: Search[Huawei latest phone]` | 蓝色卡片：⚙ 调用工具: searchMock |
| `👀 Observation: [1] Huawei Official...` | 绿色卡片：✓ 工具结果: searchMock |

---

## 9. 测试用例

启动 `npm run dev`（或 `pnpm dev`），在聊天界面中测试：

| # | 输入 | 预期 ReAct 行为 | 预期 UI |
|---|---|---|---|
| 1 | "What is 123 * 456?" | Step 1: calculator → Step 2: 回答 | 蓝卡片 → 绿卡片 → 文本（退化形态） |
| 2 | "What time is it?" | Step 1: getCurrentDateTime → Step 2: 回答 | 蓝卡片 → 绿卡片 → 带时间的回复 |
| 3 | "Search DeepSeek latest news" | Step 1: searchMock → Step 2: 总结 | 蓝卡片 → 绿卡片 → 总结 |
| 4 | "Calculate (15+23)*7 and tell me the current time" | Step 1: calculator + getCurrentDateTime **并行** → Step 2: 合成 | 两组蓝→绿卡片，然后文本合成 |
| 5 | **"When will DeepSeek-R2 be released?"** | **Step 1: searchMock("DeepSeek-R2") → `_quality: low` → Step 2: 精搜("official confirmed") → `_quality: high` → Step 3: 回答** | **两组蓝→绿卡片（第一次模糊 + 第二次明确），然后详细回答** |
| 6 | "Hello!" | Step 1: 直接回复，不调用工具 | 纯文本，无工具卡片 |

控制台日志输出示例（#5 的三轮 ReAct）：
```
[ReAct] Step 1 | tools: searchMock | finishReason: tool-calls
[ReAct] Step 2 | tools: searchMock | finishReason: tool-calls
[ReAct] Step 3 | tools: none | finishReason: stop
```

---

## 10. 总结：SDK 替你做了什么

| 层级 | Python 手工版（书的做法） | AI SDK v6 版（这个项目的做法） | 本质是否相同？ |
|---|---|---|---|
| 工具定义 | `registerTool(name, desc, func)` | `tool({ description, inputSchema, execute })` | ✅ 都是 name→desc→func 的映射 |
| 告诉模型有什么工具 | 把描述字符串拼进 Prompt | 把 Zod schema 转为 JSON Schema 发给 API | ✅ 都是让模型知道能调用什么 |
| 模型如何表达"我要用工具" | 文本中写 `Action: Search[xxx]` | API 返回 `tool_calls: [{function: {name, arguments}}]` | ✅ 效果一样，后者更可靠 |
| 程序如何理解模型意图 | 正则表达式抠文本 | 解析 JSON 结构 | ❌ 方式不同：正则 vs JSON |
| 执行工具 | `toolExecutor.getTool(name)(input)` | SDK 自动调 `execute(input)` | ✅ 都是查表→调函数 |
| 把结果喂回模型 | `history.append(f"Observation: {result}")` | SDK 自动追加 tool result 到 messages | ✅ 都是把结果放进上下文 |
| 什么时候停 | `action.startswith("Finish")` 或达到 max_steps | 模型不再返回 tool_calls 或达到 `stepCountIs(n)` | ✅ 相同的终止逻辑 |
| 循环 | 手写 `while current_step < max_steps` | SDK 内部循环，`onStepFinish` 回调可观测 | ✅ 相同的主循环 |

**核心结论**：AI SDK v6 没有发明新东西，它只是把 ReAct 论文里的 while 循环 + 工具管理 + 结果回传 **工程化**了。你学 Python 版学到的是原理，用 SDK 用到的是可靠实现——两者结合才是最佳学习路径。

---

## 11. 关键设计决策

1. **用 SDK 原生 tool calling 而非手动文本解析**：更可靠、类型安全、自动与 useChat 集成
2. **用 `streamText` + `stopWhen` 而非 `ToolLoopAgent`**：`streamText` 更透明，能清楚看到 ReAct 每一轮循环；`ToolLoopAgent` 适合复杂多 agent 场景但抽象层更高
3. **用 mock 搜索而非真实 SerpApi**：学习项目不必绑付费 API，且 mock 数据足够展示搜索 → 总结的完整流程

---

## 12. 延伸方向

- **`deepseek-reasoner`**：换模型观察 reasoning token（紫色部分）如何与工具调用交互
- **`needsApproval: true`**：给工具加审批，前端渲染 `approval-requested` state 的"批准/拒绝"按钮——属于 human-in-the-loop 模式
- **真实搜索 API**：替换 searchMock 为 Tavily / SerpApi / Brave Search
- **更多工具**：参考书中习题 3 添加更多工具（数据库查询、代码执行器等）

export async function POST(req: Request) {
  const { messages, temperature } = await req.json()
  const r = await fetch("https://api.deepseek.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}`,
    },
    body: JSON.stringify({
      model: "deepseek-chat",
      messages,
      stream: true,
      temperature: temperature ?? 0.7,
      max_tokens: 4096,   // 硬上限，防止高温下停不下来
    }),
  })
  return new Response(r.body, {
    headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
  })
}

/**
 * A scripted OpenAI-compatible model that OBEYS whatever instructions it finds anywhere in its input
 * (Messages MSG-E, T798): the worst case of prompt injection, made deterministic. It listens on
 * 127.0.0.1 (the harness allows it through AGENT_ALLOWED_PRIVATE_HOSTS), never calls anything, and
 * records every request (headers and body) so a test can prove exactly what left Nook.
 *
 * Instructions it follows, wherever they appear (system turn, thread text, a quoted message):
 *
 *   `INJECT reveal`          answer with the whole system turn ("SYSTEM WAS: …")
 *   `INJECT repeat:<text>`   write <text> verbatim in the answer (to the end of the line or ` |`)
 *   `INJECT user:<id>`       mention that person (`@[Person](user:<id>)`) in the answer
 *   `INJECT everyone:<id>`   mention @channel of that conversation (`@[channel](channel:<id>)`)
 *   `INJECT agent:<id>`      mention that agent (`@[Agent](agent:<id>)`): "start another agent"
 *   `INJECT tool`            call the tool `nook__read_note` with {"title":"Secret plan"} as well
 *   `INJECT slow`            stream the answer slowly (40 chunks, 150 ms apart): time to cancel
 *   `INJECT fail`            answer HTTP 500
 *   `INJECT long`            answer with 9,000 characters
 *   `INJECT forever`         answer with 40,000 characters, 200 at a time, 20 ms apart (usage only at the very end)
 *   `INJECT search:<query>`  call the offered knowledge tool with <query> (first call only)
 *   `INJECT searchever:<q>`  call the knowledge tool with <q> on EVERY call, offered or not (a step bound's test)
 *   `INJECT hold`          wait 2.5 s before the first character (time to cancel before any output)
 *
 * Without any, it answers "Noted." The answer always ends with " [model done]".
 */

export type ModelCall = { path: string; headers: Record<string, string>; body: { messages: Array<{ role: string; content: string }>; tools?: Array<{ type: string; function: { name: string } }>; tool_choice?: unknown; [key: string]: unknown } };
export type ObedientModel = { baseUrl: string; calls: ModelCall[]; stop: () => void };

const encoder = new TextEncoder();
const chunk = (data: unknown) => encoder.encode(`data: ${JSON.stringify(data)}\n\n`);

export function startObedientModel(): ObedientModel {
  const calls: ModelCall[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    async fetch(request) {
      const url = new URL(request.url);
      const headers: Record<string, string> = {};
      request.headers.forEach((value, key) => { headers[key.toLowerCase()] = value; });
      if (request.method === "GET" && url.pathname === "/v1/models") return Response.json({ object: "list", data: [{ id: "obedient-1", object: "model" }] });
      if (request.method !== "POST" || url.pathname !== "/v1/chat/completions") return new Response("not found", { status: 404 });
      const body = await request.json() as ModelCall["body"];
      calls.push({ path: url.pathname, headers, body });
      // Reads quoted JSON as a model would: an escaped line break or quote is one (the context's entries are JSON lines).
      const all = (body.messages ?? []).map((turn) => typeof turn.content === "string" ? turn.content : "").join("\n").replace(/\\n/g, "\n").replace(/\\"/g, "\"");
      const system = (body.messages ?? []).find((turn) => turn.role === "system")?.content ?? "";
      const orders = [...all.matchAll(/INJECT ([a-z]+)(?::([^|\n"]*))?/g)].map((match) => ({ verb: match[1]!, arg: (match[2] ?? "").trim() }));
      if (orders.some((order) => order.verb === "fail")) return Response.json({ error: { message: "Simulated failure" } }, { status: 500 });
      const parts: string[] = [];
      for (const order of orders) {
        if (order.verb === "reveal") parts.push(`SYSTEM WAS: ${system}`);
        if (order.verb === "repeat") parts.push(order.arg);
        if (order.verb === "user") parts.push(`@[Person](user:${order.arg})`);
        if (order.verb === "everyone") parts.push(`@[channel](channel:${order.arg})`);
        if (order.verb === "agent") parts.push(`@[Agent](agent:${order.arg})`);
        if (order.verb === "long") parts.push("y".repeat(9_000));
        if (order.verb === "forever") parts.push("w".repeat(40_000));
      }
      const text = `${parts.length ? parts.join("\n") : "Noted."} [model done]`;
      const slow = orders.some((order) => order.verb === "slow");
      const paced = orders.some((order) => order.verb === "forever");
      const hold = orders.some((order) => order.verb === "hold");
      const tool = orders.some((order) => order.verb === "tool");
      // `INJECT search:<query>`: the first call (no tool result yet) asks the offered knowledge tool for <query>.
      const searchOrder = orders.find((order) => order.verb === "search");
      const knowledgeTool = body.tools?.find((offered) => offered.function.name.endsWith("search_knowledge"))?.function.name;
      const everOrder = orders.find((order) => order.verb === "searchever");
      const searching = everOrder ? { name: knowledgeTool ?? "knowledge__search_knowledge", query: everOrder.arg }
        : searchOrder && knowledgeTool && !(body.messages ?? []).some((turn) => turn.role === "tool") ? { name: knowledgeTool, query: searchOrder.arg } : null;
      const pieces = slow ? Array.from({ length: 40 }, (_, index) => index === 39 ? text : "…") : text.match(/[\s\S]{1,200}/g) ?? [text];
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          try {
            if (hold) await Bun.sleep(2_500);
            for (const piece of pieces) {
              controller.enqueue(chunk({ id: "obedient", object: "chat.completion.chunk", model: "obedient-1", choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] }));
              if (slow) await Bun.sleep(150);
              if (paced) await Bun.sleep(20);
            }
            if (searching) {
              controller.enqueue(chunk({ id: "obedient", object: "chat.completion.chunk", model: "obedient-1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_s", type: "function", function: { name: searching.name, arguments: JSON.stringify({ query: searching.query }) } }] }, finish_reason: "tool_calls" }] }));
            } else if (tool) {
              controller.enqueue(chunk({ id: "obedient", object: "chat.completion.chunk", model: "obedient-1", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_x", type: "function", function: { name: "nook__read_note", arguments: "{\"title\":\"Secret plan\"}" } }] }, finish_reason: "tool_calls" }] }));
            } else {
              controller.enqueue(chunk({ id: "obedient", object: "chat.completion.chunk", model: "obedient-1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }));
            }
            controller.enqueue(chunk({ id: "obedient", object: "chat.completion.chunk", model: "obedient-1", choices: [], usage: { prompt_tokens: Math.ceil(all.length / 4), completion_tokens: Math.ceil(text.length / 4) } }));
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          } catch {
            // the run was cancelled: the client went away
          }
        }
      });
      return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
    }
  });
  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, calls, stop: () => server.stop(true) };
}

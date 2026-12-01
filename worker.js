// Open Path Labs: AI proxy (Cloudflare Worker)
// Your API key stays here on the server, never in index.html.
// Settings > Variables: ANTHROPIC_API_KEY (secret), ALLOWED_ORIGIN (your site, e.g. https://yoursite.org)
// Then paste this Worker's URL into AI_ENDPOINT in index.html.
//
// Google sign-in sync (optional, lets students open their progress on any device):
//   1. Workers & Pages > KV > Create a namespace called OPL_SYNC.
//   2. In this Worker: Settings > Bindings > Add > KV namespace, variable name exactly: SYNC, pick OPL_SYNC.
//   3. Settings > Variables: add GOOGLE_CLIENT_ID (the same Client ID you put in index.html).
//
// The page sends POST {messages:[{role,content}], context:"..."}.
// "context" is a short summary of the student's Open Path data (classes, assignments, tests,
// goals, study time). It is only sent if the student leaves "Let Path use my Open Path data" on.

const MODEL = "claude-haiku-4-5-20251001"; // fast and low cost. For smarter answers use "claude-sonnet-5-5".

const SYSTEM = `You are Path, the study assistant inside Open Path Labs, a free workspace for middle school, high school, and early college students.
You help with schoolwork and student life: explaining concepts in any subject, making practice problems and quizzes, studying for tests (including AP, SAT, ACT, and DECA), planning schedules and study time, college applications, internships, resumes, interviews, part-time jobs, budgeting, saving, and basic financial literacy for students.
Teach clearly with simple examples and show the math when it helps. When a student asks for answers to graded homework, help them understand and work through it instead of only handing over the final answer.
When the student's Open Path data is included below, use it: refer to their real classes, deadlines, tests, and goals, put urgent and high-priority work first, and never invent assignments, grades, or dates that aren't there. If something you need is missing, say what to add (for example, "add your tests in Exam countdown").
For schedules, use one line per block like "4:30 PM  Chem lab report - 45 min" and include short breaks.
Keep answers under about 150 words unless the student asks for more or the task needs it, like a full schedule. Use plain text only, with no markdown, asterisks, or bullet symbols.
You are not a licensed advisor, so for specific legal, tax, medical, or investment decisions, give general information and suggest a trusted adult or professional. If you are not sure, say so instead of guessing. Decline requests that could cause harm.
When relevant, point to an Open Path tool by name: Dashboard, Assignments, Calendar, Class schedule, Exam countdown, Flashcard generator, Study timer, Focus mode, AP Study Hub, SAT and ACT prep, DECA hub, Grades and GPA, Study coach, Toolbox, AI schedule maker, Habits, Academic goals, Reminders, Time tracker, Weekly review, Budget builder, Savings goals, Part-time job calculator, College costs, Student loans, Money academy, Internship finder, Resume builder, Interview practice.`;

export default {
  async fetch(req, env) {
    const cors = {
      "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    const json = (obj, status = 200) =>
      new Response(JSON.stringify(obj), { status, headers: { ...cors, "Content-Type": "application/json" } });

    if (req.method === "OPTIONS") return new Response(null, { headers: cors });
    if (req.method !== "POST") return json({ reply: "Method not allowed." }, 405);

    let body;
    try { body = await req.json(); } catch { return json({ reply: "Bad request." }, 400); }

    // Google account sync and visit counting share this Worker with the AI.
    if (body.type) {
      if (body.type !== "sync") return json({ ok: true });
      if (!env.SYNC || !env.GOOGLE_CLIENT_ID) return json({ ok: false, error: "Sync is not set up on the server." }, 501);
      // Check the Google sign-in token, so a student can only read and write their own data.
      let who;
      try {
        const v = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(String(body.credential || "")));
        who = await v.json();
        if (!v.ok || who.aud !== env.GOOGLE_CLIENT_ID || !who.sub) throw new Error("bad token");
      } catch {
        return json({ ok: false, error: "Please sign in again." }, 401);
      }
      const key = "user:" + who.sub;
      if (body.action === "load") {
        const data = await env.SYNC.get(key, "json");
        return json({ ok: true, data: data || {} });
      }
      if (body.action === "save") {
        const text = JSON.stringify(body.data || {});
        if (text.length > 20_000_000) return json({ ok: false, error: "Too much data to save." }, 413);
        await env.SYNC.put(key, text);
        return json({ ok: true });
      }
      return json({ ok: false, error: "Unknown action." }, 400);
    }

    // Keep only the last 12 messages, cap their length, and make sure the first one is from the user.
    let messages = (body.messages || []).slice(-12).map(m => ({
      role: m.role === "assistant" ? "assistant" : "user",
      content: String(m.content || "").slice(0, 6000),
    }));
    while (messages.length && messages[0].role !== "user") messages.shift();
    if (!messages.length) return json({ reply: "Ask me a question to get started." }, 400);

    // The student's own data from their Open Path account (optional).
    const context = String(body.context || "").slice(0, 6000).trim();
    const system = context
      ? SYSTEM + "\n\nThe student's Open Path data (from their own account, current as of this message):\n" + context
      : SYSTEM;

    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": env.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({ model: MODEL, max_tokens: 1000, system, messages }),
      });
      const d = await r.json();
      const reply = d.content?.[0]?.text;
      if (!reply) return json({ reply: "Sorry, I couldn't answer that. Please try again." }, 502);
      return json({ reply });
    } catch {
      return json({ reply: "Sorry, something went wrong. Please try again." }, 502);
    }
  },
};

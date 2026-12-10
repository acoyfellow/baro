import { DurableObject } from "cloudflare:workers";
import { createBaro, type PressureSnapshot } from "../src/index";

interface Env {
  BARO: DurableObjectNamespace<BaroDO>;
}

const STATE_KEY = "baro:pressure";
const LOG_KEY = "baro:log";

type LogEntry = {
  at: string;
  pressure: number;
  tier: string;
  throttle: string;
  snippet: string;
};

export class BaroDO extends DurableObject<Env> {
  private readonly baro = createBaro({ halfLifeMs: 60_000 });
  private loaded = false;

  private ensureLoaded(): void {
    if (this.loaded) return;
    const saved = this.ctx.storage.kv.get<PressureSnapshot>(STATE_KEY);
    if (saved) this.baro.restore(saved);
    this.loaded = true;
  }

  private saveState(): void {
    this.ctx.storage.kv.put(STATE_KEY, this.baro.snapshot());
  }

  private getLog(): LogEntry[] {
    return this.ctx.storage.kv.get<LogEntry[]>(LOG_KEY) ?? [];
  }

  private pushLog(entry: LogEntry): LogEntry[] {
    const next = [entry, ...this.getLog()].slice(0, 14);
    this.ctx.storage.kv.put(LOG_KEY, next);
    return next;
  }

  async state(): Promise<{ pressure: number; snapshot: PressureSnapshot; history: LogEntry[] }> {
    this.ensureLoaded();
    return { pressure: this.baro.pressure(), snapshot: this.baro.snapshot(), history: this.getLog() };
  }

  async alert(payload: unknown): Promise<{ accepted: boolean; pressure: number; snapshot: PressureSnapshot }> {
    this.ensureLoaded();
    const res = this.baro.alert(payload);
    this.saveState();
    return { ...res, snapshot: this.baro.snapshot() };
  }

  async route(body: { prompt?: string; toolCount?: number; retryCount?: number; background?: boolean; record?: boolean }) {
    this.ensureLoaded();
    const decision = this.baro.route({
      prompt: String(body.prompt ?? ""),
      toolCount: Number(body.toolCount ?? 0),
      retryCount: Number(body.retryCount ?? 0),
      background: Boolean(body.background),
    });
    const history = body.record
      ? this.pushLog({
          at: new Date().toISOString().slice(11, 19),
          pressure: decision.pressure,
          tier: decision.tier,
          throttle: decision.throttle,
          snippet: String(body.prompt ?? "").slice(0, 44),
        })
      : this.getLog();
    return { ...decision, history };
  }
}

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>baro — backpressure neural router</title>
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=Google+Sans+Code:wght@400;600&family=Google+Sans+Flex:wght@400;500;600;700&display=swap" rel="stylesheet" />
<style>
  :root {
    --bg: #ffffff;
    --surface: #f4f4f2;
    --fg: #18181b;
    --mut: #52525b;
    --line: #e4e4e7;
    --accent: #F38020;
    --ok: #166534;
    --ok-bg: #dcfce7;
    --warn: #92400e;
    --warn-bg: #fef3c7;
    --bad: #991b1b;
    --bad-bg: #fee2e2;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--fg);
    font-family: "Google Sans Flex", system-ui, -apple-system, sans-serif;
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
  }
  code, pre, .mono { font-family: "Google Sans Code", ui-monospace, SFMono-Regular, Menlo, monospace; }
  main { max-width: 44rem; margin: 0 auto; padding: 2.25rem 1.25rem 4rem; }
  header { margin-bottom: 1.75rem; }
  .eyebrow { font-size: 0.78rem; color: var(--accent); font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
  h1 { font-size: clamp(1.6rem, 4vw, 2.1rem); margin: 0.25rem 0 0.5rem; letter-spacing: -0.025em; line-height: 1.15; }
  h2 { font-size: 1.05rem; margin: 2rem 0 0.65rem; letter-spacing: -0.015em; }
  p { margin: 0 0 0.85rem; color: var(--mut); }
  a { color: var(--fg); text-decoration-color: var(--accent); text-underline-offset: 3px; }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 1rem; margin-bottom: 0.9rem; }
  .row { display: flex; gap: 0.5rem; flex-wrap: wrap; align-items: center; }
  .between { justify-content: space-between; }
  button {
    font: inherit;
    font-size: 0.82rem;
    border: 1px solid var(--line);
    background: #fff;
    color: var(--fg);
    padding: 0.4rem 0.7rem;
    border-radius: 7px;
    cursor: pointer;
  }
  button:hover { border-color: var(--accent); }
  button.primary { background: var(--accent); color: #fff; border-color: var(--accent); font-weight: 600; }
  button.danger { border-color: #fca5a5; color: var(--bad); }
  textarea {
    width: 100%;
    min-height: 70px;
    font: 0.84rem "Google Sans Code", ui-monospace, monospace;
    padding: 0.6rem;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: #fff;
    color: var(--fg);
    resize: vertical;
  }
  label.ctl { display: flex; flex-direction: column; font-size: 0.78rem; color: var(--mut); gap: 0.2rem; min-width: 108px; flex: 1; }
  .bar-wrap { height: 9px; background: #e4e4e7; border-radius: 99px; overflow: hidden; margin-top: 0.45rem; }
  .bar { height: 100%; background: var(--accent); transition: width 0.2s ease; }
  .pill { display: inline-block; padding: 0.2rem 0.55rem; border-radius: 99px; font-size: 0.78rem; font-weight: 600; }
  .pill.allow { background: var(--ok-bg); color: var(--ok); }
  .pill.delay { background: var(--warn-bg); color: var(--warn); }
  .pill.shed { background: var(--bad-bg); color: var(--bad); }
  .pill.tier { background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; }
  .grid3 { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0.5rem; margin-top: 0.65rem; }
  .metric { background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 0.55rem 0.7rem; }
  .metric .k { font-size: 0.7rem; color: var(--mut); text-transform: uppercase; letter-spacing: 0.05em; }
  .metric .v { font-size: 1rem; font-weight: 600; margin-top: 0.15rem; }
  pre {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 9px;
    padding: 0.85rem;
    overflow-x: auto;
    font-size: 0.8rem;
    line-height: 1.5;
    margin: 0.5rem 0 1rem;
  }
  table { width: 100%; border-collapse: collapse; font-size: 0.84rem; margin: 0.5rem 0 1rem; }
  th, td { text-align: left; padding: 0.45rem 0.5rem; border-bottom: 1px solid var(--line); }
  th { font-size: 0.75rem; color: var(--mut); text-transform: uppercase; letter-spacing: 0.04em; }
  .log { font-size: 0.76rem; max-height: 150px; overflow: auto; background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 0.5rem; }
  .log div { padding: 0.18rem 0; border-bottom: 1px solid #f4f4f5; }
  .log div:last-child { border-bottom: 0; }
  footer { margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid var(--line); font-size: 0.8rem; color: var(--mut); }
</style>
</head>
<body>
<main>
  <header>
    <div class="eyebrow">baro · @acoyfellow/baro</div>
    <h1>Sub-millisecond model routing and throttling driven by backpressure.</h1>
    <p>A zero-dependency 6→6→4 handwired neural circuit paired with a Cloudflare Alerts webhook controller. Works in Workers, Durable Objects, Node, and Bun. <a href="https://github.com/acoyfellow/baro">Source on GitHub</a>.</p>
  </header>

  <h2>Live playground (backed by a SQLite Durable Object)</h2>
  <section class="card">
    <div class="row between">
      <strong>Alert pressure: <span class="mono" id="pVal">0.00</span></strong>
      <div class="row">
        <button onclick="fireAlert('billing_usage_alert')">+ Usage alert</button>
        <button onclick="fireAlert('http_alert_origin_error')">+ 5xx spike</button>
        <button class="danger" onclick="fireAlert('dos_attack_l7')">+ L7 DDoS</button>
        <button onclick="fireAlert('clear')">Clear</button>
      </div>
    </div>
    <div class="bar-wrap"><div class="bar" id="pBar" style="width:0%"></div></div>
  </section>

  <section class="card">
    <div class="row between" style="margin-bottom:0.45rem">
      <strong>Request</strong>
      <div class="row">
        <button onclick="preset('quick')">Quick Q</button>
        <button onclick="preset('code')">Refactor</button>
        <button onclick="preset('cron')">Bg cron</button>
        <button onclick="preset('loop')">Retry loop</button>
      </div>
    </div>
    <textarea id="prompt">Refactor site/worker/program.ts to integrate DurabilityAlarms + DurabilitySocket and verify with vitest.</textarea>
    <div class="row" style="margin-top:0.65rem">
      <label class="ctl">Tools: <span class="mono" id="tVal">4</span>
        <input id="tools" type="range" min="0" max="8" value="4" oninput="tVal.textContent=this.value; routeNow(false)" />
      </label>
      <label class="ctl">Retries: <span class="mono" id="rVal">0</span>
        <input id="retries" type="range" min="0" max="5" value="0" oninput="rVal.textContent=this.value; routeNow(false)" />
      </label>
      <label class="ctl" style="flex:0 0 auto; flex-direction:row; align-items:center; gap:0.4rem; margin-top:0.9rem">
        <input id="bg" type="checkbox" onchange="routeNow(false)" /> Background
      </label>
      <button class="primary" style="margin-top:0.7rem" onclick="routeNow(true)">Route</button>
    </div>
  </section>

  <section class="card">
    <div class="row between">
      <div class="row">
        <span class="pill tier mono" id="outTier">-</span>
        <span class="pill allow mono" id="outThrottle">-</span>
      </div>
      <span class="mono" style="font-size:0.78rem;color:var(--mut)" id="outLat">-</span>
    </div>
    <div class="grid3">
      <div class="metric"><div class="k">fast</div><div class="v mono" id="mFast">-</div></div>
      <div class="metric"><div class="k">balanced</div><div class="v mono" id="mBal">-</div></div>
      <div class="metric"><div class="k">reasoning</div><div class="v mono" id="mReas">-</div></div>
    </div>
  </section>

  <section class="card">
    <strong style="display:block;margin-bottom:0.4rem">Recent decisions (Durable Object KV)</strong>
    <div class="log mono" id="log"><div>Loading...</div></div>
  </section>

  <h2>Usage</h2>
  <pre><code>import { createBaro } from "@acoyfellow/baro";

const baro = createBaro({ halfLifeMs: 300_000 });

// In your Cloudflare Alerts webhook handler:
baro.alert(await request.json());

// Before calling an LLM:
const decision = baro.route({ prompt, toolCount: 4, retryCount: 0, background: false });
// -> { tier: "balanced", throttle: "allow", pressure: 0.45, latencyUs: 2.1 }</code></pre>

  <h2>Eval (24-case synthetic corpus)</h2>
  <table>
    <thead><tr><th>Policy</th><th>Accuracy</th><th>Runaway shed</th><th>Sim cost</th><th>Saved</th></tr></thead>
    <tbody>
      <tr><td class="mono">always-heavy</td><td>21% (5/24)</td><td>0% (0/5)</td><td>360</td><td>0%</td></tr>
      <tr><td class="mono">if-else-rules</td><td>96% (23/24)</td><td>80% (4/5)</td><td>82</td><td>77%</td></tr>
      <tr><td class="mono"><strong>baro</strong></td><td><strong>100% (24/24)</strong></td><td><strong>100% (5/5)</strong></td><td><strong>56</strong></td><td><strong>84%</strong></td></tr>
    </tbody>
  </table>
  <p>Node v22.23.4 benchmark (10,000 runs): <code>p50 = 1.7 µs</code>, <code>p95 = 3.1 µs</code>, <code>423,555 decisions/sec</code>. Honest limits: the 24-case eval is synthetic and default weights are handwired, not yet fitted to live production traces.</p>

  <footer>
    MIT · <a href="https://github.com/acoyfellow/baro">github.com/acoyfellow/baro</a>
  </footer>
</main>
<script>
const PRESETS = {
  quick: { prompt: "what port is wrangler dev on?", tools: 0, retries: 0, bg: false },
  code: { prompt: "Refactor site/worker/program.ts to integrate DurabilityAlarms + DurabilitySocket, run tsc, oxlint, vitest, and verify SIGKILL recovery.", tools: 6, retries: 0, bg: false },
  cron: { prompt: "periodic repo sync check", tools: 2, retries: 0, bg: true },
  loop: { prompt: "retry failed webhook delivery #4", tools: 4, retries: 4, bg: true },
};
function preset(k) {
  const p = PRESETS[k];
  prompt.value = p.prompt;
  tools.value = p.tools; tVal.textContent = p.tools;
  retries.value = p.retries; rVal.textContent = p.retries;
  bg.checked = p.bg;
  routeNow(true);
}
function renderPressure(p) {
  pVal.textContent = p.toFixed(2);
  pBar.style.width = Math.round(p * 100) + "%";
  pBar.style.background = p > 0.65 ? "#dc2626" : p > 0.3 ? "#d97706" : "#F38020";
}
async function fireAlert(type) {
  const res = await fetch("/api/alert", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ alert_type: type }),
  });
  const d = await res.json();
  renderPressure(d.pressure);
  routeNow(true);
}
async function routeNow(record) {
  const res = await fetch("/api/route", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      prompt: prompt.value,
      toolCount: Number(tools.value),
      retryCount: Number(retries.value),
      background: bg.checked,
      record,
    }),
  });
  const d = await res.json();
  renderPressure(d.pressure);
  outTier.textContent = d.tier;
  outThrottle.textContent = d.throttle + " (" + Math.round(d.throttleProb * 100) + "%)";
  outThrottle.className = "pill mono " + d.throttle;
  outLat.textContent = d.latencyUs + " µs";
  mFast.textContent = Math.round(d.probs.fast * 100) + "%";
  mBal.textContent = Math.round(d.probs.balanced * 100) + "%";
  mReas.textContent = Math.round(d.probs.reasoning * 100) + "%";
  if (d.history) {
    log.innerHTML = d.history.map((h) =>
      "<div>" + h.at + " · p=" + h.pressure.toFixed(2) + " → <b>" + h.tier + "</b> / <b>" + h.throttle + "</b> · " + h.snippet + "</div>"
    ).join("") || "<div>No recorded decisions yet.</div>";
  }
}
routeNow(true);
</script>
</body>
</html>`;

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const stub = env.BARO.getByName("global");

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "")) {
      return new Response(HTML, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (request.method === "GET" && url.pathname === "/api/state") {
      return Response.json(await stub.state());
    }
    if (request.method === "POST" && url.pathname === "/api/alert") {
      const body = await request.json().catch(() => ({}));
      return Response.json(await stub.alert(body));
    }
    if (request.method === "POST" && url.pathname === "/api/route") {
      const body = await request.json().catch(() => ({}));
      return Response.json(await stub.route(body as Record<string, unknown>));
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};

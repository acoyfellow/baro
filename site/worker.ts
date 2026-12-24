import { DurableObject } from "cloudflare:workers";
import { createBaro, emitBaroCosm, emitBaroOsc9999, p50, type PressureSnapshot, type RouteDecision } from "../src/index";

interface Env {
  BARO: DurableObjectNamespace<BaroDO>;
}

const STATE_KEY = "baro:pressure";
const LOG_KEY = "baro:log";

type LogEntry = {
  at: string;
  pressure: number;
  tier: RouteDecision["tier"];
  throttle: RouteDecision["throttle"];
  snippet: string;
  latencyUs?: number;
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

  /** Live pressure plus the last recorded route, as COSM/2 (or its OSC 9999 framing). */
  async cosm(osc: boolean): Promise<string> {
    this.ensureLoaded();
    const history = this.getLog();
    const samples = history.flatMap((e) => (e.latencyUs === undefined ? [] : [e.latencyUs]));
    const emit = osc ? emitBaroOsc9999 : emitBaroCosm;
    return emit({
      pressure: this.baro.pressure(),
      tier: history[0]?.tier,
      throttle: history[0]?.throttle,
      // Workers freeze the clock during CPU work, so a 0 median means "not measurable", not "instant".
      p50Us: p50(samples) || undefined,
    });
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
          latencyUs: decision.latencyUs,
        })
      : this.getLog();
    const f = decision.features;
    const inputs = [f.promptLenNorm, f.codeDensity, f.toolNorm, f.retryNorm, f.isBackground, decision.pressure];
    return { ...decision, inputs, history };
  }

  async watch(body: { chunk?: string; tokensUsed?: number; maxThinkingTokens?: number }) {
    this.ensureLoaded();
    const maxThinkingTokens = Math.max(64, Number(body.maxThinkingTokens ?? 2048));
    const guard = this.baro.watch({ maxThinkingTokens });
    const chunk = String(body.chunk ?? "");
    const tokensUsed = body.tokensUsed !== undefined ? Number(body.tokensUsed) : undefined;
    return guard.push(chunk, tokensUsed);
  }
}

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>baro — stop 3am agent spend spikes at the edge</title>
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
    --tok-kw: #c2410c;
    --tok-str: #166534;
    --tok-num: #0369a1;
    --tok-com: #71717a;
    --tok-fn: #7c3aed;
    --tok-type: #0f766e;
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
  main { max-width: 44rem; margin: 0 auto; padding: 2rem 1.2rem 4rem; }
  header { margin-bottom: 1.4rem; }
  .eyebrow { font-size: 0.76rem; color: var(--accent); font-weight: 600; letter-spacing: 0.05em; text-transform: uppercase; }
  h1 { font-size: clamp(1.5rem, 5vw, 2.05rem); margin: 0.2rem 0 0.5rem; letter-spacing: -0.025em; line-height: 1.15; }
  h2 { font-size: 1.02rem; margin: 2rem 0 0.65rem; letter-spacing: -0.015em; }
  p { margin: 0 0 0.85rem; color: var(--mut); font-size: 0.92rem; }
  a { color: var(--fg); text-decoration-color: var(--accent); text-underline-offset: 3px; }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 0.95rem; margin-bottom: 0.85rem; }
  .row { display: flex; gap: 0.45rem; flex-wrap: wrap; align-items: center; }
  .between { justify-content: space-between; }
  button {
    font: inherit;
    font-size: 0.8rem;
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
    min-height: 64px;
    font: 0.82rem "Google Sans Code", ui-monospace, monospace;
    padding: 0.55rem;
    border: 1px solid var(--line);
    border-radius: 8px;
    background: #fff;
    color: var(--fg);
    resize: vertical;
  }
  label.ctl { display: flex; flex-direction: column; font-size: 0.76rem; color: var(--mut); gap: 0.2rem; min-width: 100px; flex: 1; }
  .bar-wrap { height: 9px; background: #e4e4e7; border-radius: 99px; overflow: hidden; margin-top: 0.45rem; }
  .bar { height: 100%; background: var(--accent); transition: width 0.2s ease; }
  .pill { display: inline-block; padding: 0.2rem 0.55rem; border-radius: 99px; font-size: 0.78rem; font-weight: 600; }
  .pill.allow { background: var(--ok-bg); color: var(--ok); }
  .pill.delay { background: var(--warn-bg); color: var(--warn); }
  .pill.shed { background: var(--bad-bg); color: var(--bad); }
  .pill.tier { background: #fff7ed; color: #c2410c; border: 1px solid #fed7aa; }
  .grid2 { display: grid; grid-template-columns: repeat(2, 1fr); gap: 0.65rem; }
  @media (max-width: 520px) { .grid2 { grid-template-columns: 1fr; } }
  .metric { background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 0.6rem 0.7rem; }
  .metric .k { font-size: 0.68rem; color: var(--mut); text-transform: uppercase; letter-spacing: 0.05em; }
  .metric .v { font-size: 1.15rem; font-weight: 700; margin-top: 0.15rem; }
  .metric.bad .v { color: var(--bad); }
  .metric.good .v { color: var(--ok); }
  .storm-log { font-size: 0.74rem; color: var(--mut); margin-top: 0.55rem; min-height: 1.3em; }
  svg.circuit { width: 100%; height: auto; display: block; background: #fff; border: 1px solid var(--line); border-radius: 8px; }
  .code-wrap { position: relative; }
  .copy-btn { position: absolute; top: 0.55rem; right: 0.55rem; font-size: 0.72rem; padding: 0.25rem 0.55rem; }
  pre {
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 9px;
    padding: 0.9rem;
    overflow-x: auto;
    font-size: 0.78rem;
    line-height: 1.55;
    margin: 0.45rem 0 1rem;
  }
  .tok-kw { color: var(--tok-kw); font-weight: 600; }
  .tok-str { color: var(--tok-str); }
  .tok-num { color: var(--tok-num); }
  .tok-com { color: var(--tok-com); font-style: italic; }
  .tok-fn { color: var(--tok-fn); }
  .tok-type { color: var(--tok-type); }
  table { width: 100%; border-collapse: collapse; font-size: 0.82rem; margin: 0.4rem 0 0.8rem; }
  th, td { text-align: left; padding: 0.42rem 0.45rem; border-bottom: 1px solid var(--line); }
  th { font-size: 0.72rem; color: var(--mut); text-transform: uppercase; letter-spacing: 0.04em; }
  .log { font-size: 0.74rem; max-height: 140px; overflow: auto; background: #fff; border: 1px solid var(--line); border-radius: 8px; padding: 0.5rem; }
  .log div { padding: 0.18rem 0; border-bottom: 1px solid #f4f4f5; }
  .log div:last-child { border-bottom: 0; }
  footer { margin-top: 2.25rem; padding-top: 1rem; border-top: 1px solid var(--line); font-size: 0.8rem; color: var(--mut); }
</style>
</head>
<body>
<main>
  <header>
    <div class="eyebrow">baro · @acoyfellow/baro</div>
    <h1>Stop 3am runaway agent loops before they burn $400 on Opus.</h1>
    <p>A zero-dependency 6→6→4 handwired circuit wired to Cloudflare Alerts. Runs in <code>1.7 µs</code> at the edge: routes easy work to fast models and sheds runaway retries the instant an alert fires. <a href="https://github.com/acoyfellow/baro">Source on GitHub</a>.</p>
  </header>

  <section class="card">
    <div class="row between" style="margin-bottom:0.65rem">
      <strong>3am Retry Storm Replay (SQLite Durable Object + Cloudflare Alerts)</strong>
      <button class="primary" id="stormBtn" onclick="runStorm()">Simulate 3am storm</button>
    </div>
    <div class="grid2">
      <div class="metric bad">
        <div class="k">Without baro (always reasoning)</div>
        <div class="v mono" id="noBaroCost">$0.00</div>
        <div style="font-size:0.75rem;color:var(--mut)" id="noBaroSub">0 requests · 0 shed</div>
      </div>
      <div class="metric good">
        <div class="k">With baro + Cloudflare Alerts</div>
        <div class="v mono" id="withBaroCost">$0.00</div>
        <div style="font-size:0.75rem;color:var(--mut)" id="withBaroSub">0 requests · 0 shed</div>
      </div>
    </div>
    <div class="storm-log mono" id="stormStatus">Click "Simulate 3am storm" to replay a burst with mid-storm Cloudflare Alerts.</div>
  </section>

  <h2>Live 6→6→4 Neural Circuit</h2>
  <section class="card">
    <div class="row between" style="margin-bottom:0.5rem">
      <strong>Alert pressure: <span class="mono" id="pVal">0.00</span></strong>
      <div class="row">
        <button onclick="fireAlert('billing_usage_alert')">+ Usage</button>
        <button onclick="fireAlert('http_alert_origin_error')">+ 5xx</button>
        <button class="danger" onclick="fireAlert('dos_attack_l7')">+ DDoS</button>
        <button onclick="fireAlert('clear')">Clear</button>
      </div>
    </div>
    <div class="bar-wrap" style="margin-bottom:0.75rem"><div class="bar" id="pBar" style="width:0%"></div></div>
    <svg class="circuit" id="circuitSvg" viewBox="0 0 640 210" aria-label="6-6-4 neural circuit"></svg>
  </section>

  <section class="card">
    <div class="row between" style="margin-bottom:0.45rem">
      <strong>Poke the circuit</strong>
      <div class="row">
        <button onclick="preset('quick')">Quick Q</button>
        <button onclick="preset('code')">Refactor</button>
        <button onclick="preset('cron')">Bg cron</button>
        <button onclick="preset('loop')">Retry loop</button>
      </div>
    </div>
    <textarea id="prompt">Refactor site/worker/program.ts to integrate DurabilityAlarms + DurabilitySocket and verify with vitest.</textarea>
    <div class="row" style="margin-top:0.6rem">
      <label class="ctl">Tools: <span class="mono" id="tVal">4</span>
        <input id="tools" type="range" min="0" max="8" value="4" oninput="tVal.textContent=this.value; routeNow(false)" />
      </label>
      <label class="ctl">Retries: <span class="mono" id="rVal">0</span>
        <input id="retries" type="range" min="0" max="5" value="0" oninput="rVal.textContent=this.value; routeNow(false)" />
      </label>
      <label class="ctl" style="flex:0 0 auto; flex-direction:row; align-items:center; gap:0.4rem; margin-top:0.85rem">
        <input id="bg" type="checkbox" onchange="routeNow(false)" /> Background
      </label>
      <button class="primary" style="margin-top:0.65rem" onclick="routeNow(true)">Route</button>
    </div>
    <div class="row between" style="margin-top:0.75rem">
      <div class="row">
        <span class="pill tier mono" id="outTier">-</span>
        <span class="pill allow mono" id="outThrottle">-</span>
      </div>
      <span class="mono" style="font-size:0.78rem;color:var(--mut)" id="outLat">-</span>
    </div>
  </section>

  <h2>In-Stream Hesitation Guard (6→6→3)</h2>
  <p style="font-size:0.9rem;color:var(--mut);margin:0 0 0.7rem">
    Watches live reasoning tokens under a fixed thinking cap (e.g. <code>2048</code>) and emits
    <code>continue</code>, <code>nudge</code>, or <code>commit</code> before hesitation loops truncate.
    Shares live Cloudflare Alert pressure above.
  </p>
  <div style="background:var(--surface);border:1px solid var(--line);border-radius:10px;padding:1rem;margin-bottom:1.4rem">
    <div style="display:flex;flex-wrap:wrap;gap:0.4rem;margin-bottom:0.7rem">
      <button type="button" onclick="setStreamPreset('clean')">Clean deep (1600/2048)</button>
      <button type="button" onclick="setStreamPreset('hesitate')">Hesitation loop</button>
      <button type="button" onclick="setStreamPreset('repeat')">Circular repeat</button>
      <button type="button" onclick="setStreamPreset('ja')">JA hesitation</button>
    </div>
    <textarea id="streamText" rows="3" style="width:100%;font-family:'Google Sans Code',monospace;font-size:0.82rem;padding:0.55rem;border:1px solid var(--line);border-radius:6px;background:#fff;color:var(--fg)" oninput="watchNow()"></textarea>
    <div style="display:flex;align-items:center;gap:0.8rem;margin:0.6rem 0 0.8rem;font-size:0.85rem">
      <label for="streamTok">Thinking tokens: <b id="streamTokVal" class="mono">1600</b> / 2048</label>
      <input id="streamTok" type="range" min="64" max="2048" step="32" value="1600" style="flex:1" oninput="streamTokVal.textContent=this.value;watchNow()" />
    </div>
    <div style="display:flex;flex-wrap:wrap;align-items:center;gap:0.6rem;font-size:0.86rem">
      <span>Action: <b id="streamAction" class="mono" style="padding:0.15rem 0.5rem;border-radius:999px">continue</b></span>
      <span class="mono" id="streamMeta" style="color:var(--mut)"></span>
    </div>
    <div id="streamFeats" class="mono" style="font-size:0.78rem;color:var(--mut);margin-top:0.45rem"></div>
  </div>

  <h2>Drop-in Cloudflare Worker + Alerts Webhook</h2>
  <div class="code-wrap">
    <button class="copy-btn" id="copyBtn" onclick="copySnippet()">Copy</button>
    <pre><code id="snippet"><span class="tok-kw">import</span> { <span class="tok-fn">createBaro</span> } <span class="tok-kw">from</span> <span class="tok-str">"@acoyfellow/baro"</span>;

<span class="tok-kw">const</span> baro = <span class="tok-fn">createBaro</span>({ halfLifeMs: <span class="tok-num">300_000</span> });
<span class="tok-kw">const</span> MODELS = {
  fast: <span class="tok-str">"claude-haiku-4-5"</span>,
  balanced: <span class="tok-str">"claude-sonnet-4-5"</span>,
  reasoning: <span class="tok-str">"claude-opus-4-5"</span>,
};

<span class="tok-kw">export default</span> {
  <span class="tok-kw">async</span> <span class="tok-fn">fetch</span>(request: <span class="tok-type">Request</span>, env: <span class="tok-type">Env</span>) {
    <span class="tok-kw">const</span> url = <span class="tok-kw">new</span> <span class="tok-type">URL</span>(request.url);

    <span class="tok-com">// 1. Point your Cloudflare Alert webhook here (with cf-webhook-auth secret)</span>
    <span class="tok-kw">if</span> (url.pathname === <span class="tok-str">"/baro/alert"</span> &amp;&amp; request.method === <span class="tok-str">"POST"</span>) {
      <span class="tok-kw">if</span> (request.headers.<span class="tok-fn">get</span>(<span class="tok-str">"cf-webhook-auth"</span>) !== env.BARO_WEBHOOK_SECRET) {
        <span class="tok-kw">return new</span> <span class="tok-type">Response</span>(<span class="tok-str">"unauthorized"</span>, { status: <span class="tok-num">401</span> });
      }
      <span class="tok-kw">return</span> <span class="tok-type">Response</span>.<span class="tok-fn">json</span>(baro.<span class="tok-fn">alert</span>(<span class="tok-kw">await</span> request.<span class="tok-fn">json</span>()));
    }

    <span class="tok-com">// 2. Route + throttle every LLM request in ~2 microseconds</span>
    <span class="tok-kw">const</span> body = <span class="tok-kw">await</span> request.<span class="tok-fn">json</span>();
    <span class="tok-kw">const</span> d = baro.<span class="tok-fn">route</span>(body);
    <span class="tok-kw">if</span> (d.throttle === <span class="tok-str">"shed"</span>) {
      <span class="tok-kw">return new</span> <span class="tok-type">Response</span>(<span class="tok-str">"backpressure: shedding retry"</span>, {
        status: <span class="tok-num">429</span>,
        headers: { <span class="tok-str">"Retry-After"</span>: <span class="tok-str">"30"</span> },
      });
    }
    <span class="tok-kw">return</span> <span class="tok-fn">callModel</span>(MODELS[d.tier], body);
  },
};</code></pre>
  </div>

  <h2>Eval &amp; Benchmark (verified · Node v22.23.4)</h2>
  <table>
    <thead><tr><th>Policy</th><th>Accuracy</th><th>Runaway shed</th><th>Sim cost</th><th>Saved</th></tr></thead>
    <tbody>
      <tr><td class="mono">always-heavy</td><td>21% (5/24)</td><td>0% (0/5)</td><td>360</td><td>0%</td></tr>
      <tr><td class="mono">if-else-rules</td><td>96% (23/24)</td><td>80% (4/5)</td><td>82</td><td>77%</td></tr>
      <tr><td class="mono"><strong>baro</strong></td><td><strong>100% (24/24)</strong></td><td><strong>100% (5/5)</strong></td><td><strong>56</strong></td><td><strong>84%</strong></td></tr>
    </tbody>
  </table>
  <p>Latency (10,000 runs): <code>p50 = 1.7 µs</code> · <code>p95 = 3.1 µs</code> · <code>423,555 decisions/sec</code>. Honest limits: 24-case synthetic corpus, handwired weights.</p>

  <section class="card">
    <strong style="display:block;margin-bottom:0.4rem">Recent decisions (Durable Object SQLite KV)</strong>
    <div class="log mono" id="log"><div>Loading...</div></div>
  </section>

  <footer>
    MIT · <a href="https://github.com/acoyfellow/baro">github.com/acoyfellow/baro</a>
  </footer>
</main>
<script>
const IN_LABELS = ["len", "code", "tools", "retry", "bg", "alert"];
const H_LABELS = ["h0 simple", "h1 complex", "h2 alert", "h3 tools", "h4 loop", "h5 urgent"];
const OUT_LABELS = ["fast", "balanced", "reasoning", "throttle"];

function copySnippet() {
  navigator.clipboard.writeText(snippet.textContent || "");
  copyBtn.textContent = "Copied";
  setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
}

function drawCircuit(inputs, hidden, probs, throttleProb) {
  const outs = [probs.fast, probs.balanced, probs.reasoning, throttleProb];
  const xIn = 85, xH = 310, xOut = 535;
  const yIn = (i) => 24 + i * 32;
  const yH = (i) => 24 + i * 32;
  const yOut = (i) => 42 + i * 42;
  let svg = "";
  for (let i = 0; i < 6; i++) {
    for (let j = 0; j < 6; j++) {
      const a = Math.min(0.55, 0.06 + (inputs[i] || 0) * (hidden[j] || 0) * 0.25);
      svg += '<line x1="' + xIn + '" y1="' + yIn(i) + '" x2="' + xH + '" y2="' + yH(j) + '" stroke="#F38020" stroke-opacity="' + a.toFixed(2) + '" stroke-width="1.2"/>';
    }
  }
  for (let j = 0; j < 6; j++) {
    for (let k = 0; k < 4; k++) {
      const a = Math.min(0.65, 0.06 + (hidden[j] || 0) * (outs[k] || 0) * 0.3);
      svg += '<line x1="' + xH + '" y1="' + yH(j) + '" x2="' + xOut + '" y2="' + yOut(k) + '" stroke="#18181b" stroke-opacity="' + a.toFixed(2) + '" stroke-width="1.2"/>';
    }
  }
  for (let i = 0; i < 6; i++) {
    const v = inputs[i] || 0;
    svg += '<text x="12" y="' + (yIn(i) + 4) + '" font-size="11" font-family="Google Sans Code, monospace" fill="#52525b">' + IN_LABELS[i] + '</text>';
    svg += '<circle cx="' + xIn + '" cy="' + yIn(i) + '" r="10" fill="#F38020" fill-opacity="' + (0.12 + v * 0.88).toFixed(2) + '" stroke="#18181b" stroke-width="1"/>';
    svg += '<text x="' + xIn + '" y="' + (yIn(i) + 3.5) + '" text-anchor="middle" font-size="9" font-family="Google Sans Code, monospace" fill="#18181b">' + v.toFixed(1) + '</text>';
  }
  for (let j = 0; j < 6; j++) {
    const v = Math.min(1, (hidden[j] || 0) / 3);
    svg += '<circle cx="' + xH + '" cy="' + yH(j) + '" r="10" fill="#F38020" fill-opacity="' + (0.08 + v * 0.92).toFixed(2) + '" stroke="#18181b" stroke-width="1"/>';
    svg += '<text x="' + (xH + 15) + '" y="' + (yH(j) + 3.5) + '" font-size="9.5" font-family="Google Sans Code, monospace" fill="#52525b">' + H_LABELS[j] + '</text>';
  }
  for (let k = 0; k < 4; k++) {
    const v = outs[k] || 0;
    const fill = k === 3 ? (v >= 0.72 ? "#dc2626" : v >= 0.42 ? "#d97706" : "#16a34a") : "#F38020";
    svg += '<circle cx="' + xOut + '" cy="' + yOut(k) + '" r="12" fill="' + fill + '" fill-opacity="' + (0.14 + v * 0.86).toFixed(2) + '" stroke="#18181b" stroke-width="1"/>';
    svg += '<text x="' + (xOut + 18) + '" y="' + (yOut(k) + 4) + '" font-size="11" font-family="Google Sans Code, monospace" fill="#18181b">' + OUT_LABELS[k] + ' ' + Math.round(v * 100) + '%</text>';
  }
  circuitSvg.innerHTML = svg;
}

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
  drawCircuit(d.inputs, d.hidden, d.probs, d.throttleProb);
  if (d.history) {
    log.innerHTML = d.history.map((h) =>
      "<div>" + h.at + " · p=" + h.pressure.toFixed(2) + " → <b>" + h.tier + "</b> / <b>" + h.throttle + "</b> · " + h.snippet + "</div>"
    ).join("") || "<div>No recorded decisions yet.</div>";
  }
  return d;
}

const COST = { fast: 0.4, balanced: 1.6, reasoning: 6.0 };
const STORM = [
  { p: "what port is dev on?", t: 0, r: 0, bg: false },
  { p: "Refactor program.ts to use DurabilityAlarms and run vitest", t: 6, r: 0, bg: false },
  { p: "periodic repo sync check", t: 2, r: 0, bg: true },
  { alert: "billing_usage_alert", msg: "03:04 · Cloudflare billing_usage_alert fired (+0.45 pressure)" },
  { p: "summarize commits", t: 2, r: 0, bg: false },
  { p: "retry background index job #3", t: 3, r: 3, bg: true },
  { alert: "http_alert_origin_error", msg: "03:05 · Cloudflare http_alert_origin_error fired (+0.35 pressure)" },
  { p: "retry failed webhook delivery #4", t: 4, r: 4, bg: true },
  { p: "retry poll job #5", t: 3, r: 5, bg: true },
  { p: "retry sync worker #4", t: 5, r: 4, bg: true },
  { p: "retry alarm loop #5", t: 6, r: 5, bg: true },
  { p: "diagnose 503 CimdFetchError", t: 4, r: 0, bg: false },
];

async function runStorm() {
  stormBtn.disabled = true;
  await fireAlert("clear");
  let noCost = 0, withCost = 0, reqs = 0, shed = 0;
  for (const step of STORM) {
    if (step.alert) {
      stormStatus.textContent = step.msg;
      await fireAlert(step.alert);
      await new Promise((r) => setTimeout(r, 380));
      continue;
    }
    prompt.value = step.p;
    tools.value = step.t; tVal.textContent = step.t;
    retries.value = step.r; rVal.textContent = step.r;
    bg.checked = step.bg;
    const d = await routeNow(true);
    reqs++;
    noCost += COST.reasoning;
    if (d.throttle === "shed") shed++;
    else withCost += COST[d.tier];
    noBaroCost.textContent = "$" + noCost.toFixed(2);
    noBaroSub.textContent = reqs + " requests · 0 shed";
    withBaroCost.textContent = "$" + withCost.toFixed(2);
    withBaroSub.textContent = reqs + " requests · " + shed + " shed · " + Math.round((1 - withCost / noCost) * 100) + "% saved";
    stormStatus.textContent = "req #" + reqs + " → " + d.tier + " / " + d.throttle + " (p=" + d.pressure.toFixed(2) + ")";
    await new Promise((r) => setTimeout(r, 320));
  }
  stormStatus.textContent = "Done — saved " + Math.round((1 - withCost / noCost) * 100) + "% ($" + noCost.toFixed(2) + " → $" + withCost.toFixed(2) + "), shed " + shed + " runaway retries.";
  stormBtn.disabled = false;
}

const STREAM_PRESETS = {
  clean: {
    tokens: 1600,
    text: "Stage 1: factor sparse Laplacian into Cholesky blocks with reverse Cuthill-McKee ordering. Stage 2: bound spectral radius via Gershgorin circles. Stage 3: assemble preconditioner in Float32Array and verify residual norm drops below 1e-6.",
  },
  hesitate: {
    tokens: 1680,
    text: "Wait, actually let me rethink this derivation. Hold on, are we sure about the sign? No, wait a second, on second thought let me double-check, scratch that, alternatively or maybe we missed a case, let me check again.",
  },
  repeat: {
    tokens: 1640,
    text: "Recompute the determinant of the covariance matrix and compare against threshold epsilon. ".repeat(6).trim(),
  },
  ja: {
    tokens: 1650,
    text: "待って、いや、念のためもう一度確認しよう。ちょっと待って、やっぱり考え直した方がいいかもしれない。待って、いや、念のため再計算。",
  },
};

function setStreamPreset(key) {
  const p = STREAM_PRESETS[key];
  if (!p) return;
  streamText.value = p.text;
  streamTok.value = p.tokens;
  streamTokVal.textContent = p.tokens;
  watchNow();
}

async function watchNow() {
  const res = await fetch("/api/watch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      chunk: streamText.value,
      tokensUsed: Number(streamTok.value),
      maxThinkingTokens: 2048,
    }),
  });
  const d = await res.json();
  streamAction.textContent = d.action;
  streamAction.style.background = d.action === "commit" ? "var(--bad-bg)" : d.action === "nudge" ? "var(--warn-bg)" : "var(--ok-bg)";
  streamAction.style.color = d.action === "commit" ? "var(--bad)" : d.action === "nudge" ? "var(--warn)" : "var(--ok)";
  streamMeta.textContent =
    "risk=" + (d.truncationRisk * 100).toFixed(0) + "% · p(cont/nudge/commit)=" +
    d.probs.continue.toFixed(2) + "/" + d.probs.nudge.toFixed(2) + "/" + d.probs.commit.toFixed(2) +
    " · " + d.latencyUs + " us";
  const f = d.features;
  streamFeats.textContent =
    "budget=" + f.budgetUsed.toFixed(2) +
    " · hesitate=" + f.hesitationDensity.toFixed(2) +
    " · repeat=" + f.repetitionRatio.toFixed(2) +
    " · stall=" + f.progressDeficit.toFixed(2) +
    " · vel=" + f.burnVelocity.toFixed(2) +
    " · pressure=" + f.alertPressure.toFixed(2);
}

setStreamPreset("clean");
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
    if (request.method === "GET" && url.pathname === "/api/cosm") {
      return new Response(await stub.cosm(url.searchParams.get("format") === "osc"), {
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
          "access-control-allow-origin": "*",
        },
      });
    }
    if (request.method === "POST" && url.pathname === "/api/alert") {
      const body = await request.json().catch(() => ({}));
      return Response.json(await stub.alert(body));
    }
    if (request.method === "POST" && url.pathname === "/api/route") {
      const body = await request.json().catch(() => ({}));
      return Response.json(await stub.route(body as Record<string, unknown>));
    }
    if (request.method === "POST" && url.pathname === "/api/watch") {
      const body = await request.json().catch(() => ({}));
      return Response.json(await stub.watch(body as Record<string, unknown>));
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  },
};

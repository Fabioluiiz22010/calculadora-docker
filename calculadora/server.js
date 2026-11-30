const http = require("http");
const { createClient } = require("redis");
const client = require("prom-client");

const PORT = process.env.PORT || 3000;
const REDIS_URL = process.env.REDIS_URL; // ex: redis://cache:6379
const CACHE_TTL = Number(process.env.CACHE_TTL || 60);
const APP_VERSION = process.env.APP_VERSION || "dev";

const ops = {
  soma: (a, b) => a + b,
  sub: (a, b) => a - b,
  mult: (a, b) => a * b,
  div: (a, b) => (b === 0 ? null : a / b),
};

// ---------------------------------------------------------------------------
// Métricas Prometheus (aula 09)
//  - Counter:   só sobe (requisições, operações, cache hit/miss)
//  - Histogram: latência em buckets (agregável entre réplicas, melhor que Summary)
//  - Gauge:     valor instantâneo (Redis conectado ou não)
// Labels só com poucos valores possíveis (method, route, status, op).
// Nada de user_id, IP, valores de a/b etc. (explosão de cardinalidade).
// ---------------------------------------------------------------------------
const registro = new client.Registry();
registro.setDefaultLabels({ app: "calculadora", version: APP_VERSION });
client.collectDefaultMetrics({ register: registro }); // CPU, memória, event loop do Node

const httpRequests = new client.Counter({
  name: "http_requests_total",
  help: "Total de requisições HTTP recebidas",
  labelNames: ["method", "route", "status"],
  registers: [registro],
});

const httpDuracao = new client.Histogram({
  name: "http_request_duration_seconds",
  help: "Tempo de resposta das requisições HTTP em segundos",
  labelNames: ["method", "route", "status"],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [registro],
});

const operacoes = new client.Counter({
  name: "calculadora_operacoes_total",
  help: "Total de contas calculadas com sucesso, por operação",
  labelNames: ["op"],
  registers: [registro],
});

const cacheConsultas = new client.Counter({
  name: "calculadora_cache_consultas_total",
  help: "Consultas ao cache Redis, separadas em hit e miss",
  labelNames: ["resultado"],
  registers: [registro],
});

new client.Gauge({
  name: "calculadora_redis_conectado",
  help: "1 se a calculadora está conectada ao Redis, 0 se não",
  registers: [registro],
  collect() {
    this.set(cacheOk() ? 1 : 0);
  },
});

// Normaliza a rota para não criar uma série por URL diferente
const ROTAS = new Set(["/calc", "/historico", "/health", "/simular-erro", "/simular-lento"]);
const rotaDe = (pathname) => (ROTAS.has(pathname) ? pathname : "outras");

// Cache opcional: se REDIS_URL não existir ou o Redis cair, a calculadora continua funcionando
let redis = null;
if (REDIS_URL) {
  redis = createClient({ url: REDIS_URL });
  redis.on("error", (e) => console.error("Redis:", e.message));
  redis.connect().then(() => console.log("Conectado ao Redis")).catch(() => {});
}
function cacheOk() {
  return Boolean(redis && redis.isReady);
}

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

const espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function rotear(req, res, url) {
  if (url.pathname === "/health") {
    return send(res, 200, { status: "ok", cache: cacheOk() ? "up" : "down", version: APP_VERSION });
  }

  if (url.pathname === "/historico") {
    const itens = cacheOk() ? await redis.lRange("historico", 0, 9) : [];
    return send(res, 200, itens.map((i) => JSON.parse(i)));
  }

  // Rotas para demonstrar alertas no Grafana (erro 5xx e latência alta)
  if (url.pathname === "/simular-erro") {
    return send(res, 500, { erro: "erro simulado para testar alertas" });
  }
  if (url.pathname === "/simular-lento") {
    const ms = Math.min(Number(url.searchParams.get("ms")) || 800, 3000);
    await espera(ms);
    return send(res, 200, { status: "ok", atraso_ms: ms });
  }

  if (url.pathname === "/calc") {
    const op = url.searchParams.get("op");
    const a = Number(url.searchParams.get("a"));
    const b = Number(url.searchParams.get("b"));

    if (!ops[op]) return send(res, 400, { erro: "operação inválida (use soma, sub, mult, div)" });
    if (Number.isNaN(a) || Number.isNaN(b)) return send(res, 400, { erro: "a e b precisam ser números" });

    const chave = `calc:${op}:${a}:${b}`;
    if (cacheOk()) {
      const salvo = await redis.get(chave);
      cacheConsultas.inc({ resultado: salvo ? "hit" : "miss" });
      if (salvo) return send(res, 200, { ...JSON.parse(salvo), cache: true });
    }

    const resultado = ops[op](a, b);
    if (resultado === null) return send(res, 400, { erro: "divisão por zero" });

    const corpo = { op, a, b, resultado };
    operacoes.inc({ op });
    console.log(`${op}(${a}, ${b}) = ${resultado}`);
    if (cacheOk()) {
      await redis.set(chave, JSON.stringify(corpo), { EX: CACHE_TTL });
      await redis.lPush("historico", JSON.stringify(corpo));
      await redis.lTrim("historico", 0, 99);
    }
    return send(res, 200, { ...corpo, cache: false });
  }

  send(res, 404, { erro: "rota não encontrada" });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

  // Endpoint que o Prometheus consulta (modelo pull)
  if (url.pathname === "/metrics") {
    res.writeHead(200, { "Content-Type": registro.contentType });
    return res.end(await registro.metrics());
  }

  const fim = httpDuracao.startTimer();
  res.on("finish", () => {
    const labels = { method: req.method, route: rotaDe(url.pathname), status: String(res.statusCode) };
    httpRequests.inc(labels);
    fim(labels);
  });

  try {
    await rotear(req, res, url);
  } catch (e) {
    console.error("Erro inesperado:", e.message);
    if (!res.headersSent) send(res, 500, { erro: "erro interno" });
  }
});

server.listen(PORT, () => console.log(`Calculadora ${APP_VERSION} rodando na porta ${PORT}`));

// Encerramento limpo quando o Docker/Kubernetes manda SIGTERM
process.on("SIGTERM", () => {
  server.close(() => process.exit(0));
  if (redis) redis.quit().catch(() => {});
});

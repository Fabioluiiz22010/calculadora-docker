// Tira os prints de entrega automaticamente (usado no GitHub Actions).
// Variáveis:
//   OUT           pasta de saída (ex: prints/kubernetes)
//   GRAFANA_URL   ex: http://localhost:3001   (login admin/admin via Basic Auth)
//   PROM_URL      ex: http://localhost:9090
//   K8S_DASH_URL  URL do Kubernetes Dashboard (opcional)
//   TERMINAIS     lista "arquivo.txt=Título;outro.txt=Título" -> vira print estilo terminal
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";

const OUT = process.env.OUT || "prints";
const G = process.env.GRAFANA_URL;
const P = process.env.PROM_URL;
const K = process.env.K8S_DASH_URL;
const user = process.env.GRAFANA_USER || "admin";
const pass = process.env.GRAFANA_PASSWORD || "admin";
fs.mkdirSync(OUT, { recursive: true });

// channel "chromium" = Chromium completo (o headless shell não carrega o Grafana por falta de dados de locale)
const browser = await chromium.launch({ channel: "chromium" });
const LOCAL = { locale: "pt-BR", timezoneId: "America/Sao_Paulo" };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// Sessão do Grafana: faz login pela tela uma vez e reaproveita os cookies
let estadoGrafana;
async function loginGrafana() {
  const ctx = await browser.newContext({ ...LOCAL, viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("  [login] pageerror:", e.message.slice(0, 200)));
  await page.goto(`${G}/login`, { waitUntil: "networkidle", timeout: 60000 });
  await page.fill('input[name="user"]', user);
  await page.fill('input[name="password"]', pass);
  await page.click('button[type="submit"]');
  await espera(4000);
  // senha padrão admin/admin: o Grafana sugere trocar -> "Skip"
  const pular = page.getByRole("button", { name: /skip|pular/i }).or(page.getByRole("link", { name: /skip|pular/i }));
  if (await pular.count()) await pular.first().click().catch(() => {});
  await espera(2000);
  console.log("login Grafana ->", page.url());
  estadoGrafana = await ctx.storageState();
  await ctx.close();
}

async function print(nome, url, { largura = 1920, altura = 1080, fullPage = true, aguardar = 6000, grafana = false, depois } = {}) {
  const ctx = await browser.newContext({
    ...LOCAL,
    viewport: { width: largura, height: altura },
    deviceScaleFactor: 1,
    colorScheme: "dark",
    storageState: grafana ? estadoGrafana : undefined,
  });
  const page = await ctx.newPage();
  page.on("console", (m) => m.type() === "error" && console.log(`  [${nome}] console:`, m.text().slice(0, 200)));
  page.on("pageerror", (e) => console.log(`  [${nome}] pageerror:`, e.message.slice(0, 200)));
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 60000 });
    await espera(aguardar);
    if (depois) await depois(page);
    const arquivo = path.join(OUT, nome);
    await page.screenshot({ path: arquivo, fullPage });
    console.log("print:", arquivo);
  } catch (e) {
    console.error(`falha no print ${nome}:`, e.message);
    process.exitCode = 1;
  } finally {
    await ctx.close();
  }
}

if (G) {
  try {
    await loginGrafana();
  } catch (e) {
    console.error("falha no login do Grafana:", e.message);
    process.exitCode = 1;
  }
  const dash = `${G}/d/calculadora/calculadora?orgId=1&from=now-15m&to=now&kiosk`;
  // altura grande para o Grafana renderizar todos os painéis de uma vez (lazy loading)
  await print("01-grafana-dashboard-completo.png", dash, { altura: 2700, aguardar: 12000, grafana: true });
  await print("02-grafana-golden-signals.png", dash, { altura: 1080, fullPage: false, aguardar: 10000, grafana: true });
  await print("03-grafana-alertas.png", `${G}/alerting/list?view=list&search=namespace:Alertas`, { aguardar: 6000, grafana: true,
    depois: async (page) => {
      // expande os grupos para mostrar o estado de cada regra
      for (const b of await page.locator('button[aria-label*="xpand"], button[data-testid="group-collapse-toggle"]').all()) {
        await b.click().catch(() => {});
      }
      await espera(2000);
    } });
  await print("04-grafana-contact-point.png", `${G}/alerting/notifications`, { aguardar: 4000, grafana: true });
}

if (P) {
  await print("05-prometheus-targets.png", `${P}/targets`, { aguardar: 3000 });
  const q = encodeURIComponent('sum by (route, status) (rate(http_requests_total[1m]))');
  await print("06-prometheus-query.png", `${P}/graph?g0.expr=${q}&g0.tab=0&g0.range_input=15m`, { aguardar: 4000, fullPage: false });
}

if (K) {
  await print("07-kubernetes-dashboard-workloads.png", K, { aguardar: 8000 });
}

// Saídas do terminal (kubectl / docker compose) renderizadas como print
const terminais = (process.env.TERMINAIS || "").split(";").filter(Boolean);
let n = 8;
for (const item of terminais) {
  const [arquivo, titulo] = item.split("=");
  if (!fs.existsSync(arquivo)) continue;
  const texto = fs.readFileSync(arquivo, "utf8").replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const html = `<html><body style="margin:0;background:#1e1e1e">
    <div style="background:#333;color:#ddd;font:14px sans-serif;padding:8px 14px">● ● ●&nbsp;&nbsp; ${titulo}</div>
    <pre style="margin:0;padding:16px;color:#d4d4d4;font:13px/1.45 'DejaVu Sans Mono',monospace;white-space:pre">${texto}</pre>
  </body></html>`;
  const ctx = await browser.newContext({ viewport: { width: 1600, height: 400 } });
  const page = await ctx.newPage();
  await page.setContent(html);
  const nome = path.join(OUT, `${String(n++).padStart(2, "0")}-terminal-${path.basename(arquivo, ".txt")}.png`);
  await page.screenshot({ path: nome, fullPage: true });
  console.log("print:", nome);
  await ctx.close();
}

await browser.close();

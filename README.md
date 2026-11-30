# calculadora-docker

API de calculadora em Node.js com cache Redis, pronta para produção:

- **Docker**: imagem da app publicada pelo GitHub Actions no GitHub Container Registry (`ghcr.io/fabioluiiz22010/calculadora`); dependências com imagens prontas (Redis, Prometheus, Grafana, exporters).
- **Docker Compose**: stack completa em um único host (desenvolvimento).
- **Kubernetes**: Deployments, Services, ConfigMap, Secret, PVC, HPA, Ingress, RBAC, DaemonSet.
- **Prometheus**: coleta as métricas da app (instrumentada com `prom-client`), dos containers (cAdvisor), do Redis, do host e do cluster.
- **Grafana**: dashboard e alertas provisionados como código, com notificação via webhook.
- **CI/CD**: a cada push, o pipeline testa, publica a imagem, cria um cluster minikube, faz o deploy, dispara alertas e salva os prints em [`docs/prints/`](docs/prints).

## Arquitetura

```mermaid
flowchart LR
  user([Usuário]) -->|HTTP| app[calculadora<br/>Node.js :3000]
  app -->|cache/histórico| redis[(Redis)]
  subgraph Observabilidade
    prom[Prometheus] -->|pull /metrics| app
    prom --> rexp[redis_exporter] --> redis
    prom --> cadv[cAdvisor<br/>containers]
    prom --> node[node-exporter<br/>host]
    prom --> ksm[kube-state-metrics<br/>só no K8s]
    graf[Grafana] -->|PromQL| prom
    graf -->|webhook| recv[alert-receiver]
  end
```

## Estrutura

```
calculadora-docker/
├── calculadora/                   # código e Dockerfile da app
│   ├── Dockerfile
│   ├── package.json / package-lock.json
│   └── server.js                  # API + métricas Prometheus (/metrics)
├── docker-compose.yml             # stack completa: app, Redis, Prometheus, Grafana, exporters
├── docker-compose.test.yml        # override para os testes do CI
├── prometheus/prometheus.yml      # scrape_configs do Compose
├── grafana/
│   ├── provisioning/
│   │   ├── datasources/prometheus.yml
│   │   ├── dashboards/default.yml
│   │   └── alerting/              # regras, contact point e notification policy
│   └── dashboards/calculadora.json
├── k8s/                           # manifests Kubernetes (aplicados por k8s/deploy.sh)
│   ├── 00-namespaces.yaml         # calculadora e monitoring
│   ├── 01-config.yaml             # ConfigMap da app + Secret do Grafana
│   ├── 10-redis.yaml              # PVC + Deployment (redis + redis_exporter) + Service
│   ├── 20-calculadora.yaml        # Deployment + Service NodePort + HPA
│   ├── 25-ingress.yaml
│   ├── 30-prometheus.yaml         # RBAC + ConfigMap + Deployment + Service
│   ├── 31-kube-state-metrics.yaml
│   ├── 32-node-exporter.yaml      # DaemonSet
│   ├── 40-grafana.yaml
│   ├── 41-alert-receiver.yaml
│   ├── opcional/gerador-carga.yaml
│   └── deploy.sh                  # provisiona tudo no cluster atual
├── scripts/
│   ├── gerar-carga.sh             # gera tráfego (e erros/lentidão sob demanda)
│   └── prints/capturar.mjs        # prints automáticos (Playwright) usados no CI
├── tests/test.sh                  # testes de integração (curl)
├── docs/prints/                   # prints gerados pelo pipeline
├── .devcontainer/                 # Codespaces com Docker + kubectl + minikube
└── .github/workflows/ci.yml       # GitHub Actions
```

## Endpoints

| Rota                       | O que faz                                                    |
|----------------------------|--------------------------------------------------------------|
| `/calc?op=soma&a=5&b=3`    | `{"op":"soma","a":5,"b":3,"resultado":8,"cache":false}`      |
| `/historico`               | últimas 10 contas                                            |
| `/health`                  | `{"status":"ok","cache":"up","version":"sha-..."}`           |
| `/metrics`                 | métricas no formato do Prometheus                            |
| `/simular-erro`            | responde HTTP 500 (para testar o alerta de taxa de erro)     |
| `/simular-lento?ms=900`    | responde com atraso (para testar o alerta de latência)       |

Operações: `soma`, `sub`, `mult`, `div`.

## Métricas da aplicação

Instrumentação com a biblioteca cliente oficial do Node.js ([`prom-client`](https://github.com/siimon/prom-client)), seguindo o método **RED** (Rate, Errors, Duration):

| Métrica                                   | Tipo      | Labels                    | Para quê                          |
|-------------------------------------------|-----------|---------------------------|-----------------------------------|
| `http_requests_total`                     | Counter   | `method`, `route`, `status` | tráfego e taxa de erro           |
| `http_request_duration_seconds`           | Histogram | `method`, `route`, `status` | latência p50/p95/p99             |
| `calculadora_operacoes_total`             | Counter   | `op`                      | métrica de negócio                |
| `calculadora_cache_consultas_total`       | Counter   | `resultado` (hit/miss)    | eficiência do cache               |
| `calculadora_redis_conectado`             | Gauge     | —                         | dependência Redis no ar           |
| `process_*`, `nodejs_*`                   | vários    | —                         | CPU, memória, heap, event loop    |

Cuidados com cardinalidade: a rota é normalizada (URLs desconhecidas viram `route="outras"`), e nenhum label recebe valores livres como `a`, `b`, IP ou IDs. Unidades base (segundos, bytes), sufixos `_total`/`_seconds` e Histogram em vez de Summary, porque Histogram pode ser agregado entre réplicas.

## Rodando com Docker Compose

No GitHub: **Code → Codespaces → Create codespace on main** (o `.devcontainer` já instala Docker, kubectl e minikube).

```bash
docker compose up -d --build          # app, Redis, Prometheus, Grafana, cAdvisor, exporters
docker compose ps                     # tudo "running"/"healthy"
docker compose --profile carga up -d carga   # tráfego para os gráficos

curl "http://localhost:3000/calc?op=soma&a=5&b=3"
curl  http://localhost:3000/metrics | head -30
```

| Serviço    | URL                                   |
|------------|---------------------------------------|
| Calculadora| http://localhost:3000                 |
| Grafana    | http://localhost:3001 (admin / admin) |
| Prometheus | http://localhost:9090 (veja *Status → Targets*) |
| cAdvisor   | http://localhost:8080                 |
| Alertas recebidos | `docker compose logs -f alert-receiver` |

Para ver os alertas dispararem:

```bash
ERRO_PCT=25 LENTO_PCT=15 docker compose --profile carga up -d carga
# em ~3 minutos: Grafana → Alerting → Alert rules mostra TaxaDeErroAlta e LatenciaP95Alta em "Firing"
docker compose logs -f alert-receiver      # notificações chegando via webhook
```

Ao terminar: `docker compose --profile carga down` (com `-v` apaga também os volumes).

### Testes (iguais ao CI)

```bash
docker compose -f docker-compose.yml -f docker-compose.test.yml \
  up --build --abort-on-container-exit --exit-code-from tests calculadora cache tests
docker compose -f docker-compose.yml -f docker-compose.test.yml down -v
```

## Rodando no Kubernetes (minikube, como no laboratório)

```bash
minikube start --driver=docker --memory=4096
minikube addons enable metrics-server     # para o HPA e o kubectl top
kubectl get nodes

# Imagem: a do GHCR (se o pacote for público) ou construída dentro do minikube
eval $(minikube docker-env)
docker build -t ghcr.io/fabioluiiz22010/calculadora:latest ./calculadora
eval $(minikube docker-env -u)

CARGA=1 ./k8s/deploy.sh                   # aplica tudo e espera os rollouts
kubectl -n calculadora get deploy,pods,svc,hpa
kubectl -n monitoring get deploy,ds,pods,svc
```

Acesso (no Codespaces o NodePort não é acessível de fora, então use port-forward):

```bash
kubectl -n calculadora port-forward svc/calculadora 3000:80 &
kubectl -n monitoring  port-forward svc/grafana     3001:3000 &   # admin / admin
kubectl -n monitoring  port-forward svc/prometheus  9090:9090 &
BASE_URL=http://localhost:3000 sh tests/test.sh
```

Comandos da aula aplicados ao projeto:

```bash
kubectl -n calculadora scale deployment calculadora --replicas=4     # o HPA volta para o mínimo depois
kubectl -n calculadora set image deployment/calculadora calculadora=ghcr.io/fabioluiiz22010/calculadora:sha-XXXXXXX
kubectl -n calculadora rollout status deployment/calculadora
kubectl -n calculadora rollout undo deployment/calculadora
kubectl -n calculadora logs -f deploy/calculadora
kubectl -n calculadora set env deploy/gerador-carga ERRO_PCT=25    # dispara o alerta de erro
kubectl -n monitoring  logs -f deploy/alert-receiver                 # notificações recebidas
minikube dashboard                                                   # visualização do cluster
```

Limpeza: `kubectl delete namespace calculadora monitoring && minikube stop`.

O Prometheus no Kubernetes não usa lista fixa de alvos: ele descobre os pods com a annotation `prometheus.io/scrape: "true"` (`kubernetes_sd_configs`), lê o cAdvisor de cada nó pelo API server e coleta o estado do cluster pelo kube-state-metrics.

## Dashboard do Grafana

Provisionado a partir de `grafana/dashboards/calculadora.json`, o mesmo arquivo no Compose e no Kubernetes. Está organizado de cima para baixo:

1. **Golden Signals**: requisições/s, taxa de erro 5xx, latência p95, réplicas no ar, Redis, memória do host.
2. **RED**: requisições por rota, latência p50/p95/p99, pizza por status, erros por rota e lista de alertas.
3. **Negócio e cache**: contas por operação, cache hit ratio, comandos do Redis.
4. **Recursos (USE)**: CPU e memória por container (cAdvisor), event loop e heap do Node.js.
5. **Kubernetes**: réplicas disponíveis, pods e fase, réplicas desejadas x disponíveis (HPA), reinícios.

A variável `$instance` (dropdown no topo) filtra as réplicas da API.

## Alertas

Grafana Unified Alerting, provisionado em `grafana/provisioning/alerting/`:

| Alerta              | Condição                                         | for | Severidade |
|---------------------|--------------------------------------------------|-----|------------|
| `CalculadoraFora`   | `sum(up{job="calculadora"}) < 1`                 | 1m  | critical   |
| `TaxaDeErroAlta`    | 5xx / total > 5% (janela de 5m)                  | 2m  | critical   |
| `LatenciaP95Alta`   | p95 > 500 ms                                     | 2m  | warning    |
| `RedisDesconectado` | `min(calculadora_redis_conectado) < 1`           | 1m  | warning    |
| `PodsReiniciando`   | mais de 2 reinícios no namespace em 10 min       | 1m  | warning    |

- **Contact point** `webhook-calculadora`: envia para `http://alert-receiver:8080/alertas`, um container que imprime cada notificação no log.
- **Notification policy**: agrupa por `alertname` e `severity`; os critical são reenviados a cada 1h.
- Para receber no Discord/Slack/e-mail: em *Alerting → Contact points*, adicione a integração e teste com **Test**, ou acrescente um receiver em `contact-points.yml`.

### Runbook dos alertas

- **CalculadoraFora**: `kubectl -n calculadora get pods` / `docker compose ps`. Veja `kubectl -n calculadora describe pod <pod>` e `logs`. Se foi um deploy ruim: `kubectl -n calculadora rollout undo deployment/calculadora`.
- **TaxaDeErroAlta**: no dashboard, veja *Erros por rota e status* para achar a rota. Confira os logs da app e se houve deploy recente. Se for o teste, zere: `ERRO_PCT=0`.
- **LatenciaP95Alta**: confira CPU/memória dos containers e o HPA (`kubectl -n calculadora get hpa`). Se faltar recurso, escale com `kubectl scale` ou aumente os `limits`.
- **RedisDesconectado**: `kubectl -n calculadora logs deploy/cache -c redis`. A API continua funcionando, só que sem cache e sem histórico.
- **PodsReiniciando**: `kubectl -n calculadora get pods` (procure `CrashLoopBackOff`), depois `logs --previous` e `describe`.

## CI/CD (GitHub Actions)

`.github/workflows/ci.yml` roda a cada push:

1. **testes**: valida os compose e roda `tests/test.sh` contra app + Redis.
2. **imagem**: build e push para `ghcr.io/fabioluiiz22010/calculadora` com as tags `sha-xxxxxxx`, nome da branch e `latest` (na `main`).
3. **kubernetes**: sobe o minikube, carrega a imagem, roda `k8s/deploy.sh`, testa via port-forward, faz rolling update e rollback, força erros para disparar os alertas e tira os prints (Grafana, Prometheus, Kubernetes Dashboard, saídas do `kubectl`).
4. **compose**: sobe a stack completa, verifica se todos os alvos do Prometheus estão `up`, dispara os alertas e tira os prints.
5. **prints**: salva tudo em `docs/prints/` com um commit `[skip ci]`.

> A imagem no GHCR nasce privada. Para puxá-la de fora do GitHub Actions sem login, em **Packages → calculadora → Package settings → Change visibility → Public**.

## Prints

Gerados automaticamente pelo pipeline. Veja todos em [`docs/prints/`](docs/prints).

### Kubernetes (minikube)

![Dashboard Grafana no Kubernetes](docs/prints/kubernetes/01-grafana-dashboard-completo.png)
![Alertas](docs/prints/kubernetes/03-grafana-alertas.png)
![Kubernetes Dashboard](docs/prints/kubernetes/07-kubernetes-dashboard-workloads.png)
![kubectl](docs/prints/kubernetes/08-terminal-kubectl-calculadora.png)

### Docker Compose

![Dashboard Grafana no Compose](docs/prints/compose/01-grafana-dashboard-completo.png)
![Targets do Prometheus](docs/prints/compose/05-prometheus-targets.png)

#!/usr/bin/env bash
# Provisiona toda a stack no cluster atual do kubectl (minikube, kind, nuvem...).
#   ./k8s/deploy.sh                                  # imagem :latest do GHCR
#   IMAGE=ghcr.io/fabioluiiz22010/calculadora:sha-abc1234 ./k8s/deploy.sh
#   CARGA=1 ./k8s/deploy.sh                          # também sobe o gerador de tráfego
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> Namespaces"
kubectl apply -f k8s/00-namespaces.yaml

# Cria/atualiza um ConfigMap a partir de arquivos (mesmos arquivos do Docker Compose)
configmap() {
  local ns="$1" nome="$2"; shift 2
  kubectl -n "$ns" create configmap "$nome" "$@" --dry-run=client -o yaml \
    | kubectl apply --server-side --force-conflicts -f -
}

echo "==> ConfigMaps do Grafana (pasta grafana/)"
configmap monitoring grafana-datasources        --from-file=grafana/provisioning/datasources
configmap monitoring grafana-dashboard-provider --from-file=grafana/provisioning/dashboards
configmap monitoring grafana-alerting           --from-file=grafana/provisioning/alerting
configmap monitoring grafana-dashboards         --from-file=grafana/dashboards
configmap calculadora script-carga              --from-file=scripts/gerar-carga.sh

echo "==> Manifests (k8s/*.yaml)"
kubectl apply -f k8s/

if [ -n "${IMAGE:-}" ]; then
  echo "==> Usando a imagem $IMAGE"
  kubectl -n calculadora set image deployment/calculadora calculadora="$IMAGE"
fi

# Grafana só lê os arquivos de alerta na inicialização
kubectl -n monitoring rollout restart deployment/grafana

if [ "${CARGA:-0}" = "1" ]; then
  echo "==> Gerador de carga"
  kubectl apply -f k8s/opcional/
fi

echo "==> Aguardando rollouts"
kubectl -n calculadora rollout status deployment/cache --timeout=180s
kubectl -n calculadora rollout status deployment/calculadora --timeout=180s
for d in prometheus kube-state-metrics grafana alert-receiver; do
  kubectl -n monitoring rollout status "deployment/$d" --timeout=180s
done
kubectl -n monitoring rollout status daemonset/node-exporter --timeout=180s

echo
kubectl get nodes -o wide
kubectl -n calculadora get deploy,pods,svc,hpa,ingress
kubectl -n monitoring get deploy,ds,pods,svc
cat <<EOF

Pronto! Para acessar (Codespaces/local):
  kubectl -n calculadora port-forward svc/calculadora 3000:80
  kubectl -n monitoring  port-forward svc/grafana     3001:3000   # admin / admin
  kubectl -n monitoring  port-forward svc/prometheus  9090:9090
EOF

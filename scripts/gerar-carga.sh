#!/bin/sh
# Gera tráfego contínuo contra a calculadora para alimentar os gráficos.
#   BASE_URL   endereço da API (padrão http://localhost:3000)
#   ERRO_PCT   % de requisições para /simular-erro (HTTP 500) -> dispara alerta de taxa de erro
#   LENTO_PCT  % de requisições para /simular-lento           -> dispara alerta de latência
#   DURACAO    segundos rodando (0 = para sempre)
BASE_URL="${BASE_URL:-http://localhost:3000}"
ERRO_PCT="${ERRO_PCT:-0}"
LENTO_PCT="${LENTO_PCT:-0}"
DURACAO="${DURACAO:-0}"

echo "Gerando carga em $BASE_URL (erro=${ERRO_PCT}% lento=${LENTO_PCT}%)"
inicio=$(date +%s)
ops="soma sub mult div"
rnd() { echo $(( $(od -An -N2 -tu2 /dev/urandom | tr -d ' ') % $1 )); }   # número aleatório 0..N-1

while true; do
  for op in $ops; do
    # números aleatórios pequenos para ter cache hit e miss
    a=$(rnd 20)
    b=$(rnd 10)
    sorteio=$(rnd 100)

    if [ "$sorteio" -lt "$ERRO_PCT" ]; then
      curl -s -o /dev/null "$BASE_URL/simular-erro"
    elif [ "$sorteio" -lt $((ERRO_PCT + LENTO_PCT)) ]; then
      curl -s -o /dev/null "$BASE_URL/simular-lento?ms=900"
    else
      curl -s -o /dev/null "$BASE_URL/calc?op=$op&a=$a&b=$b"
    fi
  done
  curl -s -o /dev/null "$BASE_URL/historico"
  curl -s -o /dev/null "$BASE_URL/calc?op=pot&a=2&b=2"   # 400 de vez em quando

  if [ "$DURACAO" -gt 0 ] && [ $(( $(date +%s) - inicio )) -ge "$DURACAO" ]; then
    echo "Fim da carga"
    exit 0
  fi
  sleep 0.2
done

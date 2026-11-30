#!/usr/bin/env python3
"""Resumo dos alertas para os prints do CI.

Uso: <logs do alert-receiver> | python3 scripts/prints/alertas.py http://localhost:3001
Mostra o estado de cada regra (API do Grafana) e as notificações que chegaram no webhook.
"""
import base64
import json
import re
import sys
import urllib.request
from collections import Counter

grafana = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3001"
token = base64.b64encode(b"admin:admin").decode()

print("$ curl -u admin:*** " + grafana + "/api/prometheus/grafana/api/v1/rules")
try:
    req = urllib.request.Request(grafana + "/api/prometheus/grafana/api/v1/rules",
                                 headers={"Authorization": "Basic " + token})
    dados = json.load(urllib.request.urlopen(req, timeout=15))
    print(f"{'REGRA':<22}{'ESTADO':<10}{'SEVERIDADE':<12}SAÚDE")
    for grupo in dados["data"]["groups"]:
        for r in grupo["rules"]:
            sev = r.get("labels", {}).get("severity", "")
            erro = r.get("lastError") or ""
            print(f"{r['name']:<22}{r.get('state',''):<10}{sev:<12}{r.get('health','')} {erro}")
except Exception as e:  # noqa: BLE001
    print("erro consultando o Grafana:", e)

def api(caminho):
    req = urllib.request.Request(grafana + caminho, headers={"Authorization": "Basic " + token})
    return json.load(urllib.request.urlopen(req, timeout=15))


print()
print("$ histórico de estados (Grafana /api/annotations?type=alert)")
try:
    import datetime
    for a in sorted(api("/api/annotations?type=alert&limit=100"), key=lambda x: x["time"]):
        hora = datetime.datetime.fromtimestamp(a["time"] / 1000, datetime.timezone(datetime.timedelta(hours=-3)))
        nome = a.get("alertName") or a.get("text", "")[:30]
        print(f"  {hora:%H:%M:%S}  {nome:<20} {a.get('prevState','')} -> {a.get('newState','')}")
except Exception as e:  # noqa: BLE001
    print("erro consultando histórico:", e)

texto = sys.stdin.read().replace('\\"', '"')
alertas = re.findall(r'"status"\s*:\s*"(firing|resolved)"\s*,\s*"labels"\s*:\s*\{\s*"alertname"\s*:\s*"([^"]+)"', texto)
envios = len(re.findall(r'"receiver"\s*:\s*"', texto))
print()
print("$ logs do alert-receiver (webhooks enviados pelo Grafana)")
print(f"notificações recebidas: {envios}")
for (status, nome), n in sorted(Counter(alertas).items()):
    print(f"  {n:>3}x  {status:<9} {nome}")

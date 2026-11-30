#!/usr/bin/env python3
"""Campanha de WhatsApp para os clientes ativos do Mounjaro.

Fluxo em 2 etapas — nada sai sem você ter lido o texto exato:

  1. gerar   → lê os clientes ativos, cria uma variação da mensagem base por
               cliente (IA do Vision), valida os números no WhatsApp e grava
               campanhas/<nome>/preview.json + preview.md (pra ler/editar).
  2. enviar  → SEM --confirmar é dry-run: mostra exatamente o que sairia e um
               código de aprovação. Com --confirmar <código> envia, com
               intervalo aleatório entre mensagens. Retomável: quem já
               recebeu (envios.jsonl) é pulado.

O código de aprovação é o hash do preview.json: se o arquivo mudar depois do
dry-run, o código não bate e o envio é recusado — o que sai é o que foi lido.

Uso (só stdlib, sem dependências):
  python scripts/campanha.py gerar  --campanha natal-2026 --base-arquivo base.txt
  python scripts/campanha.py enviar --campanha natal-2026
  python scripts/campanha.py enviar --campanha natal-2026 --confirmar ab12cd34

Credenciais: SUPABASE_URL/SUPABASE_ANON_KEY do .env; service_role de
.secrets/supabase.env (só pra ler as chaves da Evolution em monjaro.config).
"""
from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
PASTA_CAMPANHAS = RAIZ / "campanhas"

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")  # emojis no console do Windows


# ---------------------------------------------------------------- config ---

def ler_env(caminho: Path) -> dict[str, str]:
    env = {}
    if not caminho.exists():
        return env
    for linha in caminho.read_text(encoding="utf-8").splitlines():
        linha = linha.strip()
        if not linha or linha.startswith("#") or "=" not in linha:
            continue
        k, v = linha.split("=", 1)
        env[k.strip()] = v.split(" #", 1)[0].strip().strip('"').strip("'")
    return env


def carregar_credenciais() -> dict[str, str]:
    env = ler_env(RAIZ / ".env")
    sec = ler_env(RAIZ / ".secrets" / "supabase.env")
    faltando = [k for k in ("SUPABASE_URL", "SUPABASE_ANON_KEY") if not env.get(k)]
    if faltando:
        sys.exit(f"Faltando no .env: {', '.join(faltando)}")
    if not sec.get("service_role"):
        sys.exit("Faltando service_role em .secrets/supabase.env")
    return {
        "url": env["SUPABASE_URL"].rstrip("/"),
        "anon": env["SUPABASE_ANON_KEY"],
        "service": sec["service_role"],
    }


# ------------------------------------------------------------------ http ---

def http(metodo: str, url: str, headers: dict, corpo=None, timeout=30):
    dados = json.dumps(corpo).encode() if corpo is not None else None
    req = urllib.request.Request(url, data=dados, method=metodo, headers=headers)
    if dados is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            texto = r.read().decode("utf-8")
            return r.status, (json.loads(texto) if texto else None)
    except urllib.error.HTTPError as e:
        texto = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(texto)
        except ValueError:
            return e.code, texto
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        # status 0 = sem resposta: no envio isso é "incerto" (pode ter saído)
        return 0, str(e)


def sb_headers(chave: str, escrita=False) -> dict:
    h = {"apikey": chave, "Authorization": f"Bearer {chave}"}
    h["Content-Profile" if escrita else "Accept-Profile"] = "monjaro"
    return h


def clientes_ativos(cred) -> list[dict]:
    st, dados = http(
        "GET",
        f"{cred['url']}/rest/v1/clientes?select=id,nome,contato,perdido_em,created_at,updated_at"
        "&is_active=eq.true&order=nome",
        sb_headers(cred["anon"]),
    )
    if st != 200:
        sys.exit(f"Erro ao ler clientes ({st}): {dados}")
    return dados


def config_evolution(cred) -> dict[str, str]:
    st, dados = http(
        "GET",
        f"{cred['url']}/rest/v1/config?select=chave,valor"
        "&chave=in.(evolution_url,evolution_instance,evolution_apikey)",
        sb_headers(cred["service"]),
    )
    if st != 200:
        sys.exit(f"Erro ao ler monjaro.config ({st}) — migration 023 aplicada?")
    cfg = {d["chave"]: d["valor"] for d in dados}
    if len(cfg) != 3:
        sys.exit("monjaro.config sem as 3 chaves da Evolution")
    return {"url": cfg["evolution_url"].rstrip("/"),
            "inst": cfg["evolution_instance"], "key": cfg["evolution_apikey"]}


# -------------------------------------------------------------------- ia ---

# A campanha vai sem nome e sem preço: se a IA inventar placeholder, valor
# ou saudação nominal, a variação é descartada e tentamos de novo.
PROIBIDO = re.compile(
    r"[\[\]{}<>]|R\$|\d|\bnome\b|https?://|www\.|[\x00-\x08\x0b-\x1f\x7f]"
    # rede de segurança pra anglicismos que o modelo já deixou escapar
    r"|\b(merchandise|stock|delivery|ready|sale|special|products?|offer|deal|christmas)\b",
    re.IGNORECASE,
)


def limpar_ia(texto: str) -> str:
    texto = re.sub(r"<think>.*?</think>", "", texto, flags=re.DOTALL).replace("\r\n", "\n").strip()
    if len(texto) >= 2 and texto[0] in "\"“'" and texto[-1] in "\"”'":
        texto = texto[1:-1].strip()
    return texto


def variar(cred, base: str, tentativas=3) -> tuple[str, bool]:
    """Devolve (texto, veio_da_ia). Fallback = texto base."""
    for _ in range(tentativas):
        st, req_id = http("POST", f"{cred['url']}/rest/v1/rpc/iniciar_reescrita_campanha",
                          sb_headers(cred["service"], escrita=True), {"p_base": base})
        if st != 200:
            print(f"    IA indisponível ({st}): {req_id}")
            break
        texto = None
        for _ in range(40):  # ~40s
            time.sleep(1)
            st, texto = http("POST", f"{cred['url']}/rest/v1/rpc/checar_resposta_ia",
                             sb_headers(cred["service"], escrita=True),
                             {"p_request_id": req_id})
            if st != 200 or texto:
                break
        if st != 200 or not texto:
            continue
        texto = limpar_ia(texto)
        manteve_negrito = "*" not in base or texto.count("*") >= 2
        if (texto and manteve_negrito and not PROIBIDO.search(texto)
                and len(texto) <= len(base) * 2):
            return texto, True
    return base, False


# -------------------------------------------------------------- whatsapp ---

def normalizar(contato: str) -> str:
    numero = re.sub(r"\D", "", contato or "")
    if 10 <= len(numero) <= 11:
        numero = "55" + numero  # sem DDI → Brasil (mesma regra do enviar_followups)
    return numero


# clientes é gravável pela anon key (pública no browser): o destinatário é
# dado de baixa confiança. Só aceitamos celular BR e um JID canônico.
NUMERO_BR = re.compile(r"55[1-9]{2}\d{8,9}")
JID_OK = re.compile(r"(\d{10,15})@s\.whatsapp\.net")


def seguro(texto) -> str:
    """Neutraliza caracteres de controle/markdown de campos vindos do banco
    antes de exibir no terminal ou no preview.md (o que você aprova tem que
    ser o que você vê)."""
    texto = re.sub(r"[\x00-\x1f\x7f​-‏‪-‮⁦-⁩]", " ", str(texto or ""))
    return re.sub(r"[#*_`<>\[\]|]", "", texto).strip()


def recente(c: dict, dias=7) -> bool:
    limite = datetime.now().astimezone().timestamp() - dias * 86400
    for campo in ("created_at", "updated_at"):
        try:
            if datetime.fromisoformat(c.get(campo) or "").timestamp() >= limite:
                return True
        except ValueError:
            return True  # data ilegível também merece conferência
    return False


def checar_whatsapp(evo, numeros: list[str]) -> dict[str, dict]:
    """Pergunta à Evolution quais números têm WhatsApp e qual o JID real
    (resolve o caso do 9º dígito sem a gente assumir nada)."""
    st, dados = http("POST", f"{evo['url']}/chat/whatsappNumbers/{evo['inst']}",
                     {"apikey": evo["key"]}, {"numbers": numeros}, timeout=60)
    if st not in (200, 201) or not isinstance(dados, list):
        sys.exit(f"Erro ao validar números na Evolution ({st}): {dados}")
    return {re.sub(r"\D", "", str(d.get("number", ""))): d for d in dados}


# ------------------------------------------------------------- arquivos ---

def pasta(campanha: str) -> Path:
    if not re.fullmatch(r"[a-z0-9][a-z0-9_-]*", campanha):
        sys.exit("Nome de campanha: só minúsculas, números, - e _")
    return PASTA_CAMPANHAS / campanha


def codigo_aprovacao(preview: Path) -> str:
    return hashlib.sha256(preview.read_bytes()).hexdigest()[:8]


def ler_log(log: Path) -> tuple[set[str], set[str]]:
    """(enviados, incertos). 'pendente' sem desfecho = processo morreu no meio
    do envio; junto com status 0 (timeout) vira incerto: pode ter saído, então
    NÃO reenvia sozinho — você confere no WhatsApp e decide."""
    if not log.exists():
        return set(), set()
    estado: dict[str, str] = {}
    for linha in log.read_text(encoding="utf-8").splitlines():
        reg = json.loads(linha)
        estado[reg["cliente_id"]] = reg.get("estado", "ok" if reg.get("ok") else "falhou")
    enviados = {k for k, v in estado.items() if v == "ok"}
    incertos = {k for k, v in estado.items() if v in ("pendente", "incerto")}
    return enviados, incertos


def registrar(log: Path, it: dict, estado: str, **extra):
    with log.open("a", encoding="utf-8") as f:
        f.write(json.dumps({"cliente_id": it["cliente_id"], "nome": it["nome"],
                            "destino": it["destino"], "estado": estado,
                            "em": datetime.now().isoformat(timespec="seconds"), **extra},
                           ensure_ascii=False) + "\n")


def escrever_md(destino: Path, campanha: str, base: str, itens: list[dict]):
    linhas = [f"# Campanha {campanha}", "", "## Mensagem base", "", base, "",
              f"## Prévia por cliente ({len(itens)})", ""]
    for i, it in enumerate(itens, 1):
        nome, dest = seguro(it["nome"]), it.get("destino") or it["numero"]
        if it.get("duplicado_de"):
            linhas += [f"### {i}. {nome} · {dest} — _mesmo destino de "
                       f"{seguro(it['duplicado_de'])}: não recebe de novo_", ""]
            continue
        flags = []
        if not it["enviavel"]:
            flags.append(f"PULADO: {it['motivo']}")
        if it.get("recente"):
            flags.append("⚠ CADASTRO CRIADO/ALTERADO NOS ÚLTIMOS 7 DIAS — confira o número")
        if not it["ia"]:
            flags.append("texto base (IA falhou)")
        if it["perdido"]:
            flags.append("perdido")
        extra = f" — _{'; '.join(flags)}_" if flags else ""
        linhas += [f"### {i}. {nome} · {dest}{extra}", "", it["mensagem"], ""]
    destino.write_text("\n".join(linhas), encoding="utf-8")


# ------------------------------------------------------------- comandos ---

def cmd_gerar(a):
    destino = pasta(a.campanha)
    preview = destino / "preview.json"
    if preview.exists() and not a.sobrescrever:
        sys.exit(f"{preview} já existe — use --sobrescrever pra gerar de novo")
    base = (Path(a.base_arquivo).read_text(encoding="utf-8") if a.base_arquivo else a.base or "").strip()
    if not base:
        sys.exit("Informe --base ou --base-arquivo")

    cred = carregar_credenciais()
    evo = config_evolution(cred)
    clientes = clientes_ativos(cred)
    if a.limite:
        clientes = clientes[: a.limite]
    print(f"{len(clientes)} clientes ativos. Validando números no WhatsApp...")

    numeros = [normalizar(c["contato"]) for c in clientes]
    validos = [n for n in dict.fromkeys(numeros) if NUMERO_BR.fullmatch(n)]
    wa = checar_whatsapp(evo, validos) if validos else {}

    # Dedup pelo destino REAL (JID resolvido): dois cadastros que caem no
    # mesmo WhatsApp (casal, 8 vs 9 dígitos) recebem UMA mensagem só.
    dono_do_destino: dict[str, str] = {}
    itens = []
    for i, (c, numero) in enumerate(zip(clientes, numeros), 1):
        info = wa.get(numero, {})
        m = JID_OK.fullmatch(str(info.get("jid") or ""))
        if not NUMERO_BR.fullmatch(numero):
            destino_num, motivo = None, "número fora do padrão de celular BR"
        elif not info.get("exists") or not m:
            destino_num, motivo = None, "sem WhatsApp"
        else:
            destino_num, motivo = m.group(1), None
        duplicado_de = dono_do_destino.get(destino_num) if destino_num else None
        if destino_num:
            dono_do_destino.setdefault(destino_num, c["nome"])
        if duplicado_de or not destino_num:
            texto, da_ia = "", False
        else:
            print(f"  [{i}/{len(clientes)}] {seguro(c['nome'])}: gerando variação...")
            texto, da_ia = variar(cred, base)
        itens.append({
            "cliente_id": c["id"], "nome": c["nome"], "numero": numero,
            "destino": destino_num, "enviavel": bool(destino_num), "motivo": motivo,
            "duplicado_de": duplicado_de,
            "recente": recente(c),
            "perdido": bool(c.get("perdido_em")),
            "ia": da_ia, "mensagem": texto,
        })

    destino.mkdir(parents=True, exist_ok=True)
    preview.write_text(json.dumps({"campanha": a.campanha, "base": base, "itens": itens},
                                  ensure_ascii=False, indent=2), encoding="utf-8")
    escrever_md(destino / "preview.md", a.campanha, base, itens)

    pulados = sum(not it["enviavel"] for it in itens)
    sem_ia = sum(it["enviavel"] and not it["ia"] and not it["duplicado_de"] for it in itens)
    recentes = sum(it["recente"] and it["enviavel"] for it in itens)
    print(f"\nPrévia: {destino / 'preview.md'}")
    print(f"Edite mensagens em {preview} se quiser. Pulados: {pulados} · "
          f"texto base (IA falhou): {sem_ia} · cadastros recentes p/ conferir: {recentes}")
    print(f"Próximo passo (dry-run): python scripts/campanha.py enviar --campanha {a.campanha}")


def cmd_enviar(a):
    destino = pasta(a.campanha)
    preview = destino / "preview.json"
    if not preview.exists():
        sys.exit(f"{preview} não existe — rode 'gerar' antes")
    dados = json.loads(preview.read_text(encoding="utf-8"))
    log = destino / "envios.jsonl"
    feitos, incertos = ler_log(log)
    itens = dados["itens"]
    fila = [it for it in itens
            if it["enviavel"] and not it.get("duplicado_de")
            and it["cliente_id"] not in feitos | incertos]
    pulados = [it for it in itens if not it["enviavel"]]
    duplicados = [it for it in itens if it.get("duplicado_de")]
    invalidas = [it for it in fila if not it["mensagem"].strip()
                 or not JID_OK.fullmatch(f"{it['destino']}@s.whatsapp.net")
                 or re.search(r"[\x00-\x08\x0b-\x1f\x7f]", it["mensagem"])]
    if invalidas:
        sys.exit("Mensagem vazia/inválida ou destino inválido para: "
                 + ", ".join(seguro(v["nome"]) for v in invalidas))
    codigo = codigo_aprovacao(preview)
    mn, mx = a.intervalo

    if not a.confirmar:
        print(f"DRY-RUN — nada foi enviado. Campanha {a.campanha}\n")
        for i, it in enumerate(fila, 1):
            alerta = "  ⚠ CADASTRO RECENTE — CONFIRA O NÚMERO" if it.get("recente") else ""
            print(f"--- {i}. {seguro(it['nome'])} · destino +{it['destino']}{alerta}\n{it['mensagem']}\n")
        recentes = [it for it in fila if it.get("recente")]
        if recentes:
            print("⚠ Criados/alterados nos últimos 7 dias (confira número antes de aprovar): "
                  + ", ".join(f"{seguro(r['nome'])} (+{r['destino']})" for r in recentes))
        if pulados:
            print("Pulados: " + ", ".join(f"{seguro(p['nome'])} ({p['motivo']})" for p in pulados))
        if duplicados:
            print("Mesmo destino (pulados): " + ", ".join(
                f"{seguro(d['nome'])} = {seguro(d['duplicado_de'])}" for d in duplicados))
        if feitos:
            print(f"Já enviados antes (pulados): {len(feitos)}")
        if incertos:
            print("ENVIO INCERTO (não serão reenviados — confira no WhatsApp): "
                  + ", ".join(seguro(it["nome"]) for it in itens if it["cliente_id"] in incertos))
        print(f"\nA enviar: {len(fila)} · intervalo {mn}-{mx}s · "
              f"duração estimada ~{len(fila) * (mn + mx) // 2 // 60} min")
        print(f"Código de aprovação: {codigo}")
        print(f"Pra enviar: python scripts/campanha.py enviar --campanha {a.campanha} --confirmar {codigo}")
        return

    if a.confirmar != codigo:
        sys.exit("Código não confere: o preview.json mudou desde o dry-run. Rode o dry-run de novo.")

    cred = carregar_credenciais()
    evo = config_evolution(cred)
    st, estado = http("GET", f"{evo['url']}/instance/connectionState/{evo['inst']}", {"apikey": evo["key"]})
    if (estado or {}).get("instance", {}).get("state") != "open":
        sys.exit(f"Instância {evo['inst']} não está conectada: {estado}")

    print(f"Enviando {len(fila)} mensagens. Ctrl+C interrompe; rodar de novo retoma.\n")
    for i, it in enumerate(fila, 1):
        # 'pendente' antes do POST: se o processo morrer no meio, o próximo
        # run trata como incerto em vez de reenviar às cegas.
        registrar(log, it, "pendente")
        st, resp = http("POST", f"{evo['url']}/message/sendText/{evo['inst']}",
                        {"apikey": evo["key"]}, {"number": it["destino"], "text": it["mensagem"]})
        estado = "ok" if st in (200, 201) else ("incerto" if st == 0 else "falhou")
        msg_id = (resp.get("key") or {}).get("id") if isinstance(resp, dict) else None
        registrar(log, it, estado, http=st, msg_id=msg_id)
        print(f"  [{i}/{len(fila)}] {seguro(it['nome'])}: "
              f"{estado if estado == 'ok' else f'{estado.upper()} ({st}) {seguro(resp)[:200]}'}")
        if i < len(fila):
            time.sleep(random.uniform(mn, mx))
    print(f"\nFim. Log: {log}")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)

    g = sub.add_parser("gerar", help="gera a prévia por cliente")
    g.add_argument("--campanha", required=True)
    g.add_argument("--base")
    g.add_argument("--base-arquivo")
    g.add_argument("--limite", type=int, help="só os N primeiros (teste)")
    g.add_argument("--sobrescrever", action="store_true")
    g.set_defaults(fn=cmd_gerar)

    e = sub.add_parser("enviar", help="dry-run por padrão; --confirmar <código> envia")
    e.add_argument("--campanha", required=True)
    e.add_argument("--confirmar", metavar="CODIGO")
    e.add_argument("--intervalo", type=int, nargs=2, default=[20, 60], metavar=("MIN", "MAX"))
    e.set_defaults(fn=cmd_enviar)

    a = p.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()

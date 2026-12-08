# CLAUDE.md — Mounjaro

Aplicação pessoal de gestão de vendas de Mounjaro. Controla clientes, pedidos, lotes de compra, estoque e financeiro, com alertas de recompra. Uso exclusivo do operador — **sem multi-tenant, sem Supabase Auth**.

> **Leia este arquivo antes de qualquer tarefa.** Ele é a fonte da verdade do projeto e prevalece sobre o framework herdado em `.claude/context/framework.md`. Detalhes em `.claude/context/*`.

## Contexto

- **Quem usa**: o próprio operador, pelo **celular**, sempre. Mobile first não é preferência — é requisito.
- **Domínio**: revende Mounjaro para amigos. Vende ~50 unidades por ciclo; precisa comprar ≥ 20 por lote para a compra ser viável.
- **O que controla**: clientes (nome, contato, frequência de recompra em dias), pedidos, compras ao fornecedor (lotes), estoque por lote e financeiro (lucro por lote e por cliente).
- **O que NÃO faz**: não é multi-usuário, não cadastra dose por apresentação (produto único — 1 unidade de 4ml). Mensagens saem **só** pelo banco (Evolution API via pg_net), em três lugares: o botão do WhatsApp (texto conferido numa folha e enviado na hora — `business-rules.md` §5), o Follow-up agendado (pg_cron, §6) e a campanha aprovada na tela (§11). Nada sai sem o operador ter visto o texto.

## Stack

| Camada       | Tecnologia                                            |
|--------------|-------------------------------------------------------|
| Frontend     | HTML + CSS + JS **vanilla** (sem framework, sem build) |
| Banco        | **Supabase (Postgres)** — schema `monjaro`            |
| Acesso ao DB | `@supabase/supabase-js` via ESM CDN, **só** em `app/js/db.js` |
| Auth         | Token único `APP_TOKEN` no `.env` — **sem** Supabase Auth |
| Container    | Docker + Docker Compose                               |
| Servidor     | Nginx (serve estático + injeta config + proxy)        |
| Credenciais  | `.env` gitignored — `.env.example` commitado          |

Por que essa stack: ver `.claude/context/decisions.md`. Por que **não** Python/SQL Server/FastAPI (a stack do framework herdado): é um app pessoal de 3 tabelas, mobile-first — a simplicidade de HTML/JS + Supabase ganha. As adaptações estão registradas em `.claude/context/framework.md`.

## Regras do projeto (prevalecem sobre o framework herdado)

- Stack é **HTML/CSS/JS vanilla** — não é Python/FastAPI.
- Banco é **Supabase (Postgres)**, schema `monjaro` — não é SQL Server.
- `app/js/db.js` é a **ÚNICA porta** para o Supabase (equivalente ao `shared/db.py` do framework). Nenhum outro módulo instancia o client.
- **Sem Supabase Auth** — acesso via `APP_TOKEN` comparado de forma constante (sem `===` ingênuo; ver `security.md`).
- **Soft delete** em todas as tabelas operacionais (`is_active = true/false`). **Nunca `DELETE` físico.**
- Migrations numeradas em `sql/NNN_descricao.sql`, sequenciais, idempotentes (`IF NOT EXISTS`).
- `.env` sempre gitignored; `.env.example` sempre commitado.
- Toda variável de ambiente é lida só por `app/js/config.js` — os demais módulos importam de lá.

## Estrutura de arquivos

```
monjaro/
├── CLAUDE.md                   # este arquivo — auto-load, ler primeiro
├── .env                        # secrets — gitignored SEMPRE
├── .env.example                # template sem valores — commitado SEMPRE
├── .gitignore
├── docker-compose.yml
├── nginx/
│   └── nginx.conf
├── sql/
│   ├── 001_schema.sql          # schema monjaro + tabelas + índices + views
│   └── 002_<descricao>.sql     # migrations subsequentes
└── app/
    ├── index.html              # app de 1 arquivo: shell + páginas + modais
    ├── css/
    │   └── style.css           # design tokens + componentes (ver brand.md)
    └── js/
        ├── config.js           # lê env injetada pelo nginx (window.__ENV__)
        ├── db.js               # ÚNICA porta pro Supabase
        ├── auth.js             # login via APP_TOKEN
        ├── main.js             # bootstrap: login, abas, recarga
        ├── ui.js               # folha, toast, linhas, ícones
        ├── dados.js            # leituras compartilhadas
        ├── hoje.js             # tela Hoje (o que fazer agora)
        ├── clientes.js         # Clientes: situação, lista, ficha, cadastro
        ├── pedidos.js          # Vendas: nova venda, detalhe, entregar, recebi
        ├── compras.js          # Estoque: lotes, inventário, fornecedor
        ├── financeiro.js       # Dinheiro: lucro do mês e detalhes
        ├── conciliacao.js      # conferência do Mercado Pago
        ├── followups.js        # WhatsApp na hora, mensagem agendada + IA
        ├── campanhas.js        # mensagem em massa
        └── chart.js            # barras de lucro (SVG)
```

## Schema — `monjaro.*` (resumo; fonte da verdade: `data-model.md` + `sql/001_schema.sql`)

- `clientes` — `nome`, `contato` (WhatsApp), `frequencia` (estimativa opcional; efetiva é calculada do histórico), `dose` (opcional), `perdido_em`/`negociacao_em` (funil), `origem` (maysa|lucas), `anotacao`, `indicado_por` (FK auto-referente — indicações, cadeia multinível).
- `followups` — mensagens agendadas e avulsas: FK `cliente_id`, `data`, `mensagem`, `enviado_em`, `avulso` (enviada na hora pelo botão; envio via Evolution/pg_net). `config` — credenciais (RLS deny; anon não lê).
- `compras` — lotes do fornecedor: `qtd`, `qtd_disp` (decrementa a cada pedido), `custo_total`, `custo_unit`, `pagamento`, `chegada`, `referencia`.
- `pedidos` — venda: FK `cliente_id`, FK `compra_id` (lote de baixa, nullable), `valor`, `pagamento`, `entrega`.

Todas com `id UUID`, `is_active BOOLEAN`, `created_at`, `updated_at`.

## Regras de negócio (detalhe em `business-rules.md`)

| Regra | Detalhe |
|-------|---------|
| Lote mínimo | Alertar se compra `qtd < 20`. |
| Alerta de recompra | Avisar **10 dias** antes de `ultimo_pedido + frequencia` dias. |
| Status do alerta | `atrasado` (passou da data) · `alerta` (≤ 10 dias) · `ok` (> 10 dias). |
| Estoque | `compras.qtd_disp` decrementa ao vincular um pedido ao lote. |
| Lucro por lote | receita dos pedidos **pagos** vinculados (líquida de taxa) − custo do lote; lote com custo 0 (estoque em mãos) fora da view. |
| Conciliação | baixa parcial em `recebimentos`, casamento com o extrato do Mercado Pago confirmado pelo operador, contas a pagar em `pagamentos_lote` (`business-rules.md` §9). |
| Lucro por cliente | receita recebida − custo estimado via lote vinculado. |
| Bonificado | `pedidos.pagamento='bonificado'`: brinde manual (valor 0, baixa estoque, sem receita/a receber). Regra de campanha é do operador. |
| Indicações | `indicado_por` + "Indicações" no Dinheiro (vendas pagas de indicados no mês, diretas/indiretas pela cadeia). |
| Entregas e inventário | venda guarda quem entregou (Lucas/Maysa); venda sem comprador vai para "Não identificado"; contagem física com perda/sobra; lote a caminho fora do livre (`business-rules.md` §10). |
| Soft delete | `is_active = false` — nunca DELETE físico. |

## Interface (detalhe em `ui.md` + `brand.md`)

- **Mobile first**, **dark mode** padrão (paleta roxa — ver `brand.md`).
- **Navegação por tarefa**, 5 abas: **Hoje · Clientes · Vendas · Estoque · Dinheiro**, mais o botão flutuante "+ Venda".
- **Hoje** lista só o que fazer agora: chamar no WhatsApp, mensagens agendadas, entregar, receber, conferir o Mercado Pago, estoque e contagem. O funil arrastável saiu.
- Detalhe e cadastro abrem em **folhas** que sobem de baixo; listas são linhas compactas.

## Diretivas para o Claude

### Sempre
- Ler este `CLAUDE.md` antes de qualquer tarefa.
- Usar `app/js/db.js` — nunca instanciar o client do Supabase em outro lugar.
- Ler env só via `app/js/config.js` — nunca hardcodar URL/chave/token.
- Verificar se uma migration já existe antes de criar nova; numerar sequencialmente.
- Commits semânticos (Conventional Commits), um por unidade lógica.
- Atualizar a seção **Estado atual** ao concluir uma feature.

### Nunca (sem aprovação explícita)
- Adicionar dependência nova (qualquer lib JS além do supabase-js) sem discutir.
- Alterar o schema sem criar migration numerada.
- Fazer `DELETE` físico em tabelas operacionais.
- Commitar `.env` ou qualquer arquivo com credencial.
- Push direto em `main`.
- Criar arquivo `.md` não solicitado.
- Adicionar feature ou refatorar além do escopo da tarefa.

### Ao encontrar ambiguidade
Perguntar **uma vez** com as opções mapeadas — não implementar suposição.

## Decisões recorrentes (não perguntar de novo)

| Decisão | Resposta padrão |
|---------|-----------------|
| ORM ou queries diretas? | Supabase JS client via `app/js/db.js` — sem ORM. |
| Autenticação? | `APP_TOKEN` no `.env` — sem Supabase Auth. |
| Banco? | Supabase (Postgres), schema `monjaro`. |
| Docker? | Docker Compose sempre. |
| Deletar registro? | Nunca — soft delete `is_active = false`. |
| Frontend SPA pesada? | Não — HTML/JS vanilla, 1 `index.html`. |
| Comentários no código? | Apenas o **porquê**, nunca o **quê**. |

## Estado atual

### Specs (concluído nesta convergência)
- [x] CLAUDE.md convergido do chat-export para o Mounjaro
- [x] `.claude/context/*` reescrito para o Mounjaro (framework, architecture, data-model, brand, ui, business-rules, decisions, operations, security, workflow)
- [x] Esqueleto de pastas + `.env.example` + `.gitignore` + `docker-compose.yml` + `nginx/nginx.conf`
- [x] `sql/001_schema.sql` (clientes, compras, pedidos + índices + views)
- [x] Stubs de `app/` (index.html, css/style.css, js/* com docblocks de spec)

### Implementação
- [x] `app/js/config.js` + injeção de env pelo nginx
- [x] `app/js/db.js` (porta única Supabase + helpers list/insert/update/softDelete)
- [x] `app/js/auth.js` (login por APP_TOKEN — digest SHA-256, comparação constante)
- [x] `app/index.html` + `app/css/style.css` (shell mobile, bottom-nav, dark)
- [x] Tela Início (dashboard de alertas + KPIs) — `app/js/inicio.js`
- [x] Tela Clientes (CRUD + WhatsApp + status de recompra)
- [x] Tela Pedidos (CRUD + vínculo a lote + baixa/devolução de estoque)
- [x] Tela Lotes/Compras (CRUD + estoque disponível + aviso lote < 20)
- [x] Tela Financeiro (lucro por lote e por cliente + consolidado)
- [x] `docker compose up` validado servindo o app (nginx não-root, porta 8080 interna)
- [x] Schema aplicado no Supabase real (projeto `mendonca` / lfvjefvbxyrzediqcurt, migration `monjaro_001_schema`; RLS ligada nas 3 tabelas)
- [x] `.env` com credenciais reais (URL + anon key do mendonca, APP_TOKEN gerado)
- [x] Policies RLS: gate simples `anon` (ADR-011; `sql/002` + `sql/003` — anon sem DELETE/TRUNCATE)
- [x] Schema `monjaro` exposto na API (verificado via REST: select/insert/update ok, delete 42501)
- [x] Estorno no funil: Pendente/Pago → Follow-up remove o pedido (confirmação; estoque volta) — `inicio.js`
- [x] Receita só de pedido pago na `v_lucro_por_lote` + lote custo 0 fora (migration `013`)
- [x] Indicações multinível: `indicado_por` (migration `014`), badge/filtro, cadeia no detalhe, seção "Indicações do mês" no Financeiro
- [x] Pedido bonificado (`pagamento='bonificado'`, valor 0 travado) e lote sem pagamento (custo opcional)
- [x] Funil: coluna Follow-up agrupada por data + badge ×N de retomadas + badge de frequência; lista de alertas do Início removida
- [x] Lançamentos avulsos (despesa/receita por cliente), incorporados ao lucro por cliente e ao consolidado (migration `015`)
- [x] Dashboard Financeiro: ticket médio, margem %, variação vs. mês anterior, gráfico de tendência mensal em SVG nativo (`app/js/chart.js`, migration `016`)
- [x] Follow-up com mensagem gerada por IA (trigger + polling `pg_net`/`pg_cron`, fallback pro template original) — migrations `017`/`018`; aguarda o Lucas preencher `monjaro.config.ai_chat_url/ai_chat_token/ai_model` pra ativar
- [x] Campanha de WhatsApp para a base (`scripts/campanha.py`: variação por IA + dry-run com código de aprovação + envio retomável; fora de `followups`) — migrations `023`/`024`; spec em `docs/specs/campanha-whatsapp/`
- [x] Refresh de UX (Início, Clientes, Lotes e modais de cliente/lote/follow-up): indicador de fases no funil, modais com cabeçalho fixo e Salvar fixo, skeleton, estados vazio/erro com ação, alvos de 44px — spec em `docs/specs/ux-refresh/`
- [x] Conciliação financeira (Financeiro → Conciliação): baixa parcial de pedido, fila "A conciliar" com o extrato do Mercado Pago (job `monjaro_mp_sync`, 15 min), contas a pagar dos lotes e alertas de divergência; receita líquida de taxa numa única view — migration `025`, `app/js/conciliacao.js`; spec em `docs/specs/conciliacao-financeira/`

- [x] Interface por tarefa (Hoje · Clientes · Vendas · Estoque · Dinheiro): listas compactas, folhas de detalhe/cadastro, nova venda em uma tela, conferência do Mercado Pago um pagamento por vez (vários pedidos por Pix), quem entregou, cliente "Não identificado", lote a caminho e inventário — migration `027`; HTML/CSS pelo Codex; spec em `docs/specs/redesign-tarefas/`

- [x] Lote em botões na venda e favicon — spec em `docs/specs/lotes-favicon/`
- [x] Mensagem em massa pela tela (Clientes → megafone): público por filtros/um a um, variação por IA, revisão, aprovação digitando a quantidade e envio em fila pelo banco (9h–20h, até 80/dia) — migration `028`, `app/js/campanhas.js`; spec em `docs/specs/campanhas-tela/`

- [x] Botão do WhatsApp envia pela Evolution na hora (folha com texto editável + IA; cliente sai do "Chamar" por 3 dias) — migration `029`; spec em `docs/specs/whatsapp-evolution/`

> Estrutura: além dos módulos spec'ados existem `app/js/main.js` (bootstrap e
> abas), `app/js/ui.js` (folha, toast, linhas, ícones), `app/js/dados.js`
> (leituras compartilhadas), `app/js/hoje.js` (tela Hoje),
> `app/js/followups.js` (mensagem agendada + IA) e `app/js/conciliacao.js`
> (conferência do Mercado Pago). Mapa tela→módulo em `ui.md`.

## Para aprofundar

- **Framework de desenvolvimento** (princípios, regras, diretivas): `.claude/context/framework.md`
- **Arquitetura** (topologia browser→Supabase, nginx, Docker): `.claude/context/architecture.md`
- **Modelo de dados** (schema, índices, decisões por tabela): `.claude/context/data-model.md`
- **Regras de negócio** (alertas, estoque, lucro): `.claude/context/business-rules.md`
- **Interface** (telas, navegação, fluxos): `.claude/context/ui.md`
- **Design system** (paleta, tipografia, componentes, tom de voz): `.claude/context/brand.md`
- **Decisões registradas** (ADRs): `.claude/context/decisions.md`
- **Operação** (Supabase, docker, nginx, deploy): `.claude/context/operations.md`
- **Segurança** (APP_TOKEN, .env, Supabase, exposição da anon key): `.claude/context/security.md`
- **Workflow** (branches, commits, merges): `.claude/context/workflow.md`
- **Variáveis de ambiente**: `.env.example`
- **Schema SQL**: `sql/001_schema.sql`

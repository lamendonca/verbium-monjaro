# Regras de negócio — Mounjaro

Lógica do domínio: alertas de recompra, estoque por lote, lucro e WhatsApp. Substitui o antigo `discovery.md` (que era varredura de rede do projeto herdado e não se aplica aqui). Esta é a "inteligência" do app — implementar exatamente como descrito para os cálculos baterem.

## 1. Alerta de recompra (coração do app)

O operador quer ser avisado **10 dias antes** de o cliente precisar recomprar. A frequência **não é cadastrada obrigatoriamente**: o sistema calcula o ritmo real do cliente a partir do histórico (ADR-013).

**Frequência efetiva** (calculada na view `v_cliente_recompra`, migration `004`):
```
compras (datas distintas de pedidos ativos) >= 2:
  frequencia = ROUND( (MAX(data) - MIN(data)) / (compras - 1) )   -- média dos intervalos
senão:
  frequencia = clientes.frequencia (estimativa manual OPCIONAL; pode ser NULL)
```
A frequência calculada **prevalece** sobre a estimativa — comportamento real vale mais que chute inicial.

**Definições** (datas em dias, sem hora):
```
ultimo_pedido    = MAX(pedidos.data) do cliente (pedidos ativos)
proxima_recompra = ultimo_pedido + frequencia_efetiva   (NULL se não há frequência)
dias_restantes   = proxima_recompra - hoje
```

**Status do alerta:**
| Condição | Status | Cor (brand.md) |
|---|---|---|
| `dias_restantes < 0` | `atrasado` | vermelho (`--danger`) |
| `0 <= dias_restantes <= 10` | `alerta` | amarelo (`--warning`) |
| `dias_restantes > 10` | `ok` | verde (`--success`) |
| comprou 1x e sem estimativa | `sem_padrao` | cinza — "Aguardando 2ª compra" |
| sem nenhum pedido ainda | `sem_pedido` | cinza (`--text-muted`) |

- O status alimenta o **funil** (retomada automática pra Não iniciada, §6) e os badges da tela **Clientes**. A antiga lista "Acionar nos próximos 10 dias" do Início foi removida — a retomada de atendimento vive no funil (coluna Follow-up).
- Clientes `sem_pedido` e `sem_padrao` não entram na retomada automática (não há base para prever).
- "Antecedência" é fixa em **10 dias** (decisão do operador). Se virar configurável, vira env/parametrização — não assumir antes de pedir.

> Fonte de dados: view `monjaro.v_cliente_recompra` (ver `data-model.md`) entrega `ultimo_pedido` e `proxima_recompra`. O cálculo de `dias_restantes` e do status pode ficar no JS (`clientes.js`), usando a data local do dispositivo.

## 2. Estoque por lote

Não há tabela de estoque separada — **o lote (`compras`) é o estoque**. `qtd_disp` é a verdade do disponível.

**Invariantes:**
```
Ao criar lote:                 qtd_disp = qtd
Sempre:                        0 <= qtd_disp <= qtd
```

**Movimentações (feitas em `pedidos.js` ao salvar/editar pedido):**
| Ação | Efeito em `compras.qtd_disp` |
|---|---|
| Vincular pedido a um lote (`compra_id` setado) | `qtd_disp -= pedido.qtd` |
| Desvincular / trocar lote | devolver ao lote antigo (`+= qtd`), debitar do novo |
| Editar `qtd` de pedido já vinculado | ajustar pela diferença |
| Soft delete de pedido vinculado | devolver `qtd_disp += pedido.qtd` |

**Regras de proteção:**
- Não permitir vincular se `qtd_disp < pedido.qtd` (estoque insuficiente) — avisar o operador.
- `compra_id` é opcional: um pedido pode existir sem baixa de lote (ex.: venda avulsa) e ser vinculado depois.

> ⚠️ Sem transações multi-statement no client. Como é single-user, a corrida é improvável, mas implementar o decremento logo após o insert do pedido e, em erro, reverter. Se virar problema, mover para uma função RPC no Postgres (migration futura).

## 3. Lote mínimo viável

- Comprar só é viável a partir de **20 unidades** (o operador vende ~50 e precisa de ≥20 por lote).
- Ao cadastrar um lote com `qtd < 20`, mostrar **aviso não bloqueante** ("Lote abaixo do mínimo viável de 20"). Não impedir — só sinalizar.

## 4. Financeiro

### Custo unitário do lote
```
compras.custo_unit = custo_total / qtd      (calcular na aplicação ao salvar)
```

### Lucro por lote
```
receita_lote = Σ (pedidos.valor − taxa das baixas)  (pedidos ativos do lote E pagamento = 'pago')
lucro_lote   = receita_lote - compras.custo_total
```
Fonte pronta: view `monjaro.v_lucro_por_lote` (migration `013`, receita líquida de taxa desde a `025` — vem de `v_pedido_financeiro`, ver §9). Pendente/parcial ainda **não é receita** (aparece só no "a receber"); bonificado nunca é. Lotes com `custo_total = 0` (estoque em mãos, "sem pagamento") ficam **fora da view** — são só expedição e inflariam o lucro. Lucro de lote ainda não esgotado é parcial (parte do estoque não virou receita) — exibir junto `qtd_disp/qtd` para dar contexto.

### Lucro por cliente
Receita recebida do cliente menos o custo estimado das unidades que ele comprou, via custo unitário do lote de cada pedido, **incorporando os lançamentos avulsos** do cliente (abaixo):
```
receita_cliente = Σ v_pedido_financeiro.receita   (do cliente: só pago, líquido de taxa)
custo_cliente   = Σ (pedido.qtd * custo_unit_do_lote_vinculado)   (só pedidos pagos)
                  -- pedidos sem compra_id: custo desconhecido → tratar como 0
                     e sinalizar "custo não rastreado" na UI
avulso_cliente  = Σ lancamentos.valor WHERE tipo='receita' - Σ lancamentos.valor WHERE tipo='despesa'
lucro_cliente   = receita_cliente - custo_cliente + avulso_cliente
```
Cliente sem nenhum pedido, mas com lançamento avulso, ainda aparece na lista (lucro = só o avulso).
Até a `025` a receita por cliente somava também pedido não pago — o total por cliente não batia com o do lote. Agora lote, mês, cliente e consolidado usam a mesma receita.

### Lançamentos avulsos
Despesa ou receita solta ligada a um cliente, fora do fluxo de pedido/lote (ex.: reembolso, taxa extra) — tabela `monjaro.lancamentos` (migration `015`). Cadastrada na tela Financeiro, sempre com um cliente vinculado. O sinal vem do `tipo` (`receita`/`despesa`); `valor` é sempre positivo no banco. Entra no lucro por cliente (acima) e no consolidado (abaixo) — não afeta `investido`/`recebido`/`a_receber`, que são conceitos específicos de lote/pedido.

### Consolidado (tela Financeiro / KPIs do Início)
```
investido    = Σ compras.custo_total            (lotes ativos)
recebido     = Σ receita (pago, líquido de taxa) + Σ recebido_liquido (parcial)
a_receber    = Σ saldo  (pendente/parcial: valor − baixas)            -- bonificado fora
lucro_total  = Σ lucro_lote (v_lucro_por_lote) + Σ lancamentos.receita - Σ lancamentos.despesa
```
Fonte: `v_pedido_financeiro` (§9). O valor parcial recebido vem das baixas em `recebimentos`.

### Dashboard (KPIs avançados e tendência, migration `016`)
```
ticket_medio = recebido / total de pedidos pagos (histórico completo)
margem       = lucro_total / recebido * 100
variacao     = (lucro_mes_atual - lucro_mes_anterior) / |lucro_mes_anterior| * 100
               -- compara os 2 últimos meses com dado em v_financeiro_mensal,
                  não necessariamente o mês corrente do calendário
```
Fonte da tendência mensal: view `monjaro.v_financeiro_mensal` (receita/custo por mês, mesma regra de `v_lucro_por_lote`). Gráfico renderizado em SVG nativo (`app/js/chart.js`, sem dependência externa) — barras de receita + linha de lucro.

> **Taxa de conversão do funil**: não existe histórico de transição de fase (o funil é derivado do estado atual, §6) — qualquer "taxa de conversão" no dashboard é uma aproximação por estado atual (ex.: clientes com pedido pago / total), não uma conversão real por período. Uma métrica real exigiria uma tabela de eventos de fase — feature futura, não assumir dado que não existe.

### Indicações e bonificação

- `clientes.indicado_por` (migration `014`, FK auto-referente) marca quem trouxe o cliente. A cadeia multinível (A→B→C) é derivada da própria FK — sem estrutura extra.
- **Seção "Indicações do mês"** (tela Financeiro, seletor de mês): conta **qualquer venda paga de cliente indicado** no mês (recorrência inclusa), pela **data do pedido** (não existe data de pagamento). O indicador direto recebe como venda **direta**; os acima dele na cadeia, como **indireta**. Percorrer a cadeia com trava de visitados (ciclo).
- **Pedido bonificado** (`pedidos.pagamento = 'bonificado'`): brinde ao indicador. Valor travado em **R$ 0** no form; baixa estoque normal (o custo real do brinde impacta o lote). Não entra em receita nem em "a receber". Pro funil, bonificado ≙ pago (nada a receber).
- **Não existe regra automática de bonificação** — qual pedido é bonificado é decisão do operador, campanha a campanha. A seção só dá visibilidade: quem gerou venda de indicado e quem já recebeu pedido bonificado no mês ("bonificado ✓").

## 5. WhatsApp (acionamento)

O app **não** envia mensagem automática — só abre o WhatsApp com a mensagem pronta.

**Montagem do link:**
```
numero = só dígitos de cliente.contato; se não tiver DDI, prefixar 55 (Brasil)
texto  = mensagem de recompra (abaixo), URL-encoded
link   = https://wa.me/<numero>?text=<texto>
```

**Mensagem padrão de recompra** (ajustável; manter curto e pessoal):
```
Oi <nome>! Passando pra ver se você já vai querer repor o Mounjaro. 😊
```

- Botão WhatsApp aparece no card do cliente e em cada alerta do Início.
- Validar que `contato` tem dígitos suficientes; se não, desabilitar o botão e sinalizar "contato inválido".

## 6. Funil de vendas (kanban do Início)

Fases **derivadas** dos dados — nenhum estado extra persistido. Por cliente ativo, na ordem:

| Condição (1ª que casar) | Fase |
|---|---|
| **Perdido** (`perdido_em` setado, sem pedido posterior) | **Perdido** (visível por 14 dias; depois sai do funil) |
| **Follow-up pendente** (`followups` com `enviado_em IS NULL`) | **Follow-up** (mensagem automática agendada) |
| Sem nenhum pedido | **Não iniciada** ("novo — em negociação") |
| Último pedido não quitado (`pagamento IN (pendente, parcial)`) | **Pendente pagamento** |
| Último pedido quitado (`pago` ou `bonificado`) e `entrega = aguardando` | **Pago** |
| Último pedido quitado e `entrega = separado` | **Entregar medicação** (fila de entrega) |
| `negociacao_em` ≥ data do último pedido (retomada manual) | **Não iniciada** ("em negociação") |
| Ciclo concluído e recompra `atrasado`/`alerta` | **Não iniciada** (retomada automática, com botão WhatsApp) |
| Ciclo concluído, sem alerta | **Concluído** (descansa até o próximo ciclo) |

> `negociacao_em` é **limpo** ao criar pedido novo (junto com `perdido_em`) e ao mover um card pra fase de pedido — sem isso, retomada e venda no MESMO dia (`negociacao_em >= data`) devolveriam o card concluído pra "Não iniciada".

**Follow-up** (tabela `followups`, migration `007`): mover um card pra cá abre modal de **data + mensagem**. Um job `pg_cron` (`monjaro_followups`, diário às 12:00 UTC ≈ 9h Brasília) chama `monjaro.enviar_followups()`, que envia as mensagens vencidas via **Evolution API** (`pg_net` → `POST /message/sendText/{instance}`) e marca `enviado_em`. Credenciais em `monjaro.config` (`evolution_url`, `evolution_instance`, `evolution_apikey`) — RLS deny, anon não lê. Um followup pendente por cliente; sair da coluna cancela (`is_active=false`); após enviado, o card volta à derivação normal.

**Mensagem reescrita por IA sob demanda** (migrations `019`/`022`, corrige o desenho da `018` que era automático em background — não era o que o operador precisava): no modal de Follow-up, o campo **Data** já vem preenchido com **amanhã** (folga de 1 dia até o cron das 9h). O botão **"✨ Reescrever com IA"** troca o rascunho pelo texto gerado, sem sair do modal:

- O role `anon` tem `statement_timeout = 3s` (guarda de segurança do Supabase, vale pra toda query do app) — curto demais pra esperar uma LLM responder (`SET LOCAL` dentro da função **não** ajuda: o prazo do statement já está fixado no valor de quando ele começou, mudar no meio não estende). Por isso o fluxo é em **duas chamadas RPC rápidas**, não uma só bloqueada:
  1. `monjaro.iniciar_reescrita_ia(rascunho, nome_cliente)` — dispara a chamada à API de chat completions via `pg_net` (fire-and-forget) e devolve o `request_id` na hora (milissegundos).
  2. `monjaro.checar_resposta_ia(request_id)` — o client chama a cada ~1s (até 20x) até vir o texto pronto; cada chamada é uma leitura simples de `net._http_response`, sempre rápida.
- O rascunho digitado vira a base do prompt (a IA varia o texto, não descarta).
- Se a IA não responder a tempo, falhar, ou `monjaro.config` não tiver `ai_chat_url`/`ai_chat_token`/`ai_model`, o botão mostra erro (toast) e **o rascunho original permanece no campo** — o operador decide se tenta de novo ou agenda como está.
- Não há automação em background: só roda quando o operador clica no botão.

- Retomada pro funil é automática via alerta de recompra (§1); inclusão manual acontece ao cadastrar o cliente (entra sem pedido → Não iniciada).
- "Não iniciada" ordena por urgência: atrasados → novos → alertas. "Entregue" ordena do mais recente.

**Perdido** (`clientes.perdido_em`, migration `005`): cliente disse que não quer.
- Marcado no detalhe do cliente (botão "Perdido"); sai dos **alertas** e da retomada automática.
- Fica na coluna Perdido por `PERDIDO_DIAS_VISIVEL = 14` dias (constante em `clientes.js`); depois some do funil, mas continua fora dos alertas.
- Volta ao ciclo com **novo pedido** (pedido com data posterior a `perdido_em` anula o perdido — sem write extra) ou pelo botão **Retomar** (limpa `perdido_em`).

**Arrasto** (mouse: imediato; touch: segurar ~200ms) — cada movimento grava a mudança correspondente:
| Movimento | Efeito |
|---|---|
| qualquer → Perdido | `marcarPerdido` (com confirmação) |
| qualquer → Follow-up | modal de data+mensagem → agenda envio automático |
| Pendente/Pago → Follow-up | confirmação + modal; **salvar o follow-up remove o pedido em aberto** (estoque volta ao lote). Abandonar o modal não remove nada. |
| saiu do Follow-up | cancela o followup pendente, depois aplica o destino |
| Perdido → Não iniciada | `retomarCliente` |
| Entregue → Não iniciada | `marcarNegociacao` (retomada manual) |
| Pendente/Pago → Não iniciada | **remove o pedido em aberto** (confirmação; estoque volta) + `marcarNegociacao` |
| → Pago | `pagamento = pago` + `entrega = aguardando` |
| → Entregar medicação | `pagamento = pago` + `entrega = separado` (bonificado mantém `bonificado`) |
| → Concluído | `pagamento = pago` + `entrega = entregue` (bonificado mantém `bonificado`) |
| → Pendente | correção: `pagamento = pendente` |
| Não iniciada/Perdido → fase de pedido | abre **novo pedido** pré-preenchido (novo ciclo); salvar conclui o movimento |

**Coluna Follow-up**: cards agrupados por data com subcabeçalhos ("Hoje", "Amanhã", "Atrasado · dd/mm", dd/mm) pra enxergar a fila de mensagens. Badge **×N** no card = quantas vezes o cliente voltou ao Follow-up no ciclo atual (linhas de `followups` criadas após o último pedido; N ≥ 2). Todos os cards do funil mostram badge "a cada N dias" quando há frequência (efetiva da view).

## 7. Datas e fuso

- Datas de negócio são **dia** (`DATE`), comparadas no fuso local do dispositivo (operador único, no Brasil).
- "Hoje" = data local do navegador. Não usar UTC para o cálculo de `dias_restantes` (evita erro de ±1 dia).

## 8. Soft delete (reforço)

- "Excluir" qualquer registro = `is_active = false`. Nunca DELETE físico.
- Listas e cálculos consideram só `is_active = true`.
- Soft delete de lote **não** apaga pedidos vinculados; soft delete de pedido vinculado **devolve** estoque ao lote.

## 9. Conciliação financeira (migration `025`)

Objetivo: cada real que entrou ou saiu tem um registro, e os números do Financeiro batem com o extrato do Mercado Pago.

### Baixa de pedido (`recebimentos`)
- Uma baixa = um valor recebido de um pedido. **Parcial permitida**: várias baixas por pedido (ex.: Pix de 750 + 750).
- Manual (dinheiro, outro banco, cartão fora do MP): operador informa valor, data, forma e taxa.
- Casada com o extrato: valor ≤ o que ainda está livre no pagamento do MP; **taxa rateada** pelo valor e **data do extrato** — calculadas pelo banco, não pelo app. Um pagamento do MP pode quitar mais de um pedido (soma das baixas ≤ valor dele).
- Status do pedido só **avança** com a baixa: `pendente → parcial → pago`. Nunca rebaixa um pedido já pago (tiraria o cliente da coluna do funil); a divergência aparece nos alertas.
- Desfazer = soft delete da baixa; o status do pedido não volta sozinho.
- Pedido bonificado não recebe baixa.

### Extrato do Mercado Pago (`mp_pagamentos`)
- Job `monjaro_mp_sync` (pg_cron, a cada 15 min) busca `/v1/payments/search` dos últimos 30 dias (180 na primeira carga) e atualiza status/estornos.
- Só entra o que a conta **recebeu** (`collector_id` = a própria conta). A busca também devolve compras feitas pelo titular — essas ficam fora.
- Nenhum dado do pagador é gravado. O Pix recebido chega **sem nome e sem referência**, então o casamento é sempre confirmado pelo operador.
- Sugestão de pedido: pedidos com valor em aberto, até 45 dias de distância; ordena por diferença de valor e depois por proximidade de data.
- "Não é venda" marca `ignorado` (some da fila; reversível).

### Pedido "pago sem comprovante"
Pedido marcado `pago` sem baixa que cubra o valor. Continua contando como receita (o operador já declarou o pagamento), mas aparece na aba A receber para ser casado com o extrato ou ganhar baixa manual.

### Contas a pagar dos lotes (`pagamentos_lote`)
- `a_pagar = custo_total − pagamentos registrados` para lotes `pendente`/`parcial`. Status do lote avança como o do pedido.
- Lote `sem_pagamento` (estoque em mãos, custo 0) fica fora.

### Divergências (`v_conciliacao_alertas`)
- `recebido_a_mais`: baixas somam mais que o valor do pedido.
- `pago_com_saldo`: pedido pago com baixas que não cobrem o valor.
- `mp_estornado`: pagamento do MP estornado que tem baixa — desfazer a baixa.
- `lote_pago_a_mais`: pagamentos ao fornecedor acima do custo do lote.

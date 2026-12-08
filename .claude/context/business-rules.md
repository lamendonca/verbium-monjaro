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

**Lote a caminho** (`compras.a_caminho`, migration `027`): lote comprado que ainda não chegou. Fica **fora do estoque livre** e da escolha de lote na venda até o operador tocar em "Chegou" (`a_caminho = false`, `chegada = hoje`).

**Escolha do lote na venda:** automática, o lote mais antigo que já chegou e tem estoque; o operador pode trocar.

**Ajuste de inventário** (`ajustes_estoque`, §10): perda ou sobra lançada a partir de uma contagem. O trigger move `qtd_disp` no mesmo statement.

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
Despesa ou receita solta ligada a um cliente, fora do fluxo de pedido/lote (ex.: reembolso, taxa extra) — tabela `monjaro.lancamentos` (migration `015`). Cadastrada na tela Dinheiro ("Despesas e receitas avulsas"), sempre com um cliente vinculado. O sinal vem do `tipo` (`receita`/`despesa`); `valor` é sempre positivo no banco. Entra no lucro por cliente (acima) e no consolidado (abaixo) — não afeta `investido`/`recebido`/`a_receber`, que são conceitos específicos de lote/pedido.

### Consolidado (tela Dinheiro → "Desde o início")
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
Fonte da tendência mensal: view `monjaro.v_financeiro_mensal` (receita/custo por mês, mesma regra de `v_lucro_por_lote`). Gráfico em SVG nativo (`app/js/chart.js`, sem dependência externa): barras de lucro dos últimos 6 meses, com o mês selecionado em destaque. Na tela Dinheiro, o lucro do mês soma os lançamentos avulsos do mês; no Hoje, aparece o lucro do mês corrente (ou do anterior, enquanto o mês não tem venda paga).

> **Taxa de conversão do funil**: não existe histórico de transição de fase (o funil é derivado do estado atual, §6) — qualquer "taxa de conversão" no dashboard é uma aproximação por estado atual (ex.: clientes com pedido pago / total), não uma conversão real por período. Uma métrica real exigiria uma tabela de eventos de fase — feature futura, não assumir dado que não existe.

### Indicações e bonificação

- `clientes.indicado_por` (migration `014`, FK auto-referente) marca quem trouxe o cliente. A cadeia multinível (A→B→C) é derivada da própria FK — sem estrutura extra.
- **"Indicações"** (tela Dinheiro, detalhes do mês selecionado): conta **qualquer venda paga de cliente indicado** no mês (recorrência inclusa), pela **data do pedido** (não existe data de pagamento). O indicador direto recebe como venda **direta**; os acima dele na cadeia, como **indireta**. Percorrer a cadeia com trava de visitados (ciclo).
- **Pedido bonificado** (`pedidos.pagamento = 'bonificado'`): brinde ao indicador. Valor travado em **R$ 0** no form; baixa estoque normal (o custo real do brinde impacta o lote). Não entra em receita nem em "a receber". Para "Receber", bonificado ≙ pago (nada a receber).
- **Não existe regra automática de bonificação** — qual pedido é bonificado é decisão do operador, campanha a campanha. A seção só dá visibilidade: quem gerou venda de indicado e quem já recebeu pedido bonificado no mês ("bonificado ✓").

## 5. WhatsApp (acionamento)

O botão de WhatsApp (Hoje, lista de Clientes e ficha) **envia pela Evolution, na hora** (migration `029`): abre uma folha com a mensagem padrão editável (e "✨ Reescrever com IA"); o operador confere e toca "Enviar pelo WhatsApp". O banco (`enviar_whatsapp_agora`) resolve o número pelo cadastro e manda via `pg_net`; o app consulta `status_whatsapp` por até ~8s e avisa "enviada", "a caminho" ou o código da falha. Nunca reenvia sozinho.
- Limites: texto ≤ 1500, 1 envio por cliente por minuto, 60 avulsos por dia.
- O envio fica em `followups` com `avulso = true` (histórico; não conta como agendada).
- **Depois de enviada, o cliente sai do "Chamar" por 3 dias** ("mensagem enviada em dd/mm"); se não comprar, volta. Só conta envio confirmado pela Evolution ou ainda aguardando resposta; recusado (`falhou`) ou sem resposta em 10 min (`incerta`) mantém o cliente no "Chamar" (migration `030`, job `monjaro_whatsapp_status` a cada minuto).
- A folha mantém "Abrir conversa" (link wa.me abaixo) para conversar ou quando a Evolution falhar.

Os três envios são sempre feitos pelo banco, nunca pelo app: o botão (acima), o follow-up agendado (§6) e a campanha (§11).

**Montagem do link "Abrir conversa":**
```
numero = só dígitos de cliente.contato; se não tiver DDI, prefixar 55 (Brasil)
texto  = mensagem de recompra (abaixo), URL-encoded
link   = https://wa.me/<numero>?text=<texto>
```

**Mensagem padrão de recompra** (ajustável; manter curto e pessoal):
```
Oi <nome>! Passando pra ver se você já vai querer repor o Mounjaro. 😊
```

- Botão WhatsApp aparece na ficha do cliente e em cada linha de "Chamar" (Hoje e Clientes).
- Validar que `contato` tem dígitos suficientes; se não, desabilitar o botão e sinalizar "contato inválido".

## 6. Situação do cliente (telas Hoje e Clientes)

O antigo funil arrastável (kanban) saiu na reorganização por tarefa (`docs/specs/redesign-tarefas/`). A situação de cada cliente é **derivada** dos dados, sem estado extra, por `situacaoCliente()` em `clientes.js`. Vale a primeira condição que casar:

| Condição | Situação | Onde aparece |
|---|---|---|
| `perdido_em` setado, sem pedido posterior | **perdido** ("não quis em dd/mm") | filtro Perdidos |
| Follow-up pendente (`followups.enviado_em IS NULL`) | em dia ("mensagem em dd/mm") | Hoje → Mensagens agendadas |
| Último pedido não quitado ou não entregue | em dia ("venda em andamento") | Hoje → Entregar/Receber |
| Mensagem avulsa (botão do WhatsApp) há menos de 3 dias | em dia ("mensagem enviada em dd/mm") | filtro Em dia |
| `negociacao_em` ≥ data do último pedido (ou sem pedido) | **chamar** ("negociando R$ X") | Hoje → Chamar |
| Recompra `atrasado` | **chamar** ("atrasado N d") | Hoje → Chamar |
| Recompra `alerta` (≤ 10 dias) | **chamar** ("recompra em N d") | Hoje → Chamar |
| Sem pedido / sem ritmo ainda | **novo** | filtro Novos |
| Recompra `ok` | em dia ("recompra em N d") | filtro Em dia |

- "Chamar" ordena por urgência: atrasados (mais atrasado primeiro) → negociando → alertas. O número aparece no ícone da aba Clientes.
- O cliente **"Não identificado"** (`clientes.generico`, §10) nunca entra nessas listas.

**Ações na ficha do cliente** (folha): WhatsApp, nova venda, agendar mensagem, cancelar mensagem agendada, marcar/encerrar negociação, "Não quer agora" (perdido, cancela a mensagem agendada) e "Retomar".
- `negociacao_em` e `perdido_em` são **limpos** ao criar venda nova.
- Remover uma venda (na edição) devolve o estoque **e desfaz as baixas dela** (senão viram "baixa em pedido inválido" nos alertas).

**Follow-up** (tabela `followups`, migration `007`): agendado pela ficha do cliente (modal de data + mensagem, data padrão amanhã). Um job `pg_cron` (`monjaro_followups`, diário às 12:00 UTC ≈ 9h Brasília) chama `monjaro.enviar_followups()`, que envia as mensagens vencidas pela **Evolution API** e marca `enviado_em`. Credenciais em `monjaro.config` (RLS deny, anon não lê). Um follow-up pendente por cliente.

**Mensagem reescrita por IA sob demanda** (migrations `019`/`022`): o botão **"✨ Reescrever com IA"** do modal troca o rascunho pelo texto gerado.
- O role `anon` tem `statement_timeout = 3s`, curto demais para esperar a LLM. Por isso são **duas chamadas RPC rápidas**: `monjaro.iniciar_reescrita_ia(rascunho, nome)` devolve o `request_id` na hora, e `monjaro.checar_resposta_ia(request_id)` é consultada a cada ~1s (até 20x).
- Se a IA falhar ou não estiver configurada (`ai_chat_url`/`ai_chat_token`/`ai_model`), o rascunho original permanece.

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
- Status do pedido só **avança** com a baixa: `pendente → parcial → pago`. Nunca rebaixa um pedido já pago; a divergência aparece nos alertas.
- Desfazer = soft delete da baixa; o status do pedido não volta sozinho. O "Desfazer" do aviso logo após ligar (conferência ou "Recebi") devolve também o status anterior.
- Pedido bonificado não recebe baixa.

### Extrato do Mercado Pago (`mp_pagamentos`)
- Job `monjaro_mp_sync` (pg_cron, a cada 15 min) busca `/v1/payments/search` dos últimos 30 dias (180 na primeira carga) e atualiza status/estornos.
- Só entra o que a conta **recebeu** (`collector_id` = a própria conta). A busca também devolve compras feitas pelo titular — essas ficam fora.
- Nenhum dado do pagador é gravado. O Pix recebido chega **sem nome e sem referência**, então o casamento é sempre confirmado pelo operador.
- **Conferência um por vez** (folha "Conferir Mercado Pago", aberta no Hoje, Vendas ou Dinheiro): cada pagamento mostra até 4 vendas sugeridas (em aberto, até 45 dias de distância, por diferença de valor e depois por proximidade de data).
  - A de **valor igual** já vem marcada.
  - Sem valor igual, se **duas vendas somam o valor**, as duas vêm marcadas ("juntas fecham o valor").
  - Dá para marcar várias, buscar outra venda pelo nome, pular, ou marcar "Não é venda" (`ignorado`, reversível em Dinheiro).
  - Confirmar cria uma baixa por venda marcada, na ordem marcada, até esgotar o pagamento. Se uma falhar, as já criadas são desfeitas (tudo ou nada).

### Pedido "pago sem comprovante"
Pedido marcado `pago` sem baixa que cubra o valor. Continua contando como receita (o operador já declarou o pagamento) e aparece como opção na conferência do Mercado Pago. Venda paga em dinheiro já nasce com a baixa manual, então não fica pendente de comprovante.

### Contas a pagar dos lotes (`pagamentos_lote`)
- `a_pagar = custo_total − pagamentos registrados` para lotes `pendente`/`parcial`. Status do lote avança como o do pedido.
- Lote `sem_pagamento` (estoque em mãos, custo 0) fica fora.

### Divergências (`v_conciliacao_alertas`)
- `recebido_a_mais`: baixas somam mais que o valor do pedido.
- `pago_com_saldo`: pedido pago com baixas que não cobrem o valor.
- `mp_estornado`: pagamento do MP estornado que tem baixa — desfazer a baixa.
- `lote_pago_a_mais`: pagamentos ao fornecedor acima do custo do lote.

## 10. Entregas, venda sem cliente e inventário (migration `027`)

Duas pessoas entregam (Lucas e Maysa), e parte das entregas não era registrada: o estoque do app divergia do físico.

### Quem entregou (`pedidos.entregue_por`)
- `lucas` ou `maysa`. Pedido ao marcar a entrega ("Entreguei" → escolher quem) e na venda já entregue. O app lembra a última escolha neste aparelho.
- Opcional: vendas antigas ficam sem a informação ("não informado").

### Venda sem cliente (`clientes.generico`)
- Um único cliente **"Não identificado"** (criado pela 027, sem WhatsApp) para venda cujo comprador ninguém sabe.
- A venda entra normalmente (baixa o estoque). Se foi paga pelo Mercado Pago, fica "pago sem comprovante" e aparece como opção na conferência para ser casada com o Pix certo.
- Fica fora das listas de clientes, dos alertas, do WhatsApp e da escolha de indicador.

### Inventário (`inventarios` + `ajustes_estoque`)
- **Contar estoque** (tela Estoque, Ajustes ou aviso no Hoje): o operador informa quantas ampolas existem de fato, somando as dele e as da Maysa. O app grava a contagem com o que esperava (`qtd_sistema` = soma de `qtd_disp` dos lotes que já chegaram).
- Diferença zero: só registra. Diferença ≠ 0: o operador decide entre
  - registrar a venda que faltou (pode ser "Não identificado");
  - lançar **perda** (sai dos lotes com estoque, do mais novo para o mais antigo; o custo continua no lote, sem receita);
  - lançar **sobra** (volta aos lotes com espaço, do mais novo);
  - decidir depois (a contagem fica no histórico).
- O ajuste é desfeito por soft delete (`is_active = false`); o trigger devolve o `qtd_disp`. Lote e quantidade de um ajuste não mudam depois de gravados.
- Hoje mostra o aviso "Contar o estoque" quando nunca houve contagem ou a última tem mais de 30 dias.

## 11. Mensagem em massa (campanha, migration `028`)

Substitui o script `scripts/campanha.py` nas próximas campanhas; o Natal 2026 saiu pelo script.

- **Montar** (Clientes → megafone, Ajustes ou aviso no Hoje):
  - nome e mensagem base;
  - público: todos os ativos, por situação (Chamar, Em dia, Novos, Perdidos), por origem e/ou um a um.
  - Cliente sem WhatsApp válido (55 + DDD + 8 ou 9 dígitos) não pode ser marcado. O "Não identificado" nunca entra.
- **IA:** uma variação por cliente (`iniciar_reescrita_campanha`, prompt da `024`: pt-BR, sem nome, sem preço, *negrito* preservado). Se a IA não responder, fica o texto base. O operador lê cada mensagem e pode editar, pedir "outra versão" ou tirar o cliente.
- **Aprovar:** o operador digita a quantidade de mensagens; `aprovar_campanha` confere a contagem. O número de cada mensagem vem do cadastro na hora da aprovação. Número inválido e WhatsApp repetido entre cadastros ficam de fora ("não vai").
- **Enviar:** job `monjaro_campanhas` (pg_cron, a cada minuto) → `enviar_campanhas()`.
  - Uma mensagem por vez, pela Evolution.
  - Intervalo irregular de cerca de 1 a 3 min (sorteio pula minutos).
  - Só das 9h às 20h (Brasília), até 80 por dia, uma campanha enviando por vez.
  - Status: na fila → enviando → enviada / falhou.
  - Mensagem sem resposta em 10 min vira "sem confirmação" e **não é reenviada**.
- **Controle:** pausar, retomar e cancelar (`mudar_status_campanha`). Rascunho pode ser excluído; depois de aprovada, a campanha não muda mais (trigger `proteger_campanha`).
- A campanha **não** grava em `followups` (não mistura com a mensagem agendada de cada cliente).

# Spec — Conciliação financeira

## Problema
- **Os números não batiam entre as telas.** O lucro por cliente somava pedidos não pagos; o lote e o consolidado, não.
- **O status `pago` era só uma declaração.** Não havia registro de quanto entrou, quando, nem por qual meio.
- **Pagamento parcial não existia.** Pedido `parcial` contava o valor inteiro como "a receber".
- **O fornecedor não tinha contas a pagar.** O lote tinha só um status, sem os pagamentos.
- **Taxas do Mercado Pago não eram descontadas** da receita.

## Decisões (aprovadas pelo operador)
- Banco: **Mercado Pago**. O extrato é lido pela API (`/v1/payments/search`). O token fica em `monjaro.config`, gravado pelo próprio operador.
- Escopo: números que não batem, baixa de pagamento, conferência com o extrato e contas a pagar dos lotes.
- O lucro é calculado sobre o valor **líquido** de taxa.
- Fase 2 (fora deste escopo): gerar a cobrança no Mercado Pago com referência do pedido e webhook, para casar sem intervenção.

## Descoberta que moldou o desenho
O Pix recebido chega sem nome do pagador, sem descrição e sem referência. Por isso:
- não existe casamento automático confiável;
- o app **sugere** o pedido por valor e data, e o operador confirma com um toque.

A busca da API também devolve as compras feitas pelo titular (Mercado Livre). O filtro é `collector_id` igual à própria conta.

## Solução
- **Banco** (`sql/025_conciliacao.sql`): tabelas, triggers, sincronizador e views. As regras estão em `.claude/context/business-rules.md` §9 e o schema em `data-model.md`.
- **Tela** (Financeiro → Conciliação, `app/js/conciliacao.js`):
  - status da última leitura do extrato;
  - alertas de divergência;
  - KPIs *A conciliar*, *A receber* e *Contas a pagar*;
  - abas:
    - **A conciliar:** pagamentos do extrato com até 3 sugestões de pedido, "Outro pedido" e "Não é venda";
    - **A receber:** pedidos pendentes ou parciais e pedidos pagos sem comprovante, com "Dar baixa" manual;
    - **A pagar:** lotes com saldo, com "Pagar";
    - **Conciliado:** baixas do mês com bruto, taxas e líquido, e "Desfazer".
- **Financeiro:** o consolidado e o lucro por cliente passam a ler a mesma view (`v_pedido_financeiro`) que o lote e a tendência mensal.

## Fora do escopo
- Cobrança gerada pelo app e webhook (fase 2).
- Saídas da conta do Mercado Pago (pagamento ao fornecedor por Pix). A busca de pagamentos não traz o que a conta pagou, então o pagamento ao fornecedor é registrado à mão.

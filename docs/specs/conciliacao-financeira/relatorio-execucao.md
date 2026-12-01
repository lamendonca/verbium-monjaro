# Relatório de execução — Conciliação financeira

Data: 2026-12-01 · Branches: `feat/conciliacao-financeira` (schema, já na main) e `feat/conciliacao-tela`

## Entregue
- **`sql/025_conciliacao.sql`** (aplicada pelo operador):
  - recebimentos, pagamentos ao fornecedor e espelho do extrato do Mercado Pago;
  - sincronizador `pg_cron` a cada 15 min;
  - views com uma única regra de receita (líquida de taxa).
- **`sql/026_conciliacao_ajustes.sql`** (**pendente de aplicação**): correções da revisão de segurança e integridade (abaixo).
- **`app/js/conciliacao.js`** + seção Conciliação no Financeiro:
  - KPIs e alertas de divergência;
  - abas A conciliar, A receber, A pagar e Conciliado;
  - modais de baixa e de pagamento ao fornecedor.
- **`financeiro.js`:** consolidado e lucro por cliente leem a mesma view do lote e do mês. Corrige o lucro por cliente, que somava pedido não pago.

## Validação
- **Sincronização real:** 15 recebimentos importados (R$ 26.450,01), compras do titular excluídas, segunda rodada sem duplicar nada.
- **Números do Financeiro:** idênticos antes e depois da 025 (nenhum pedido tinha taxa registrada).
- **Regras da 025, testadas como `anon` em transação com rollback:**
  1. baixa casada zera o "a conciliar" e usa a data do extrato;
  2. dupla baixa no mesmo pagamento é bloqueada;
  3. o app não altera o extrato;
  4. 400 + 600 → pendente → parcial → pago, receita líquida 970;
  5. bonificado não recebe baixa;
  6. o app não executa o sincronizador;
  7. "Não é venda" funciona.
- **Tela:** testada no emulador de iPhone (390×844), nos dois temas:
  - fila com sugestões coerentes;
  - modais casado e manual;
  - todas as abas;
  - sem rolagem lateral e sem erro no console.
  - **Nenhuma baixa foi registrada no teste**: a conciliação dos 15 pagamentos é do operador.

## Revisão de segurança (perfil quick, escopo no diff)
Nenhuma brecha da fronteira do `anon` foi confirmada. A revisão apontou três falhas de integridade, corrigidas na `026`:
- estorno parcial do MP não era considerado (o valor estornado continuava disponível para baixa);
- taxa da baixa não acompanhava o extrato;
- baixa em pedido removido ou bonificado depois dela ficava sem alerta.

Endurecimento: a resposta do MP, que contém dados do pagador, passa a ser apagada logo após processada.

## Pendências
- Aplicar `sql/026_conciliacao_ajustes.sql` no SQL Editor (operador).
- Conciliar os 15 pagamentos do extrato com os pedidos (operador, pela tela).
- Fase 2: cobrança gerada pelo app com referência e webhook.

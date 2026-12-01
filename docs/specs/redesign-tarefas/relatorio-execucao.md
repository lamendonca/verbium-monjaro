# Relatório de execução: interface por tarefa, entregas e inventário

Data: 2026-12-01 · Branch: `feat/redesign-tarefas`

## Entregue
- **`sql/027_entregas_inventario.sql`** (aplicada pelo operador):
  - quem entregou;
  - lote a caminho;
  - cliente "Não identificado";
  - inventário e ajuste de estoque.
- **HTML e CSS (Codex)**: `app/index.html` e `app/css/style.css`, seguindo o contrato de `briefing-codex.md` e o protótipo aprovado. Relatório do Codex em `relatorio-codex.md`.
- **JS**:
  - `main.js`, `ui.js`, `dados.js`, `hoje.js`, `clientes.js`, `pedidos.js`, `compras.js`, `financeiro.js`, `conciliacao.js`, `followups.js` e `chart.js`;
  - `inicio.js` removido.
- **Documentação**: `business-rules.md` (§2, §6, §9 e §10 novo), `ui.md` reescrito, `data-model.md`, `brand.md` e `CLAUDE.md`.

## Validação
- **Sintaxe:** `node --check` passou em todos os módulos.
- **Leitura com dados reais**, no emulador de iPhone (390×844), nos dois temas, sem erro no console e sem rolagem lateral:
  - Hoje: lucro do mês, 8 para chamar, mensagem agendada, 15 pagamentos do Mercado Pago, aviso de estoque e de contagem;
  - Clientes: filtros e contagens batem com a base, ficha abre;
  - Vendas, Estoque e Dinheiro carregam;
  - nova venda: busca, preço da última compra e lote automático;
  - conferência: percorre os 15 pagamentos e marca sozinha 10 com valor exato;
  - contagem: calcula a diferença.
- **Gravações não foram executadas** contra o banco real (venda, Entreguei, Recebi, conferência, contagem, ajuste, Chegou): o teste foi bloqueado por política. Os campos gravados foram conferidos com o schema. O primeiro uso real deve ser acompanhado, e todas essas ações têm "Desfazer".

## Revisão de segurança (perfil quick, escopo no diff)
Sem achados. As tabelas novas seguem o padrão anon das demais; o trigger do ajuste roda com os privilégios do chamador e fica protegido pelo CHECK do lote. Não há `innerHTML` com dado do banco nem recurso externo no HTML novo.

## Pendências (operador, depois do deploy)
- Lançar a venda de 2 ampolas do Luiz Felipe (vai pagar) e as 3 vendas para "Não identificado", ambas no primeiro lote.
- Cadastrar o lote de 17 (já chegou) e o de 13 (marcar "Ainda não chegou"), e ligar as vendas da Maria Lia e da Maria Teresa ao lote de 17.
- Fazer a primeira contagem de estoque.
- Conferir os 15 pagamentos do Mercado Pago.

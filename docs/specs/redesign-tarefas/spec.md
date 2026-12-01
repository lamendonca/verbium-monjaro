# Spec: interface por tarefa, entregas e inventário

## Problema
- **A interface era organizada pelas tabelas do banco** (Clientes, Pedidos, Lotes, Financeiro), não pelo que o operador faz no dia.
- **O Início era um funil arrastável**, que pedia instrução para ser usado.
- **Os itens eram grandes demais**: três clientes por tela, cerca de 7.300px para 43 clientes e mais de 8.000px no Financeiro.
- **As etiquetas não tinham prioridade.**
- **O cadastro de pedido era cru**: 43 nomes num select e lote padrão "sem baixa".
- **Entregas sem registro.** Duas pessoas entregam (Lucas e Maysa), e parte das entregas da Maysa não era registrada: no primeiro lote, 2 ampolas foram para o Luiz Felipe e 3 foram vendidas sem saber para quem. O estoque do app divergiu do físico.

## Decisões (aprovadas pelo operador)
- **Organizar por tarefa:** Hoje · Clientes · Vendas · Estoque · Dinheiro. O protótipo `prototipo.html` foi aprovado no celular.
- **Maiores dores:** rolagem/poluição e registrar venda.
- **Conferência do Mercado Pago:** um pagamento por vez, permitindo juntar vários pedidos num Pix, dentro do Dinheiro (com atalhos no Hoje e em Vendas).
- **Entregas:** só registrar **quem entregou**; nada de estoque por pessoa.
- **Venda sem comprador:** cliente **"Não identificado"**, casado depois com o Pix na conferência.
- **Luiz Felipe:** venda de 2 ampolas, ainda a pagar. O operador lança pelo app.
- **Inventário:** contagem física com diferença, e o operador decide o destino (venda, perda, sobra ou depois).
- **Divisão do trabalho:** HTML/CSS pelo Codex (`briefing-codex.md`), JS por Claude.

## Solução
- **Banco** (`sql/027_entregas_inventario.sql`):
  - `pedidos.entregue_por`;
  - `compras.a_caminho`;
  - `clientes.generico` + o cliente "Não identificado";
  - `inventarios`;
  - `ajustes_estoque` (com trigger que move `qtd_disp`).

  Regras em `business-rules.md` §2, §6 e §10.
- **Front:**
  - shell novo (`index.html`/`style.css` do Codex);
  - `main.js` (abas), `ui.js` (folha, toast com Desfazer, linhas), `dados.js` (leituras);
  - uma tela por módulo, com mapa em `ui.md`.
- **Removidos:**
  - funil (`inicio.js`);
  - modais de pedido, detalhe e baixa (viraram folhas);
  - header roxo.

## Fora do escopo
- Estoque separado por pessoa (o operador escolheu só "quem entregou").
- Cobrança gerada pelo app com webhook do Mercado Pago (fase 2 da conciliação).

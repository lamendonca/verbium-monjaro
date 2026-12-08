# Interface — telas e fluxos (Mounjaro)

Organização **por tarefa** (`docs/specs/redesign-tarefas/`, protótipo aprovado em `prototipo.html`). Mobile-first, um `app/index.html`, sem router. Tokens e componentes em `brand.md`; regras em `business-rules.md`. O HTML/CSS segue o contrato de classes de `docs/specs/redesign-tarefas/briefing-codex.md`; o JS monta o conteúdo das telas e das folhas.

## Shell

```
┌───────────────────────────┐
│ TÍTULO DA TELA (sticky)   │  título grande + subtítulo + ação (+, ajustes)
├───────────────────────────┤
│  TELA ATIVA (scroll)      │  grupos de linhas compactas
│                [+ Venda]  │  botão flutuante em Hoje, Clientes e Vendas
├───────────────────────────┤
│ ABAS (sticky)             │  Hoje · Clientes · Vendas · Estoque · Dinheiro
└───────────────────────────┘
```

- Antes do shell: **login** por token (`auth.js`). Sem token válido em `localStorage`, só o login aparece.
- `main.js` faz o bootstrap: login, troca de aba (`.tela.ativa`), FAB e recarga da aba ativa no evento `monjaro:mudou` (disparado por `mudou()` do `ui.js` após qualquer gravação).
- **Folha** (`#folha`): detalhe e cadastro sobem de baixo (`abrirFolha()` em `ui.js`); a versão cheia (`.cheia`) é usada na escolha de cliente da venda e na conferência do Mercado Pago. Os formulários de cadastro mais longos continuam como modais (`#modal-cliente`, `#modal-lote`, `#modal-followup`, `#modal-lancamento`, `#modal-pagamento-lote`) e abrem por cima da folha.
- Toda ação que grava mostra um toast; as reversíveis trazem **"Desfazer"**.

## Abas

| Aba | Seção | Para quê |
|---|---|---|
| Hoje | `#tela-hoje` | o que fazer agora |
| Clientes | `#tela-clientes` | lista com filtros + ficha |
| Vendas | `#tela-vendas` | pendências e histórico |
| Estoque | `#tela-estoque` | livre, lotes, contagem |
| Dinheiro | `#tela-dinheiro` | lucro do mês e detalhes |

## Hoje

- Lucro do mês (toque → Dinheiro), com variação sobre o mês anterior.
- Grupos que só aparecem quando têm algo:
  - **Chamar no WhatsApp** (até 4, "Ver todos" → Clientes/Chamar);
  - **Mensagens agendadas** (follow-ups pendentes);
  - **Entregar** ("Entreguei" → quem entregou);
  - **Receber** ("Recebi");
  - **Conferir Mercado Pago**;
  - aviso de **divergências**;
  - aviso de **estoque baixo** (≤ 5 livres);
  - aviso **"Contar o estoque"** (nunca contado ou há mais de 30 dias).
- Engrenagem → Ajustes: tema, importar contatos, contar estoque, sair.

## Clientes

- Busca em **qualquer campo do cadastro** (nome, WhatsApp só pelos dígitos, dose, origem, forma de pagamento, anotação, valor em negociação, quem indicou), sem acento e sem diferenciar maiúsculas; várias palavras precisam aparecer todas. A mesma busca vale na escolha de cliente da nova venda (`clienteCasaBusca` em `clientes.js`).
- Filtros com contagem: **Chamar · Em dia · Novos · Perdidos · Todos**. A situação vem de `business-rules.md` §6.
- Linha: ponto de cor + nome + situação + última compra. Em "Chamar" leva o botão de WhatsApp; nos demais, a seta.
- **Ficha** (folha):
  - situação e ritmo;
  - ações WhatsApp · Venda · Agendar;
  - mensagem agendada (com Cancelar);
  - números (compras, total, última);
  - histórico de vendas;
  - "Sobre" (contato, origem, indicação, dose, anotação);
  - negociação e "Não quer agora"/"Retomar".
- "Editar" abre `#modal-cliente`. "+" cadastra.

## Vendas

- Segmentado **Pendências | Todas**.
  - Pendências: Entregar, Receber e atalho para a conferência.
  - Todas: agrupado por mês.
- **Nova venda** (folha, pelo "+ Venda" ou pela ficha do cliente):
  1. cliente (busca; quem está para recomprar vem primeiro; "Não identificado" no fim);
  2. quantidade e valor, que vem do preço da última compra e acompanha a quantidade;
  3. pagamento: Pagou (Pix/Cartão/Dinheiro), Vai pagar, Parte ou Brinde;
  4. entrega: já entregue (Lucas/Maysa) ou vai entregar;
  5. lote automático, trocável;
  6. "Mais opções": data e dose.
- Pagou em dinheiro registra a baixa manual na hora.
- **Detalhe da venda** (folha): valor, status, "Entreguei"/"Recebi", lote, quem entregou, recebido, taxas, comprovante. "Editar" reabre a venda; remover fica em "Mais opções".

## Estoque

- Ampolas livres (só lotes que já chegaram) + quantas saíram + a caminho.
- Contar estoque (`business-rules.md` §10) com a última contagem.
- Aviso de fornecedor a pagar ("Pagar" → `#modal-pagamento-lote`).
- Lotes: livres, consumo e situação de pagamento. Lote a caminho tem o botão "Chegou".
- **Ficha do lote**: números, Chegou/Pagar, dados, vendas que saíram dele (com quem entregou) e ajustes de inventário (desfazíveis).
- Histórico de contagens.

## Dinheiro

- Mês (‹ ›).
- Lucro do mês com variação, Entrou/Custo/Margem e barras de 6 meses (tocar seleciona o mês).
- Divergências (`v_conciliacao_alertas`).
- **Pendências**: conferir Mercado Pago, clientes devendo e pagar fornecedor.
- **Detalhes do mês** (recolhíveis): lucro por cliente, indicações, baixas do mês (com Desfazer), avulsos (+ Lançar) e "não é venda".
- **Desde o início**: investido, recebido, a receber, lucro, ticket médio e lucro por lote.

## Mensagem em massa (folha cheia)

- **Entrada:** megafone na tela Clientes, "Mensagem em massa" nos Ajustes, e grupo no Hoje enquanto houver campanha em rascunho, enviando ou pausada.
- **Lista:** campanhas com status e "N de M enviadas", e o botão "Nova campanha".
- **Nova campanha:**
  - nome e mensagem base;
  - "Para quem": filtros por situação e origem;
  - busca para marcar clientes;
  - lista marcável (cliente sem WhatsApp válido fica desabilitado);
  - botão "Gerar N mensagens".
- **Campanha em rascunho:** progresso da IA e cada mensagem com Editar, Outra versão e Tirar. Rodapé com Excluir e "Revisei, enviar N", que leva à confirmação, onde o operador digita a quantidade.
- **Campanha aprovada:** Enviadas, Na fila e Problemas, o status de cada mensagem, Pausar/Retomar e Cancelar envio.
- Regras em `business-rules.md` §11; módulo `campanhas.js`.

## Conferir Mercado Pago (folha cheia)

- Um pagamento por vez ("3 de 15", com barra de progresso).
- Pergunta "De qual venda é?", com vendas marcáveis (várias).
- Marcas: "valor igual" e "juntas fecham o valor".
- Barra de soma: fecha, sobra ou passa do valor.
- "Buscar outra venda", "Não é venda", "Pular" e "Confirmar", com Desfazer. Regras em `business-rules.md` §9.

## Padrões transversais

- Linhas compactas dentro de grupos, sem card por item. Alvos de toque ≥ 44px.
- Exclusão: sempre soft delete com confirmação.
- Estados: loading (skeleton), vazio e erro com "Tentar de novo".
- Dinheiro em lista sem centavos quando redondo (`fmtCurto`); datas `dd/mm`.

## Mapa tela → módulo JS

| Tela / fluxo | Módulo |
|---|---|
| Bootstrap, abas | `main.js` |
| Leituras compartilhadas | `dados.js` |
| Folha, toast, linhas, ícones | `ui.js` |
| Hoje, Ajustes | `hoje.js` |
| Clientes, ficha, cadastro, importação | `clientes.js` |
| Vendas, nova venda, detalhe, entregar, recebi | `pedidos.js` |
| Estoque, lote, inventário, fornecedor | `compras.js` |
| Dinheiro | `financeiro.js` (+ `chart.js`) |
| Conferir Mercado Pago, baixas | `conciliacao.js` |
| WhatsApp na hora (folha de envio), mensagem agendada, IA | `followups.js` |
| Mensagem em massa | `campanhas.js` |

Todos os módulos acessam o banco **só** via `app/js/db.js`.

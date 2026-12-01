# Relatório de execução — Refresh de UX

Data: 2026-12-01 · Branch: `feat/ux-refresh`

## Como foi feito
- O Codex CLI implementou a partir de `briefing-codex.md`, com escopo travado. Pedidos, Financeiro, `db.js`, `config.js`, `auth.js`, `sql/` e `nginx/` ficaram de fora. O que ele fez está em `relatorio-codex.md`.
- Depois veio a revisão do diff e o teste no navegador emulando iPhone, em 375×667 e 390×844, nos temas claro e escuro, com dados reais. Durante o teste nada foi gravado no banco.

## Ajustes feitos na revisão
- **Listas de todas as telas:** a regra nova de `.list-item` jogava os botões para uma linha própria. Com isso, um "Editar" sozinho ocupava uma linha inteira em Pedidos, Lotes e Financeiro. Agora os botões ficam ao lado do texto quando cabem e só descem quando não cabem (os 2 botões do cliente).
- **Foco automático nos modais:** passou a valer só com mouse. No iPhone, abrir "Editar" já subia o teclado por cima do cadastro.
- **Remover cliente/lote:** saiu da barra fixa, que agora mostra só o Salvar. O Remover fica no fim do formulário, com estilo de contorno, para evitar toque errado.
- **Bug que já existia na `main`:** o detalhe do cliente mostrava "nullnull". O `renderInto` repassava `null` ao `replaceChildren`, que converte para texto. Corrigido em `ui.js`.

## Validação
- Início:
  - o indicador de fases rola até a coluna certa e marca a fase ativa;
  - sem scroll horizontal na página.
- Clientes, Pedidos, Lotes e Financeiro renderizam nos dois temas sem estourar a largura.
- Modais:
  - fecham pelo ×, pelo overlay e pelo gesto no cabeçalho;
  - o Salvar fica fixo dentro da tela;
  - o scroll da página volta ao fechar.
- Console sem erros.
- `node --check` em todos os JS e `git diff --check` passaram.

## Segurança (revisão guidance no diff)
A mudança é só de apresentação:
- nenhum `innerHTML` novo, e todo dado continua passando pelo `el()`/textContent;
- nenhuma dependência nova;
- nenhuma query alterada.

O viewport deixou de usar `maximum-scale=1.0`, o que devolve o zoom de acessibilidade. O zoom automático do iOS ao focar um campo continua evitado porque os inputs têm 16px.

## Pendências
- Conferir no iPhone real o teclado do Safari com os modais abertos. Isso depende do `visualViewport`, que o emulador não reproduz.
- Pedidos e Financeiro não receberam o refresh visual. As sugestões estão em `relatorio-codex.md`.

# Spec: lote em botões na venda + favicon

## Pedido
- O operador não achava onde informar o lote da venda: era um "trocar" escondido no fim do formulário.
- O app não tinha favicon.

## Solução
- **Lote:** na folha de venda (nova e edição), um campo "Sai do lote" logo depois de quantidade e valor.
  - Cada lote com ampolas livres vira um botão com o número de livres, mais o botão "Sem lote".
  - O lote mais antigo com estoque já vem marcado.
  - Os botões quebram linha, para todos ficarem visíveis.
  - Aviso quando o lote escolhido não tem ampolas suficientes.
  - Arquivo: `app/js/pedidos.js`.
- **Favicon (Codex, `briefing-codex.md`):**
  - `app/favicon.svg`: "M" branco sobre o roxo da marca;
  - `app/apple-touch-icon.png` (180×180);
  - `theme-color` para os dois temas e `apple-mobile-web-app-title` no `<head>`.

## Validação
- Lote, com os dados reais: aparecem "primeiro lote · 3 livres", "estoque liofilizado · 17 livres" e "Sem lote", todos dentro da largura do iPhone (390px).
- Favicon: servido pelo app (`image/svg+xml` e `image/png`, 200). PNG conferido (180×180).
- Revisão de segurança (guidance): sem consulta nova; ícones estáticos.

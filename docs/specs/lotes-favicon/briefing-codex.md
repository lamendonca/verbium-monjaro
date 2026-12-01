# Briefing: favicon e ícone do app (Mounjaro)

Crie o favicon e o ícone de tela inicial do app Mounjaro. Leia este briefing inteiro e responda em português.

## Contexto
- O app é pessoal, de gestão de vendas de Mounjaro (caneta/ampola de medicação), usado **só no celular** (iPhone/Safari). O título da aba é "Gestão Mounjaro".
- A identidade é a de `.claude/context/brand.md`: roxo `#6C63FF` como cor de marca, tema claro (fundo `#F4F5FA`) e escuro (Dracula, `#282A36` com roxo `#BD93F9`).
- O favicon antigo não existe. O login hoje usa o emoji 💉 só como enfeite de texto.

## O que entregar
1. **`app/favicon.svg`**: ícone vetorial simples e legível em 16×16 e 32×32. Precisa ser um símbolo próprio (por exemplo, uma ampola/caneta estilizada ou um "M" monograma), não emoji, sem texto pequeno e sem fonte externa. Fundo roxo de marca com o símbolo claro, ou o símbolo roxo sobre fundo transparente; escolha o que lê melhor nos dois temas do navegador.
2. **`app/apple-touch-icon.png`** (180×180, fundo sólido, sem transparência, cantos retos; o iOS arredonda). Gere a partir do SVG **só com ferramentas que já existem nesta máquina** (por exemplo, Python com bibliotecas já instaladas, ou outra ferramenta local). Não instale nada. Se não conseguir gerar o PNG, entregue só o SVG e diga no relatório.
3. **`app/index.html`**: dentro do `<head>`, depois do `<title>`, acrescente:
   - `<link rel="icon" href="./favicon.svg" type="image/svg+xml">`
   - `<link rel="apple-touch-icon" href="./apple-touch-icon.png">` (só se o PNG existir)
   - `<meta name="theme-color" content="#F4F5FA" media="(prefers-color-scheme: light)">` e `<meta name="theme-color" content="#282A36" media="(prefers-color-scheme: dark)">`
   - `<meta name="apple-mobile-web-app-title" content="Mounjaro">`

   Não mude mais nada no HTML.

## Escopo (inegociável)
- Altere só `app/index.html` (apenas o `<head>`, como acima) e crie `app/favicon.svg`, `app/apple-touch-icon.png` e `docs/specs/lotes-favicon/relatorio-codex.md`.
- Não toque em `app/js/`, `app/css/`, `sql/` nem `nginx/`. Não faça commit.

## Relatório
`docs/specs/lotes-favicon/relatorio-codex.md`, curto: o que desenhou, como gerou o PNG e o que não conseguiu validar.

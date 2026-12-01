# Briefing: nova interface por tarefa (Mounjaro), HTML e CSS

Você vai escrever o **HTML** (`app/index.html`) e o **CSS** (`app/css/style.css`) da nova interface do app Mounjaro. Leia este briefing inteiro antes de mexer em qualquer arquivo. Responda em português.

## Contexto
- O app é pessoal, usado **só pelo celular** (iPhone/Safari é o ambiente real). O operador aprovou um protótipo clicável: `docs/specs/redesign-tarefas/prototipo.html`. **Ele é a referência visual**: hierarquia, densidade, espaçamentos, cores, tipografia e comportamento das folhas. Abra e estude o arquivo inteiro.
- A stack é HTML/CSS/JS vanilla, sem build e sem framework. Não adicione biblioteca, fonte externa nem CDN.
- **O JS não é seu.** Outro agente está escrevendo, em paralelo, todo o JS (`app/js/*.js`), incluindo um novo `app/js/main.js` que faz login, navegação e inicialização. O JS monta o conteúdo de cada tela e das folhas com as classes do **contrato abaixo**. Seu CSS precisa estilizar exatamente essas classes, e seu HTML precisa ter exatamente os IDs listados.

## Escopo de arquivos (inegociável)
- Você só altera `app/index.html` e `app/css/style.css`, e cria `docs/specs/redesign-tarefas/relatorio-codex.md`.
- Não toque em nada em `app/js/`, `sql/`, `nginx/`, nem em outros arquivos.
- Não faça commit.

## Design system
- Tokens e regras em `.claude/context/brand.md`. Dois temas via `html[data-theme="light"|"dark"]`. O claro é o padrão e o escuro usa a paleta Dracula. **Mantenha os nomes de variáveis existentes**, porque o JS usa alguns inline: `--primary`, `--on-primary`, `--success`, `--warning`, `--danger`, `--dark` (fundo), `--card`, `--surface-2`, `--text`, `--text-muted`, `--border`, `--shadow`, `--overlay`, `--skeleton`.
- Use a fonte do sistema. A coluna tem no máximo 560px, centralizada no desktop. Use as safe areas do iPhone (`env(safe-area-inset-*)`). Os alvos de toque têm pelo menos 44px. Inputs com 16px de fonte, para o iOS não dar zoom. Respeite `prefers-reduced-motion`.
- O `app/css/style.css` atual é um **rascunho** que já cobre o contrato. Você é dono dele: pode reescrevê-lo inteiro para ficar fiel ao protótipo e com acabamento de produto. O que não pode é deixar alguma classe do contrato sem estilo.

## `app/index.html`: estrutura obrigatória
Use como base de conteúdo o arquivo atual, que dá para ver com `git show HEAD:app/index.html`, mas com esta estrutura:

1. **`<head>`**: as mesmas metas (incluindo `viewport-fit=cover`), o mesmo título "Gestão Mounjaro" e o mesmo script inline de tema antes do primeiro paint (`localStorage['monjaro.theme']`, padrão `light`). Depois, o stylesheet `./css/style.css`.
2. **`<script src="/env.js"></script>`**, igual ao atual. Não remova.
3. **Login**: `#login` > `.login-box` com `#login-form`, `#login-token` (password), `#login-error.error-msg.hidden` e o botão submit `.btn.btn-primary`, como hoje.
4. **Shell**: `<div id="app" class="hidden">` contendo:
   - `<main>` com 5 seções **vazias** (o JS preenche): `<section class="tela ativa" id="tela-hoje" aria-label="Hoje"></section>`, depois `#tela-clientes`, `#tela-vendas`, `#tela-estoque` e `#tela-dinheiro` (estas sem `ativa`).
   - `<nav class="abas" id="abas" aria-label="Seções">` com 5 `<button type="button" data-tela="hoje|clientes|vendas|estoque|dinheiro">`. Cada botão leva um ícone SVG inline 24×24 (traço, `stroke="currentColor"`) e o rótulo: **Hoje, Clientes, Vendas, Estoque, Dinheiro**. O primeiro tem `aria-current="page"`. O botão Clientes contém `<span class="contador hidden" id="contador-clientes"></span>`. Use os ícones do protótipo.
   - `<button type="button" class="fab" id="fab-venda" aria-label="Nova venda">` com um SVG "+" e o texto "Venda".
5. **Folha** (detalhe e cadastro, preenchida pelo JS), fora do `#app`: `<div class="folha-scrim" id="folha-scrim" hidden></div>` e `<section class="folha" id="folha" role="dialog" aria-modal="true" hidden></section>`.
6. **Modais de formulário mantidos**: mantenha estes modais **com todos os IDs atuais** (o JS os usa), no padrão `modal-overlay` > `modal` > `modal-header` (handle, título, `.modal-close` com `data-close-modal`) > `form` > campos `.form-group`/`.form-label`/`.form-input`/`.form-row`/`.form-hint` > botão remover `.btn.btn-remover.hidden` > `.modal-actions` com submit `.btn.btn-primary`:
   - `#modal-cliente`, com `#form-cliente` e todos os campos `cliente-*` e `#btn-remover-cliente` atuais. Mantenha também o `<input type="file" id="csv-clientes" class="hidden">`, que hoje está na tela Clientes; mova-o para dentro do `#app`, fora das seções.
   - `#modal-followup`, com `#form-followup`, `#followup-cliente`, `#followup-data`, `#followup-mensagem` e `#btn-ia-followup`.
   - `#modal-lote`, com `#form-lote`, todos os campos `lote-*` atuais, `#lote-aviso-minimo`, `#lote-custo-unit` e `#btn-remover-lote`. **Novo:** acrescente, depois da linha Pagamento/Chegada, um checkbox `<input type="checkbox" id="lote-a-caminho">` com o rótulo "Ainda não chegou (fica fora do estoque livre)", no estilo de linha de toque de 44px.
   - `#modal-lancamento`, com `#form-lancamento`, os campos `lancamento-*` e `#btn-remover-lancamento`. Passe ele para o padrão com `modal-header` e `modal-actions`.
   - `#modal-pagamento-lote`, com `#form-pagamento-lote` e os campos `pl-*` atuais.
7. **Remova** `#modal-pedido`, `#modal-detalhe` e `#modal-baixa` (viraram folhas montadas pelo JS), a faixa roxa do header antigo, o funil (kanban) e todas as seções antigas `page-*`.
8. **Bootstrap**: troque todo o `<script type="module">` inline por `<script type="module" src="./js/main.js"></script>`.

## Contrato de classes (o JS gera estes trechos)
O nome entre parênteses diz o papel. Estilize todas as classes, nos dois temas, seguindo o protótipo.

**Tela**
```html
<header class="topo pad"><h1>Hoje<span class="sub">terça, 1 de dezembro</span></h1>
  <button class="icone-btn" aria-label="Ajustes"><svg width="24" height="24">…</svg></button></header>
<div class="pad pilha">
  <section>
    <div class="rotulo">Chamar no WhatsApp <span class="conta">7</span><button class="mais">Ver todos</button></div>
    <div class="grupo"> …linhas… </div>
  </section>
</div>
```
- `.tela` fica oculta e `.tela.ativa` visível. Reserve espaço no fim para a nav e o FAB (cerca de 120px).
- `.topo` é sticky (`top: env(safe-area-inset-top)`), com fundo da página e título grande (28px, 750). `.sub` vem embaixo, em cinza.
- `.pilha` é uma coluna com gap de cerca de 18px. `.pad` é o gutter lateral de 16px com safe area.

**Linhas** (o item de lista, compacto, dentro de `.grupo`):
```html
<div class="linha toque" role="button" tabindex="0">
  <span class="ponto bad|warn|ok|off"></span>
  <div class="principal"><div class="t">Nome</div><div class="s"><span class="st bad|warn|ok|muted">atrasado 27 d</span> · última 20/09</div></div>
  <div class="fim"><div class="v num">R$ 1.500</div><div class="dica">2/20 vendidas</div></div>
  <button class="pilula [pri]">Entreguei</button>
  <button class="wa" aria-label="WhatsApp"><svg width="22" height="22">…</svg></button>
  <svg class="seta" width="18" height="18">…</svg>
</div>
```
- Os elementos dentro da linha são opcionais e combináveis. A linha também pode ser `<button class="linha">`.
- `.linha + .linha` leva uma divisória de 1px. O mínimo é 60px de altura.
- `.t` e `.s` truncam com reticências.
- `.linha.quebra` permite que um `<div class="barra"><i style="width:40%"></i></div>` ocupe a largura toda na linha de baixo.
- `.wa` é o círculo verde do WhatsApp, de 44px. `.wa.roxo` é a variante na cor primária.
- `.vazio-linha` é o texto de lista vazia dentro de um grupo.

**Blocos**
- `<button|div class="grupo destaque"><span class="k">Lucro de novembro</span><span class="grande num">R$ 4.800</span><span class="delta up|down">▲ 24% vs outubro</span></…>`
- `<div class="aviso [erro]"><svg/><div class="principal"><div class="t"/><div class="s"/></div>[<button class="pilula">Pagar</button>]</div>`
- `<div class="busca-wrap"><svg/><input class="busca" type="search"></div>`
- `<div class="chips"><button class="chip" aria-pressed="true|false">Chamar<b>7</b></button>…</div>`: rolagem horizontal sem barra. O chip ativo é escuro (invertido).
- `<div class="seg"><button aria-pressed="true|false">…</button>…</div>`: controle segmentado. Variante de mês: `<div class="seg"><button class="seta-mes">‹</button><div class="mes">novembro 2026</div><button class="seta-mes">›</button></div>`.
- `.st`, `.ponto`, `.dica`, `.dica.warn`, `.num` (números tabulares), `.badge` com `.badge-green|yellow|red|purple|gray`.

**Navegação**
- `nav.abas` é sticky no fundo, com fundo translúcido e blur, borda no topo e safe area embaixo. `button[aria-current="page"]` fica na cor primária, e `.contador` é o círculo vermelho no ícone.
- `.fab` é fixo à direita, acima da nav (dentro da coluna de 560px no desktop), em forma de pílula primária. O JS esconde o FAB com `hidden` nas abas Estoque e Dinheiro.

**Folha** (`#folha`, sobe de baixo; o JS alterna as classes `on` e `cheia`)
```html
<div class="folha-topo pad">[<button class="icone-btn" aria-label="Voltar">‹</button>]<h2>Título</h2>[<button class="link">Editar</button>|<span class="dica">3 de 7</span>]<button class="icone-btn" aria-label="Fechar">×</button></div>
[<div class="pad"><div class="progresso"><i style="width:30%"></i></div></div>]
<div class="folha-corpo pad"> …conteúdo… </div>
[<div class="folha-rodape pad"><button class="btn btn-ghost">Não é venda</button><button class="btn btn-ghost">Pular</button><button class="btn btn-primary">Confirmar</button></div>]
```
- `.folha` fica escondida abaixo da tela (translateY 100%) e `.folha.on` aparece com transição.
- `.folha.cheia` ocupa a tela inteira, sem borda arredondada e com safe area no topo. A versão normal tem altura máxima de 92dvh e cantos de 22px.
- `.folha-corpo` rola e é uma coluna com gap de 16px. `.folha-rodape` fica fixo embaixo, com safe area.
- `.folha-scrim` é o fundo escurecido (`.on` = visível). O z-index da folha fica abaixo do `.modal-overlay`, porque um modal de formulário pode abrir por cima de uma folha.

**Formulário dentro da folha**
- `<label class="campo"><span>Quanto</span><input class="entrada [dinheiro]"></label>`. `.entrada` também é usado em `select` e `textarea`. `.dinheiro` é grande e em negrito.
- `.dois`: grade de 2 colunas.
- `<div class="contador-qtd"><button>−</button><output>1</output><button>+</button></div>`
- `<div class="escolhido"><div class="principal"><div class="t">Nome</div><div class="dica">…</div></div><button class="link">Trocar</button></div>`
- `<details class="mais"><summary>Mais opções</summary><div class="pilha">…</div></details>`
- `.link` é um botão de texto na cor primária, e `.link.perigo` em vermelho.
- Botões: `.btn`, `.btn-primary` (largura total), `.btn-outline`, `.btn-ghost`, `.btn-danger`, `.btn-sm`, `.btn-remover` e `[aria-busy="true"]` (spinner).

**Detalhe**
- `<div class="acoes3"><button class="acao verde|pri"><svg/>WhatsApp</button>…</div>`: três ações grandes.
- `<div class="grupo stats"><div><div class="k">Compras</div><div class="v">4</div></div>…</div>`: três colunas com divisórias.
- `<div class="kv"><span class="k">Origem</span><span>Maysa</span></div>`: pares chave e valor dentro de `.grupo`.

**Conferência do Mercado Pago** (folha cheia)
- `<div class="grupo pix"><span class="k">Pix recebido · seg 30/11</span><span class="grande num">R$ 1.500</span><span class="s">…</span></div>`
- `<button class="opc" role="checkbox" aria-checked="true|false"><span class="caixa"><svg/></span><div class="principal"><div class="t">Nome <span class="tag igual|junto">valor igual</span></div><div class="s">venda de 30/11 · marcado pago</div></div><div class="v num">R$ 1.500</div></button>`: o checkbox marcado é preenchido na cor primária.
- `<div class="soma [ok|warn]">[svg] texto</div>`
- `<div class="feito"><div class="ic"><svg/></div><div class="t">Tudo conferido</div><div class="dica">…</div></div>`

**Dinheiro**
- `<div class="grafico"><svg viewBox="0 0 320 130">…</svg></div>`
- `<details class="acc"><summary>Lucro por cliente <span class="dica">5</span><svg class="seta"/></summary><div class="dentro">…kv ou linhas…</div></details>`: a seta gira ao abrir. Há divisória entre os `details`.

**Estados e retorno** (gerados por `app/js/ui.js`)
- `.empty` (com `.icon`) e `.error-msg`.
- Skeleton: `.loading > .skeleton > .skeleton-card > .skeleton-line`.
- Toast: `<div class="toast" role="status"><span>Venda registrada.</span><button>Desfazer</button></div>`. Fica fixo acima do FAB, em cor invertida, e o botão usa a cor de ação.
- Confirmação: `ui.js` monta um `.modal-overlay.open > .modal` com dois botões. O padrão de modal atual já atende.

## Critérios de aceite
- O `index.html` é válido, sem IDs duplicados, com todos os IDs listados acima e sem script inline além do de tema.
- Toda classe do contrato está estilizada nos dois temas.
- Não há rolagem horizontal a 375px e 390px de largura.
- O visual e a densidade batem com o protótipo.
- Escreva `docs/specs/redesign-tarefas/relatorio-codex.md`, curto, com o que fez e o que não conseguiu validar.

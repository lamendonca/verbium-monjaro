# Briefing — Refresh de interface e UX (Mounjaro)

Você vai melhorar a interface e a experiência de uso do app Mounjaro neste repositório. Leia este briefing inteiro antes de tocar em qualquer arquivo.

## Contexto do produto

App pessoal de gestão de vendas, usado por **um único operador, sempre pelo celular** (iPhone/Safari é o ambiente real). Controla clientes, pedidos, lotes (compras ao fornecedor), estoque e financeiro, com um funil de vendas no Início.

Leia antes de começar:
- `CLAUDE.md` — regras do projeto (prevalecem sobre tudo).
- `.claude/context/brand.md` — design system (tokens, dois temas, badges, tipografia, tom de voz).
- `.claude/context/ui.md` — telas, fluxos e mapa tela → módulo.
- `.claude/context/business-rules.md` — para não quebrar regra ao mexer em tela.

## Objetivo

Deixar o app mais rápido de operar com uma mão, mais legível e mais consistente, **sem mudar regra de negócio nem modelo de dados**. Pense em: "o que o operador faz 20 vezes por dia, e quantos toques isso custa hoje?".

Frentes, em ordem de prioridade:

1. **Hierarquia e leitura** — títulos, espaçamentos, densidade dos cards, números (valores em R$, datas) mais escaneáveis; contraste nos dois temas (claro e Dracula).
2. **Toque e ergonomia mobile** — alvos ≥ 44px, ações primárias ao alcance do polegar, `safe-area-inset` (notch/home indicator do iPhone), nada que dependa de hover, inputs com `inputmode`/`type` corretos (teclado numérico em valores, `tel` em contato), sem zoom involuntário do iOS (font-size ≥ 16px em inputs).
3. **Estados** — loading (skeleton leve), vazio (com chamada para ação) e erro em todas as listas, no tom de voz do `brand.md`.
4. **Modais slide-up** — cabeçalho fixo, botão salvar sempre visível (sticky no rodapé), fechar por gesto/botão, foco no primeiro campo, sem o teclado cobrir o botão.
5. **Feedback** — toast/confirmação após salvar, estados de botão (carregando/desabilitado) para evitar duplo envio, transições curtas (respeitar `prefers-reduced-motion`).
6. **Funil do Início** — o kanban com rolagem horizontal precisa ser fácil de ler e navegar no celular (indicador de colunas, snap de rolagem, contagem por coluna visível).

## Escopo de arquivos

**Pode alterar:**
- `app/css/style.css`
- `app/index.html` — apenas estrutura/markup/atributos das telas **Início, Clientes, Lotes**, do shell (header, bottom-nav, login) e dos modais de cliente, lote e follow-up.
- `app/js/ui.js`, `app/js/inicio.js`, `app/js/clientes.js`, `app/js/compras.js`, `app/js/chart.js` — **somente a camada de apresentação** (montagem de HTML, classes, eventos de UI).

**NÃO altere (outra frente está mexendo — conflito garantido):**
- `app/js/pedidos.js`, `app/js/financeiro.js`
- Markup das páginas `page-pedidos` e `page-financeiro` e do modal de pedido em `app/index.html`
- Tokens novos de CSS podem ser usados por essas telas depois, mas não reescreva os estilos específicos delas.

**Nunca altere:**
- `app/js/db.js`, `app/js/config.js`, `app/js/auth.js`
- `sql/`, `nginx/`, `docker-compose.yml`, `.env*`, `scripts/`
- Queries, chamadas ao banco, cálculos, regras de estoque/funil/lucro.

## Regras inegociáveis

- **HTML + CSS + JS vanilla.** Sem framework, sem build, sem bundler. **Nenhuma dependência nova** (nem CDN de ícones/fontes/libs). Ícones: emoji ou SVG inline.
- `app/js/db.js` continua sendo a única porta para o Supabase. Não instancie client em outro lugar.
- Dois temas obrigatórios: claro (padrão) e escuro Dracula, ambos via tokens em `html[data-theme]`. Toda cor nova vira token nos dois temas. Nada de cor hardcoded em componente.
- Paleta roxa e mapa cor → significado do `brand.md` (verde pago/entregue/ok, amarelo parcial/separado/alerta, vermelho pendente/atrasado, cinza aguardando).
- Comentários no código: só o **porquê**, nunca o **quê**.
- Não crie arquivos `.md` além deste relatório pedido abaixo.
- Não faça commit, push nem crie branch: só edite os arquivos. A revisão e o commit são feitos depois.
- Sem acesso a rede; não rode o app contra o Supabase real.

## Critérios de aceite

- Todas as telas e modais existentes continuam funcionando (mesmos ids usados pelo JS; se renomear um id, atualize todas as referências).
- Sem erro de sintaxe: `node --check` em cada `.js` alterado.
- Layout correto em 375×667 (iPhone SE) e 390×844 (iPhone 13), nos dois temas.
- Nenhuma rolagem horizontal acidental da página (exceto o kanban, que é intencional).

## Entrega

Ao terminar, escreva `docs/specs/ux-refresh/relatorio-codex.md` com:
1. Lista do que mudou por tela (antes → depois, em uma linha cada).
2. Arquivos alterados.
3. Ids/classes renomeados (se houver).
4. O que ficou de fora e por quê (incluindo sugestões para Pedidos e Financeiro, que estavam bloqueados).

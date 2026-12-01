// main.js — bootstrap: login por APP_TOKEN, navegação entre as 5 abas e
// recarga da aba ativa quando um dado muda (evento monjaro:mudou do ui.js).
// Os módulos de tela só carregam (e consultam o banco) depois do login.

import { isAuthenticated, login } from './auth.js';

const $login = document.getElementById('login');
const $app = document.getElementById('app');

async function iniciarApp() {
  $login.classList.add('hidden');
  $app.classList.remove('hidden');
  const [ui, hoje, clientes, pedidos, compras, financeiro, followups] = await Promise.all([
    import('./ui.js'), import('./hoje.js'), import('./clientes.js'), import('./pedidos.js'),
    import('./compras.js'), import('./financeiro.js'), import('./followups.js'),
  ]);
  followups.initFollowups();
  const telas = {
    hoje: hoje.initHoje(document.getElementById('tela-hoje')),
    clientes: clientes.initClientes(document.getElementById('tela-clientes')),
    vendas: pedidos.initVendas(document.getElementById('tela-vendas')),
    estoque: compras.initEstoque(document.getElementById('tela-estoque')),
    dinheiro: financeiro.initDinheiro(document.getElementById('tela-dinheiro')),
  };
  const fab = document.getElementById('fab-venda');
  const COM_FAB = new Set(['hoje', 'clientes', 'vendas']);
  let atual = 'hoje';

  function mostrar(tela, estado = {}) {
    if (!telas[tela]) return;
    const trocou = tela !== atual;
    atual = tela;
    document.querySelectorAll('#abas [data-tela]').forEach((b) => {
      if (b.dataset.tela === tela) b.setAttribute('aria-current', 'page');
      else b.removeAttribute('aria-current');
    });
    document.querySelectorAll('.tela').forEach((s) => s.classList.toggle('ativa', s.id === `tela-${tela}`));
    fab.hidden = !COM_FAB.has(tela);
    if (trocou) window.scrollTo(0, 0);
    telas[tela](estado);
  }

  document.querySelectorAll('#abas [data-tela]').forEach((b) => {
    b.addEventListener('click', () => { ui.fecharFolha(); mostrar(b.dataset.tela); });
  });
  fab.addEventListener('click', () => pedidos.abrirVenda());
  document.addEventListener('monjaro:ir', (e) => { ui.fecharFolha(); mostrar(e.detail.tela, e.detail.estado); });
  // Agrupa mudanças em sequência (ex.: venda + recebimento) numa recarga só.
  let pendente = null;
  document.addEventListener('monjaro:mudou', () => {
    clearTimeout(pendente);
    pendente = setTimeout(() => telas[atual](), 120);
  });

  mostrar('hoje');
}

document.getElementById('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const botao = e.currentTarget.querySelector('[type="submit"]');
  if (botao.disabled) return;
  botao.disabled = true;
  botao.setAttribute('aria-busy', 'true');
  try {
    const ok = await login(document.getElementById('login-token').value.trim());
    document.getElementById('login-error').classList.toggle('hidden', ok);
    if (ok) iniciarApp();
  } finally {
    botao.disabled = false;
    botao.removeAttribute('aria-busy');
  }
});

if (await isAuthenticated()) iniciarApp();

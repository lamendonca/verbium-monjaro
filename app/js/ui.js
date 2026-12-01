// ui.js — helpers de apresentação compartilhados pelos módulos de tela.
// Sem acesso ao banco (isso é papel do db.js). Render sempre via textContent
// para dado vindo do banco — nunca innerHTML de dado cru (security.md).

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const brlInteiro = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
export const fmtMoney = (v) => brl.format(Number(v) || 0);
// Listas: sem centavos quando o valor é redondo ("R$ 1.500"), com centavos quando não é.
export const fmtCurto = (v) => {
  const n = Number(v) || 0;
  return Math.abs(n % 1) < 0.005 ? brlInteiro.format(n) : brl.format(n);
};

// Datas de negócio são DATE ('YYYY-MM-DD') comparadas no fuso LOCAL do
// dispositivo — não usar new Date(iso) direto (interpreta como UTC, erro ±1 dia).
export function parseDateLocal(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function hojeLocal() {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
}

const p2 = (n) => String(n).padStart(2, '0');
export const isoLocal = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
export const hojeISO = () => isoLocal(new Date());
export const mesAtualISO = () => hojeISO().slice(0, 7);

export const fmtData = (iso) => {
  const d = parseDateLocal(iso);
  return d ? `${p2(d.getDate())}/${p2(d.getMonth() + 1)}` : '—';
};
const SEMANA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho',
  'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
export const fmtDiaSemana = (iso) => `${SEMANA[parseDateLocal(iso).getDay()]} ${fmtData(iso)}`;
export const nomeMes = (ym) => MESES[Number(ym.slice(5, 7)) - 1];
export function deslocarMes(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
}
export function fimDoMes(ym) {
  const [y, m] = ym.split('-').map(Number);
  return `${ym}-${p2(new Date(y, m, 0).getDate())}`;
}

export const diffDias = (a, b) => Math.round((a - b) / 86400000);

// Aceita o teclado BR: "1.500,50", "1500,5" e "1500.5".
export function parseDecimal(valor) {
  if (typeof valor !== 'string') return Number(valor) || 0;
  let s = valor.replace(/[^\d,.-]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  return Number(s) || 0;
}
export const fmtEntrada = (v) => (Number(v) || 0).toLocaleString('pt-BR', { maximumFractionDigits: 2 });

export const primeiroNome = (nome) => (nome || '—').split(' ')[0];

// Construtor de DOM seguro: texto sempre via textContent.
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'disabled') node.disabled = !!v;
    else if (k === 'value') node.value = v;
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function renderInto(container, nodes) {
  // replaceChildren(null) vira o texto "null" — blocos condicionais devolvem null.
  container.replaceChildren(...[].concat(nodes).flat().filter((n) => n != null && n !== false));
}

// ---- Ícones (SVG estático, nunca dado do banco) ----
const SVG = {
  seta: '<path d="m9 6 6 6-6 6"/>',
  voltar: '<path d="m15 6-6 6 6 6"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  mais: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="m5 12 5 5L20 7"/>',
  busca: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  engrenagem: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>',
  cartao: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>',
  caixa: '<path d="M21 8 12 3 3 8v8l9 5 9-5V8Z"/><path d="m3 8 9 5 9-5M12 13v8"/>',
  calendario: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  alerta: '<path d="M12 3 2 20h20L12 3Z"/><path d="M12 10v4M12 17.5v.5"/>',
  contar: '<path d="M9 5h10M9 12h10M9 19h10"/><path d="m3 5 1 1 2-2M3 12l1 1 2-2M3 19l1 1 2-2"/>',
  megafone: '<path d="M3 11v2a1 1 0 0 0 1 1h3l6 4V6L7 10H4a1 1 0 0 0-1 1Z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19.5 5.5a9 9 0 0 1 0 13"/>',
};
const WA = '<path fill="currentColor" stroke="none" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm5.4 14.2c-.2.6-1.3 1.2-1.8 1.2-.5.1-1 .2-3.3-.7-2.8-1.1-4.6-4-4.7-4.2-.1-.2-1.1-1.5-1.1-2.9s.7-2.1 1-2.4c.3-.3.6-.3.8-.3h.6c.2 0 .4 0 .6.5l.9 2.1c.1.2.1.4 0 .5l-.4.6-.4.4c-.1.1-.3.3-.1.6.1.3.7 1.1 1.5 1.8 1 .9 1.8 1.2 2.1 1.3.3.1.4.1.6-.1l.8-1c.2-.3.4-.2.6-.1l2 1c.3.1.5.2.5.3.1.1.1.7-.1 1.4Z"/>';

export function icone(nome, tamanho = 22, classe = '') {
  const tpl = document.createElement('template');
  const corpo = nome === 'wa' ? WA : SVG[nome];
  const traco = nome === 'check' ? 3 : 2.2;
  tpl.innerHTML = `<svg width="${tamanho}" height="${tamanho}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${traco}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${classe ? ` class="${classe}"` : ''}>${corpo}</svg>`;
  return tpl.content.firstChild;
}
export const seta = () => icone('seta', 18, 'seta');

// ---- Estados ----
export function loadingState(container, msg = 'Carregando...') {
  renderInto(container, el('div', { class: 'loading', role: 'status', 'aria-label': msg },
    el('div', { class: 'skeleton', 'aria-hidden': 'true' },
      ...[0, 1].map(() => el('div', { class: 'skeleton-card' },
        el('div', { class: 'skeleton-line' }), el('div', { class: 'skeleton-line' }))))));
}

export function emptyState(container, icon, msg, action) {
  renderInto(container, el('div', { class: 'empty' }, el('div', { class: 'icon', 'aria-hidden': 'true' }, icon),
    el('div', {}, msg), action ? el('button', { class: 'btn btn-primary', onclick: action.onClick }, action.label) : null));
}

export function errorState(container, onRetry) {
  renderInto(container, el('div', { class: 'error-msg', role: 'alert' },
    el('div', {}, 'Não consegui falar com o banco. Confere a conexão e tenta de novo.'),
    onRetry ? el('button', { class: 'btn btn-outline', onclick: onRetry }, 'Tentar de novo') : null));
}

// ---- Eventos do app (sem import circular entre telas) ----
// mudou(): algum dado mudou — a tela ativa recarrega. irPara(): troca de aba.
export const mudou = () => document.dispatchEvent(new Event('monjaro:mudou'));
export const irPara = (tela, estado = {}) =>
  document.dispatchEvent(new CustomEvent('monjaro:ir', { detail: { tela, estado } }));

// ---- Blocos de tela ----
export function topo(titulo, sub, ...acoes) {
  return el('header', { class: 'topo pad' },
    el('h1', {}, titulo, sub ? el('span', { class: 'sub' }, sub) : null), ...acoes);
}

export function secao(titulo, { conta, mais } = {}, ...conteudo) {
  return el('section', {},
    el('div', { class: 'rotulo' }, titulo,
      conta != null ? el('span', { class: 'conta' }, conta) : null,
      mais ? el('button', { class: 'mais', type: 'button', onclick: mais.onClick }, mais.rotulo) : null),
    ...conteudo);
}

// Linha de lista. Tocável quando recebe onclick (role=button + teclado).
export function linha({ ponto, titulo, sub, fim, acao, onclick, chevron, classe = '' }) {
  const node = el('div', {
    class: `linha${onclick ? ' toque' : ''}${classe ? ` ${classe}` : ''}`,
    role: onclick ? 'button' : null, tabindex: onclick ? '0' : null,
    onclick: onclick || null,
    onkeydown: onclick ? (e) => { if (e.target === node && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onclick(e); } } : null,
  },
  ponto ? el('span', { class: `ponto ${ponto}` }) : null,
  el('div', { class: 'principal' }, el('div', { class: 't' }, titulo), sub != null ? el('div', { class: 's' }, sub) : null),
  fim || null,
  acao || null,
  chevron ? seta() : null);
  return node;
}

// Ação dentro de linha tocável: não abre o detalhe junto.
export const parar = (fn) => (e) => { e.stopPropagation(); fn(e); };

export function segmentado(opcoes, atual, onChange, rotuloAria) {
  return el('div', { class: 'seg', role: 'group', 'aria-label': rotuloAria || null },
    opcoes.map(([valor, rotulo]) => el('button', {
      type: 'button', 'aria-pressed': String(valor === atual),
      onclick: () => { if (valor !== atual) onChange(valor); },
    }, rotulo)));
}

export const st = (cls, texto) => el('span', { class: `st ${cls}` }, texto);

// ---- Folha (detalhe/cadastro que sobe de baixo) ----
// Uma folha por vez; os modais de formulário (z-index maior) podem abrir por cima.
let folhaAberta = false;
let aoFecharFolha = null;

// `dono` identifica quem desenhou a folha: processo assíncrono (ex.: geração
// por IA) só redesenha se a folha ainda for dele (folhaDe()).
export function abrirFolha({ titulo, extra, voltar, progresso, corpo, rodape, cheia = false, aoFechar, manterRolagem = false, dono = '' }) {
  const folha = document.getElementById('folha');
  const scrim = document.getElementById('folha-scrim');
  const rolagem = manterRolagem ? folha.querySelector('.folha-corpo')?.scrollTop || 0 : 0;
  folha.dataset.dono = dono;
  folha.className = `folha${cheia ? ' cheia' : ''}${folhaAberta ? ' on' : ''}`;
  folha.setAttribute('aria-label', titulo);
  const corpoEl = el('div', { class: 'folha-corpo pad' }, corpo);
  renderInto(folha, [
    el('div', { class: 'folha-topo pad' },
      voltar ? el('button', { class: 'icone-btn', type: 'button', 'aria-label': 'Voltar', onclick: voltar }, icone('voltar', 24)) : null,
      el('h2', {}, titulo),
      extra || null,
      el('button', { class: 'icone-btn', type: 'button', 'aria-label': 'Fechar', onclick: fecharFolha }, icone('x', 24))),
    progresso != null ? el('div', { class: 'pad' }, el('div', { class: 'progresso' }, el('i', { style: `width:${progresso}%` }))) : null,
    corpoEl,
    rodape?.length ? el('div', { class: 'folha-rodape pad' }, rodape) : null,
  ]);
  if (rolagem) corpoEl.scrollTop = rolagem;
  aoFecharFolha = aoFechar || null;
  if (!folhaAberta) {
    folhaAberta = true;
    folha.hidden = false;
    scrim.hidden = false;
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(() => { folha.classList.add('on'); scrim.classList.add('on'); });
  }
}

export function fecharFolha() {
  if (!folhaAberta) return;
  const folha = document.getElementById('folha');
  const scrim = document.getElementById('folha-scrim');
  folhaAberta = false;
  if (folha.contains(document.activeElement)) document.activeElement.blur();
  folha.classList.remove('on');
  scrim.classList.remove('on');
  if (!document.querySelector('.modal-overlay.open')) document.body.style.overflow = '';
  const cb = aoFecharFolha;
  aoFecharFolha = null;
  setTimeout(() => { if (!folhaAberta) { folha.hidden = true; scrim.hidden = true; folha.replaceChildren(); } }, 260);
  cb?.();
}
export const folhaEstaAberta = () => folhaAberta;
export const folhaDe = (dono) => folhaAberta && document.getElementById('folha').dataset.dono === dono;

document.addEventListener('click', (e) => {
  if (e.target.id === 'folha-scrim') fecharFolha();
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const modal = document.querySelector('.modal-overlay.open');
  if (modal?.id) closeModal(modal.id);
  else fecharFolha();
});

// ---- Modais de formulário (slide-up) ----
export function openModal(id) {
  const overlay = document.getElementById(id);
  overlay.classList.add('open');
  document.body.style.overflow = 'hidden';
  // Só com mouse: no iPhone o foco abriria o teclado por cima do cadastro aberto para consulta.
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    requestAnimationFrame(() => {
      overlay.querySelector('form .form-input:not([type="hidden"])')?.focus({ preventScroll: true });
    });
  }
}
export function closeModal(id) {
  const overlay = document.getElementById(id);
  if (overlay.contains(document.activeElement)) document.activeElement.blur();
  overlay.classList.remove('open');
  if (!document.querySelector('.modal-overlay.open') && !folhaAberta) document.body.style.overflow = '';
}
document.addEventListener('click', (e) => {
  if (e.target.classList?.contains('modal-overlay') && e.target.id) closeModal(e.target.id);
  const closeButton = e.target.closest?.('[data-close-modal]');
  if (closeButton) closeModal(closeButton.dataset.closeModal);
});
document.querySelectorAll('.modal-header').forEach((header) => {
  let startY = null;
  header.addEventListener('touchstart', (e) => { startY = e.touches[0].clientY; }, { passive: true });
  header.addEventListener('touchend', (e) => {
    if (startY !== null && e.changedTouches[0].clientY - startY > 80) {
      closeModal(header.closest('.modal-overlay').id);
    }
    startY = null;
  }, { passive: true });
});
if (window.visualViewport) {
  const syncModalViewport = () => {
    document.documentElement.style.setProperty('--visual-viewport-height', `${window.visualViewport.height}px`);
    document.documentElement.style.setProperty('--visual-viewport-top', `${window.visualViewport.offsetTop}px`);
  };
  window.visualViewport.addEventListener('resize', syncModalViewport);
  window.visualViewport.addEventListener('scroll', syncModalViewport);
  syncModalViewport();
}

// ---- Confirmação estilizada (substitui window.confirm) ----
export function confirmar(mensagem, { rotulo = 'Confirmar', perigo = true } = {}) {
  return new Promise((resolve) => {
    const fechar = (valor) => {
      overlay.remove();
      resolve(valor);
    };
    const overlay = el('div', { class: 'modal-overlay open', role: 'dialog', 'aria-modal': 'true' },
      el('div', { class: 'modal' },
        el('div', { class: 'modal-handle' }),
        el('div', { style: 'font-size: 16px; line-height: 1.45; margin: 4px 4px 18px' }, mensagem),
        el('div', { style: 'display: flex; gap: 10px; padding-bottom: 8px' },
          el('button', { class: 'btn btn-outline', style: 'flex: 1', type: 'button', onclick: () => fechar(false) }, 'Cancelar'),
          el('button', {
            class: `btn ${perigo ? 'btn-danger' : 'btn-primary'}`,
            style: 'flex: 1; width: auto', type: 'button',
            onclick: () => fechar(true),
          }, rotulo))));
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) fechar(false);
    });
    document.body.append(overlay);
  });
}

// ---- Guardas de duplo-clique ----
// Submit assíncrono: cliques durante o await disparariam novos inserts.
export function submitOnce(form, handler) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (form.dataset.busy) return;
    form.dataset.busy = '1';
    const botoes = [...form.querySelectorAll('button')];
    botoes.forEach((b) => { b.disabled = true; });
    const submit = form.querySelector('[type="submit"]');
    submit?.setAttribute('aria-busy', 'true');
    try {
      await handler(e);
    } finally {
      delete form.dataset.busy;
      submit?.removeAttribute('aria-busy');
      botoes.forEach((b) => { b.disabled = false; });
    }
  });
}

export function onClickOnce(botao, handler) {
  botao.addEventListener('click', async () => {
    if (botao.disabled) return;
    botao.disabled = true;
    try {
      await handler();
    } finally {
      botao.disabled = false;
    }
  });
}

// Botão que roda uma ação assíncrona uma vez por vez (spinner enquanto roda).
export function botaoAsync(attrs, rotulo, handler) {
  const b = el('button', { type: 'button', ...attrs }, rotulo);
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (b.disabled) return;
    b.disabled = true;
    b.setAttribute('aria-busy', 'true');
    try {
      await handler(e);
    } finally {
      b.disabled = false;
      b.removeAttribute('aria-busy');
    }
  });
  return b;
}

// ---- Toast curto, com ação opcional ("Desfazer") ----
export function toast(msg, { duracao, acao } = {}) {
  document.querySelector('.toast')?.remove();
  const t = el('div', { class: 'toast', role: 'status' }, el('span', {}, msg),
    acao ? el('button', {
      type: 'button',
      onclick: async () => {
        t.remove();
        try {
          await acao.fn();
        } catch {
          toast('Não consegui desfazer. Confere e ajusta manualmente.');
        }
      },
    }, acao.rotulo || 'Desfazer') : null);
  document.body.append(t);
  setTimeout(() => t.remove(), duracao || (acao ? 6000 : msg.length > 60 ? 5000 : 2400));
}

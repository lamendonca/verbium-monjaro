// ui.js — helpers de apresentação compartilhados pelos módulos de tela.
// Sem acesso ao banco (isso é papel do db.js). Render sempre via textContent
// para dado vindo do banco — nunca innerHTML de dado cru (security.md).

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
export const fmtMoney = (v) => brl.format(Number(v) || 0);

// Datas de negócio são DATE ('YYYY-MM-DD') comparadas no fuso LOCAL do
// dispositivo — não usar new Date(iso) direto (interpreta como UTC, erro ±1 dia).
export function parseDateLocal(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function hojeLocal() {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate());
}

export function hojeISO() {
  const h = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${h.getFullYear()}-${p(h.getMonth() + 1)}-${p(h.getDate())}`;
}

export const fmtData = (iso) => {
  const d = parseDateLocal(iso);
  return d ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}` : '—';
};

export const diffDias = (a, b) => Math.round((a - b) / 86400000);

// Aceita vírgula como separador decimal (teclado BR) e retorna Number.
export function parseDecimal(valor) {
  if (typeof valor !== 'string') return Number(valor) || 0;
  return Number(valor.replace(',', '.')) || 0;
}

// Construtor de DOM seguro: texto sempre via textContent.
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'disabled') node.disabled = !!v;
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

export function renderInto(container, nodes) {
  // replaceChildren(null) vira o texto "null" — blocos condicionais devolvem null.
  container.replaceChildren(...[].concat(nodes).filter((n) => n != null));
}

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

// ---- Modais slide-up ----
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
  if (!document.querySelector('.modal-overlay.open')) document.body.style.overflow = '';
}
// Fechar tocando no overlay (fora do modal).
document.addEventListener('click', (e) => {
  if (e.target.classList?.contains('modal-overlay') && e.target.id) {
    closeModal(e.target.id);
  }
});
document.addEventListener('click', (e) => {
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
    const overlay = el('div', { class: 'modal-overlay open' },
      el('div', { class: 'modal', style: 'max-width: 480px; margin: 0 auto' },
        el('div', { class: 'modal-handle' }),
        el('div', { style: 'font-size: 15px; line-height: 1.45; margin: 4px 4px 18px' }, mensagem),
        el('div', { style: 'display: flex; gap: 10px' },
          el('button', { class: 'btn btn-outline', style: 'flex: 1', onclick: () => fechar(false) }, 'Cancelar'),
          el('button', {
            class: `btn ${perigo ? 'btn-danger' : 'btn-primary'}`,
            style: 'flex: 1; width: auto',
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
// Ignora reentradas e desabilita os botões do form enquanto o handler roda.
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

// ---- Toast curto ("Salvo.") ----
export function toast(msg, { duracao } = {}) {
  document.querySelector('.toast')?.remove();
  const t = el('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), duracao || (msg.length > 60 ? 5000 : 2000));
}

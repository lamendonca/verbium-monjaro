// clientes.js — clientes: situação de recompra, lista com filtros, ficha
// (folha) e cadastro. Regras de recompra em business-rules.md §1; WhatsApp §5;
// perdido/negociação §6. O cliente "Não identificado" (generico) fica fora
// das listas, alertas e WhatsApp — só aparece na escolha da venda.

import { insert, update, softDelete } from './db.js';
import { carregarBase, carregarClientes } from './dados.js';
import { abrirModalFollowup, cancelarFollowupsPendentes, abrirEnvioWhatsApp, mensagemPadrao } from './followups.js';
import {
  el, renderInto, loadingState, errorState, fmtCurto, fmtData, hojeISO, parseDateLocal,
  hojeLocal, diffDias, openModal, closeModal, toast, submitOnce, onClickOnce, confirmar,
  parseDecimal, topo, secao, linha, parar, icone, abrirFolha, fecharFolha, mudou, st,
  botaoAsync,
} from './ui.js';

export const listarClientes = () => carregarClientes();

export async function salvarCliente(cliente) {
  if (cliente.id) {
    const { id, ...resto } = cliente;
    return update('clientes', id, resto);
  }
  return insert('clientes', cliente);
}

// status ∈ atrasado | alerta | ok | sem_padrao | sem_pedido (business-rules.md §1).
export function statusRecompra({ proxima_recompra, ultimo_pedido } = {}) {
  if (!proxima_recompra) {
    return { status: ultimo_pedido ? 'sem_padrao' : 'sem_pedido', dias_restantes: null };
  }
  const dias = diffDias(parseDateLocal(proxima_recompra), hojeLocal());
  if (dias < 0) return { status: 'atrasado', dias_restantes: dias };
  if (dias <= 10) return { status: 'alerta', dias_restantes: dias };
  return { status: 'ok', dias_restantes: dias };
}

// Recusou a recompra; um pedido posterior à recusa retoma o ciclo sozinho.
export function estaPerdido(cliente, ultimoPedidoISO) {
  if (!cliente.perdido_em) return false;
  return !ultimoPedidoISO || ultimoPedidoISO <= cliente.perdido_em;
}
export const marcarPerdido = (id) => update('clientes', id, { perdido_em: hojeISO() });
export const retomarCliente = (id) => update('clientes', id, { perdido_em: null });
export const marcarNegociacao = (id) => update('clientes', id, { negociacao_em: hojeISO(), perdido_em: null });
export const encerrarNegociacao = (id) => update('clientes', id, { negociacao_em: null });

// "+55 62 8300-9910" → "+556283009910"; "(62) 8300-9910" → "6283009910".
export function normalizarContato(valor) {
  const s = valor.trim();
  const digitos = s.replace(/\D/g, '');
  return s.startsWith('+') ? `+${digitos}` : digitos;
}

const semAcento = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Busca em qualquer campo do cadastro, sem acento e sem diferenciar
// maiúsculas. Termo só de dígitos (com espaço, traço, parênteses ou +)
// compara com os dígitos do WhatsApp: "62 98198-3100" acha "5562981983100".
// Com várias palavras, todas precisam aparecer ("ana maysa").
export function clienteCasaBusca(c, termo) {
  const t = semAcento(termo).trim();
  if (!t) return true;
  const digitos = t.replace(/\D/g, '');
  if (/^[\d\s().+-]+$/.test(t) && digitos.length >= 3
    && (c.contato || '').replace(/\D/g, '').includes(digitos)) return true;
  const texto = semAcento([
    c.nome, c.contato, c.dose, c.origem, c.forma_pagamento === 'cartao' ? 'cartão' : c.forma_pagamento,
    c.anotacao, c.indicador?.nome, c.valor_negociacao,
  ].filter((v) => v != null && v !== 'null').join(' '));
  return t.split(/\s+/).every((p) => texto.includes(p));
}

export function whatsappLink(nome, contato) {
  let numero = (contato || '').replace(/\D/g, '');
  if (numero.length < 10) return null; // contato inválido — desabilitar botão
  if (numero.length <= 11) numero = `55${numero}`;
  return `https://wa.me/${numero}?text=${encodeURIComponent(mensagemPadrao(nome))}`;
}

// Envia pela Evolution (folha com o texto para conferir); o wa.me fica como
// "Abrir conversa" dentro da folha. `voltar` reabre quem chamou (ficha).
export function botaoWhatsApp(cliente, classe = 'wa', { voltar } = {}) {
  const link = whatsappLink(cliente.nome, cliente.contato);
  return el('button', {
    class: classe, type: 'button', disabled: !link,
    'aria-label': link ? `WhatsApp de ${cliente.nome}` : 'Contato inválido',
    onclick: parar(() => link && abrirEnvioWhatsApp(cliente, { link, voltar })),
  }, icone('wa', 22), classe === 'wa' ? null : 'WhatsApp');
}

// Mensagem avulsa enviada há menos disso tira o cliente do "Chamar".
const PAUSA_APOS_ENVIO_MS = 3 * 86400000;

// ---- Situação do cliente (o que fazer com ele agora) ----
// Ordem: perdido > mensagem agendada > venda em andamento > negociação >
// recompra (atrasado/alerta) > novo > em dia.
const quitado = (p) => p.pagamento === 'pago' || p.pagamento === 'bonificado';

export function situacaoCliente(c, base) {
  const p = base.ultimoPedido.get(c.id);
  const r = base.recompra.get(c.id);
  const f = base.followups.get(c.id);
  const enviada = base.enviadas?.get(c.id);
  if (estaPerdido(c, p?.data)) return { k: 'perdido', texto: `não quis em ${fmtData(c.perdido_em)}`, cls: 'muted', ponto: 'off', ordem: 9 };
  if (f) return { k: 'ok', texto: `mensagem em ${fmtData(f.data)}`, cls: 'muted', ponto: 'ok', ordem: 5, followup: f };
  if (p && (!quitado(p) || p.entrega !== 'entregue')) return { k: 'ok', texto: 'venda em andamento', cls: 'muted', ponto: 'ok', ordem: 5 };
  if (enviada && Date.now() - new Date(enviada.enviado_em) < PAUSA_APOS_ENVIO_MS) {
    return { k: 'ok', texto: `mensagem enviada em ${fmtData(enviada.data)}`, cls: 'muted', ponto: 'ok', ordem: 4 };
  }
  if (c.negociacao_em && (!p || c.negociacao_em >= p.data)) {
    return { k: 'chamar', texto: c.valor_negociacao != null ? `negociando ${fmtCurto(c.valor_negociacao)}` : 'em negociação', cls: 'warn', ponto: 'warn', ordem: 1 };
  }
  const { status, dias_restantes: d } = statusRecompra(r);
  if (status === 'atrasado') return { k: 'chamar', texto: `atrasado ${-d} d`, cls: 'bad', ponto: 'bad', ordem: 0, dias: d };
  if (status === 'alerta') return { k: 'chamar', texto: d === 0 ? 'recompra hoje' : `recompra em ${d} d`, cls: 'warn', ponto: 'warn', ordem: 2, dias: d };
  if (status === 'sem_pedido') return { k: 'novo', texto: 'ainda não comprou', cls: 'muted', ponto: 'off', ordem: 6 };
  if (status === 'sem_padrao') return { k: 'novo', texto: 'aguarda 2ª compra', cls: 'muted', ponto: 'off', ordem: 6 };
  return { k: 'ok', texto: `recompra em ${d} d`, cls: 'muted', ponto: 'ok', ordem: 5, dias: d };
}

const porUrgencia = (a, b) => a.s.ordem - b.s.ordem || (a.s.dias ?? 999) - (b.s.dias ?? 999) || a.c.nome.localeCompare(b.c.nome);

export function classificar(base) {
  return base.clientes.filter((c) => !c.generico).map((c) => ({ c, s: situacaoCliente(c, base) }));
}
export const listaParaChamar = (base) => classificar(base).filter((x) => x.s.k === 'chamar').sort(porUrgencia);

export function atualizarContadorClientes(n) {
  const badge = document.getElementById('contador-clientes');
  if (!badge) return;
  badge.textContent = n;
  badge.classList.toggle('hidden', !n);
}

export function linhaCliente({ c, s }, base, { comWhatsApp = false } = {}) {
  const p = base.ultimoPedido.get(c.id);
  return linha({
    ponto: s.ponto,
    titulo: c.nome,
    sub: [st(s.cls, s.texto), p ? ` · última ${fmtData(p.data)}` : null],
    acao: comWhatsApp ? botaoWhatsApp(c) : null,
    chevron: !comWhatsApp,
    onclick: () => abrirCliente(c.id),
  });
}

// ---- Ficha do cliente (folha) ----
const ROTULO_ORIGEM = { maysa: 'Maysa', lucas: 'Lucas' };
const ROTULO_PAGAMENTO = { pix: 'Pix', cartao: 'Cartão' };

export async function abrirCliente(id) {
  abrirFolha({ titulo: 'Cliente', corpo: el('div', { id: 'folha-carregando' }) });
  loadingState(document.getElementById('folha-carregando'));
  let base;
  try {
    base = await carregarBase();
  } catch {
    errorState(document.querySelector('.folha-corpo'), () => abrirCliente(id));
    return;
  }
  const c = base.clientes.find((x) => x.id === id);
  if (!c) { fecharFolha(); toast('Cliente não encontrado.'); return; }
  const s = situacaoCliente(c, base);
  const r = base.recompra.get(id);
  const pedidos = base.pedidos.filter((p) => p.cliente_id === id);
  const indicados = base.clientes.filter((x) => x.indicado_por === id);
  const total = pedidos.reduce((t, p) => t + Number(p.valor), 0);
  const perdido = s.k === 'perdido';
  const reabrir = () => { mudou(); abrirCliente(id); };
  const { abrirVenda, abrirPedido, linhaPedido } = await import('./pedidos.js');

  const acoes = el('div', { class: 'acoes3' },
    botaoWhatsApp(c, 'acao verde', { voltar: () => abrirCliente(id) }),
    el('button', { class: 'acao pri', type: 'button', onclick: () => abrirVenda({ clienteId: id }) }, icone('mais'), 'Venda'),
    el('button', { class: 'acao', type: 'button', disabled: c.generico, onclick: () => abrirModalFollowup(c, reabrir) }, icone('calendario'), 'Agendar'));

  const sobre = [
    c.contato ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'WhatsApp'), el('span', { class: 'num' }, c.contato)) : null,
    c.origem ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Origem'), el('span', {}, ROTULO_ORIGEM[c.origem] || c.origem)) : null,
    c.forma_pagamento ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Costuma pagar'), el('span', {}, ROTULO_PAGAMENTO[c.forma_pagamento] || c.forma_pagamento)) : null,
    c.indicado_por ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Indicado por'),
      el('button', { class: 'link', type: 'button', onclick: () => abrirCliente(c.indicado_por) }, c.indicador?.nome || '—')) : null,
    indicados.length ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Indicou'), el('span', {}, indicados.map((x) => x.nome).join(', '))) : null,
    c.dose ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Dose'), el('span', {}, c.dose)) : null,
    typeof c.anotacao === 'string' && c.anotacao.trim() && c.anotacao !== 'null'
      ? el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Anotação'), el('span', {}, c.anotacao)) : null,
  ].filter(Boolean);

  const negociando = !perdido && c.negociacao_em && s.k === 'chamar' && s.ordem === 1;
  const maisAcoes = c.generico ? [] : [
    negociando
      ? el('button', { class: 'linha', type: 'button', onclick: async () => { await encerrarNegociacao(id); toast('Negociação encerrada.'); reabrir(); } },
        el('div', { class: 'principal' }, el('div', { class: 't' }, 'Encerrar negociação')))
      : (!perdido ? el('button', { class: 'linha', type: 'button', onclick: async () => { await marcarNegociacao(id); toast('Em negociação.'); reabrir(); } },
        el('div', { class: 'principal' }, el('div', { class: 't' }, 'Marcar como em negociação'), el('div', { class: 's' }, 'Ele aparece em "Chamar" até sair uma venda.'))) : null),
    perdido
      ? el('button', { class: 'linha', type: 'button', onclick: async () => { await retomarCliente(id); toast('De volta às listas.'); reabrir(); } },
        el('div', { class: 'principal' }, el('div', { class: 't' }, 'Retomar cliente')))
      : el('button', {
        class: 'linha', type: 'button',
        onclick: async () => {
          if (!await confirmar(`${c.nome} não quer agora? Ele sai dos alertas e a mensagem agendada é cancelada.`, { rotulo: 'Não quer agora' })) return;
          await cancelarFollowupsPendentes(id);
          await marcarPerdido(id);
          toast('Marcado como perdido.');
          reabrir();
        },
      }, el('div', { class: 'principal' }, el('div', { class: 't', style: 'color:var(--danger)' }, 'Não quer agora'))),
  ].filter(Boolean);

  abrirFolha({
    titulo: c.nome,
    extra: el('button', { class: 'link', type: 'button', onclick: () => abrirModalCliente(c, reabrir) }, 'Editar'),
    corpo: [
      c.generico
        ? el('div', { class: 'dica' }, 'Vendas sem comprador conhecido. O pagamento é casado na conferência do Mercado Pago.')
        : el('div', { class: 'dica' }, el('span', { class: `ponto ${s.ponto}`, style: 'display:inline-block;margin-right:6px' }), st(s.cls, s.texto),
          r?.frequencia ? ` · costuma comprar a cada ${r.frequencia} dias` : ''),
      acoes,
      s.followup ? el('div', { class: 'aviso' }, icone('calendario'),
        el('div', { class: 'principal' }, el('div', { class: 't' }, `Mensagem automática em ${fmtData(s.followup.data)}`),
          el('div', { class: 's' }, s.followup.mensagem)),
        botaoAsync({ class: 'pilula' }, 'Cancelar', async () => { await cancelarFollowupsPendentes(id); toast('Mensagem cancelada.'); reabrir(); })) : null,
      el('div', { class: 'grupo stats' },
        el('div', {}, el('div', { class: 'k' }, 'Compras'), el('div', { class: 'v' }, pedidos.length)),
        el('div', {}, el('div', { class: 'k' }, 'Total'), el('div', { class: 'v' }, fmtCurto(total))),
        el('div', {}, el('div', { class: 'k' }, 'Última'), el('div', { class: 'v' }, r?.ultimo_valor != null ? fmtCurto(r.ultimo_valor) : '—'))),
      secao('Histórico', { conta: pedidos.length || null },
        el('div', { class: 'grupo' }, pedidos.length
          ? pedidos.map((p) => linhaPedido(p, { onclick: () => abrirPedido(p.id) }))
          : el('div', { class: 'vazio-linha' }, 'Ainda não comprou.'))),
      sobre.length ? secao('Sobre', {}, el('div', { class: 'grupo' }, sobre)) : null,
      maisAcoes.length ? el('div', { class: 'grupo' }, maisAcoes) : null,
    ],
  });
}

// ---- Cadastro (modal do index.html) ----
let aoSalvarCliente = null;
let cacheIndicadores = [];

export async function abrirModalCliente(cliente, onSave) {
  const form = document.getElementById('form-cliente');
  form.reset();
  aoSalvarCliente = onSave || null;
  try {
    cacheIndicadores = await carregarClientes();
  } catch { /* select fica só com "—" */ }
  renderInto(document.getElementById('cliente-indicado-por'), [
    el('option', { value: '' }, '—'),
    ...cacheIndicadores.filter((x) => x.id !== cliente?.id && !x.generico).map((x) => el('option', { value: x.id }, x.nome)),
  ]);
  const v = (id, valor) => { document.getElementById(id).value = valor ?? ''; };
  v('cliente-id', cliente?.id);
  v('cliente-nome', cliente?.nome);
  v('cliente-contato', cliente?.contato);
  v('cliente-frequencia', cliente?.frequencia);
  v('cliente-dose', cliente?.dose);
  v('cliente-origem', cliente?.origem);
  v('cliente-forma-pagamento', cliente?.forma_pagamento);
  v('cliente-indicado-por', cliente?.indicado_por);
  v('cliente-anotacao', cliente?.anotacao);
  v('cliente-valor-negociacao', cliente?.valor_negociacao);
  document.getElementById('modal-cliente-titulo').textContent = cliente ? 'Editar cliente' : 'Novo cliente';
  document.getElementById('btn-remover-cliente').classList.toggle('hidden', !cliente || cliente.generico);
  // o "Não identificado" não tem WhatsApp
  document.getElementById('cliente-contato').required = !cliente?.generico;
  openModal('modal-cliente');
}

// ---- Importar contatos ----
// Celular (Chrome/Android): Contact Picker nativo. iPhone: arquivo .vcf
// (Contatos → Compartilhar) ou .csv nome,contato. Duplicados são pulados.
async function importarLista(itens) {
  const existentes = new Set((await carregarClientes()).map((c) => c.contato.replace(/\D/g, '')).filter(Boolean));
  const vistos = new Set();
  const novos = itens
    .map((i) => ({ nome: (i.nome || '').trim(), contato: normalizarContato(i.contato || '') }))
    .filter((i) => {
      const digitos = i.contato.replace(/\D/g, '');
      if (!i.nome || digitos.length < 10 || existentes.has(digitos) || vistos.has(digitos)) return false;
      vistos.add(digitos);
      return true;
    });
  if (!novos.length) return toast('Nenhum contato novo pra importar.');
  if (!await confirmar(`Importar ${novos.length} contato(s) como clientes?`, { rotulo: 'Importar', perigo: false })) return;
  let ok = 0;
  for (const n of novos) {
    try {
      await insert('clientes', { nome: n.nome, contato: n.contato });
      ok += 1;
    } catch { /* segue os demais; o total informa o resultado */ }
  }
  toast(`${ok} de ${novos.length} contato(s) importado(s).`);
  mudou();
}

function parseCsv(texto) {
  return texto.split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => l.split(/[;,]/))
    .filter((cols) => cols.length >= 2 && !/^nome$/i.test(cols[0].trim()))
    .map((cols) => ({ nome: cols[0], contato: cols[1] }));
}

function parseVcf(texto) {
  const decodificar = (linhaVcf) => {
    let v = linhaVcf.slice(linhaVcf.indexOf(':') + 1).trim();
    if (/QUOTED-PRINTABLE/i.test(linhaVcf)) {
      try { v = decodeURIComponent(v.replace(/=([0-9A-F]{2})/gi, '%$1')); } catch { /* mantém cru */ }
    }
    return v;
  };
  const itens = [];
  let atual = null;
  for (const l of texto.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    if (/^BEGIN:VCARD/i.test(l)) atual = { nome: '', nomeAlt: '', contato: '' };
    else if (/^END:VCARD/i.test(l)) {
      if (atual) itens.push({ nome: atual.nome || atual.nomeAlt, contato: atual.contato });
      atual = null;
    } else if (atual) {
      if (/^FN[;:]/i.test(l)) atual.nome = decodificar(l);
      else if (/^N[;:]/i.test(l)) atual.nomeAlt = decodificar(l).split(';').filter(Boolean).reverse().join(' ').trim();
      else if (/^TEL[;:]/i.test(l) && !atual.contato) atual.contato = decodificar(l);
    }
  }
  return itens;
}

export async function importarContatos() {
  if (navigator.contacts?.select) {
    try {
      const contatos = await navigator.contacts.select(['name', 'tel'], { multiple: true });
      await importarLista(contatos.map((ct) => ({ nome: ct.name?.[0], contato: ct.tel?.[0] })));
    } catch { /* seleção cancelada */ }
  } else {
    toast('Escolhe um arquivo .vcf (contatos compartilhados) ou .csv.');
    document.getElementById('csv-clientes').click();
  }
}

// ---- Tela Clientes ----
const FILTROS = [['chamar', 'Chamar'], ['ok', 'Em dia'], ['novo', 'Novos'], ['perdido', 'Perdidos'], ['todos', 'Todos']];

export function initClientes(container) {
  const estado = { filtro: 'chamar', busca: '' };
  let base = null;

  // ---- formulário (uma vez) ----
  const form = document.getElementById('form-cliente');
  const contato = document.getElementById('cliente-contato');
  contato.addEventListener('input', () => {
    const normalizado = normalizarContato(contato.value);
    if (contato.value !== normalizado) contato.value = normalizado;
  });
  submitOnce(form, async () => {
    const val = (id) => document.getElementById(id).value;
    try {
      await salvarCliente({
        id: val('cliente-id') || undefined,
        nome: val('cliente-nome').trim(),
        contato: normalizarContato(val('cliente-contato')),
        frequencia: val('cliente-frequencia') ? Number(val('cliente-frequencia')) : null,
        dose: val('cliente-dose').trim() || null,
        origem: val('cliente-origem') || null,
        forma_pagamento: val('cliente-forma-pagamento') || null,
        indicado_por: val('cliente-indicado-por') || null,
        anotacao: val('cliente-anotacao').trim() || null,
        valor_negociacao: val('cliente-valor-negociacao') ? parseDecimal(val('cliente-valor-negociacao')) : null,
      });
      closeModal('modal-cliente');
      toast('Salvo.');
      const cb = aoSalvarCliente;
      aoSalvarCliente = null;
      if (cb) cb(); else mudou();
    } catch {
      toast('Não consegui salvar. Confere a conexão e tenta de novo.');
    }
  });
  onClickOnce(document.getElementById('btn-remover-cliente'), async () => {
    const nome = document.getElementById('cliente-nome').value;
    if (!await confirmar(`Remover ${nome}? Ele sai das listas, mas o histórico continua.`, { rotulo: 'Remover' })) return;
    try {
      await softDelete('clientes', document.getElementById('cliente-id').value);
      closeModal('modal-cliente');
      fecharFolha();
      toast('Removido.');
      mudou();
    } catch {
      toast('Não consegui remover. Tenta de novo.');
    }
  });
  const csv = document.getElementById('csv-clientes');
  csv.addEventListener('change', () => {
    const arquivo = csv.files?.[0];
    csv.value = '';
    if (!arquivo) return;
    const leitor = new FileReader();
    leitor.onload = () => {
      const texto = String(leitor.result);
      importarLista(/BEGIN:VCARD/i.test(texto) ? parseVcf(texto) : parseCsv(texto));
    };
    leitor.readAsText(arquivo);
  });

  // ---- tela ----
  const lista = el('div', { class: 'grupo' });
  const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Filtro' });
  const busca = el('input', {
    class: 'busca', type: 'search', placeholder: 'Nome, telefone, anotação…', autocomplete: 'off', 'aria-label': 'Buscar cliente por qualquer campo',
    oninput: (e) => { estado.busca = e.target.value; desenharLista(); },
  });
  renderInto(container, [
    topo('Clientes', null,
      el('button', {
        class: 'icone-btn', type: 'button', 'aria-label': 'Mensagem em massa',
        onclick: async () => { const { abrirCampanhas } = await import('./campanhas.js'); abrirCampanhas(); },
      }, icone('megafone', 24)),
      el('button', { class: 'icone-btn', type: 'button', 'aria-label': 'Novo cliente', onclick: () => abrirModalCliente(null) }, icone('mais', 24))),
    el('div', { class: 'pad pilha', style: 'gap:12px' },
      el('div', { class: 'busca-wrap' }, icone('busca', 18), busca),
      chips,
      el('div', { id: 'clientes-lista' }, lista)),
  ]);

  function desenharLista() {
    if (!base) return;
    const todos = classificar(base);
    const grupos = {
      chamar: todos.filter((x) => x.s.k === 'chamar').sort(porUrgencia),
      ok: todos.filter((x) => x.s.k === 'ok').sort(porUrgencia),
      novo: todos.filter((x) => x.s.k === 'novo').sort((a, b) => a.c.nome.localeCompare(b.c.nome)),
      perdido: todos.filter((x) => x.s.k === 'perdido').sort((a, b) => a.c.nome.localeCompare(b.c.nome)),
      todos: [...todos].sort((a, b) => a.c.nome.localeCompare(b.c.nome)),
    };
    atualizarContadorClientes(grupos.chamar.length);
    const termo = estado.busca.trim().toLowerCase();
    renderInto(chips, FILTROS.map(([k, rotulo]) => el('button', {
      class: 'chip', type: 'button', 'aria-pressed': String(!termo && estado.filtro === k),
      onclick: () => { estado.filtro = k; estado.busca = ''; busca.value = ''; desenharLista(); },
    }, rotulo, el('b', {}, grupos[k].length))));
    const itens = termo ? grupos.todos.filter((x) => clienteCasaBusca(x.c, termo)) : grupos[estado.filtro];
    const comWa = !termo && estado.filtro === 'chamar';
    renderInto(lista, itens.length
      ? itens.map((x) => linhaCliente(x, base, { comWhatsApp: comWa }))
      : el('div', { class: 'vazio-linha' }, termo ? 'Nenhum cliente com esse nome, telefone ou anotação.' : 'Ninguém aqui.'));
  }

  async function refresh(novoEstado = {}) {
    if (novoEstado.filtro) { estado.filtro = novoEstado.filtro; estado.busca = ''; busca.value = ''; }
    if (!base) loadingState(lista);
    try {
      base = await carregarBase();
      desenharLista();
    } catch {
      errorState(lista, () => refresh());
    }
  }
  return refresh;
}

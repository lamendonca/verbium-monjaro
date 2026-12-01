// conciliacao.js — baixa de pedidos, fila "A conciliar" (extrato do Mercado
// Pago), contas a pagar dos lotes e divergências. Regras em
// business-rules.md §7; schema em sql/025_conciliacao.sql.
// O Pix chega sem nome do pagador: o casamento é sempre confirmado pelo
// operador — aqui só se SUGERE pedido por valor e data.

import { db, insert, softDelete, listView } from './db.js';
import {
  el, renderInto, loadingState, errorState, fmtMoney, fmtData, hojeISO,
  openModal, closeModal, toast, submitOnce, confirmar, parseDecimal,
  parseDateLocal, diffDias,
} from './ui.js';

const JANELA_SUGESTAO_DIAS = 45;
const FORMAS = { pix: 'Pix', cartao: 'Cartão', dinheiro: 'Dinheiro', transferencia: 'Transferência', outro: 'Outro' };

// ---- Dados ----
function unwrap({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

export const pedidosFinanceiro = async () => unwrap(await db.from('v_pedido_financeiro')
  .select('*, cliente:cliente_id(nome)').order('data', { ascending: false }));

const extratoMP = async () => unwrap(await db.from('v_mp_extrato')
  .select('*').eq('status', 'approved').order('data', { ascending: false }));

const recebimentosDoMes = async (mesISO) => {
  const [ano, mes] = mesISO.split('-').map(Number);
  const fim = `${mesISO}-${String(new Date(ano, mes, 0).getDate()).padStart(2, '0')}`;
  return unwrap(await db.from('recebimentos')
    .select('*, pedido:pedido_id(data, valor, cliente:cliente_id(nome))')
    .eq('is_active', true).gte('data', `${mesISO}-01`).lte('data', fim)
    .order('data', { ascending: false }));
};

// Quanto do pedido ainda não foi casado com dinheiro (pendente/parcial
// ou "pago" sem comprovante).
const emAberto = (p) => Number(p.saldo) + Number(p.sem_comprovante);

// Sugestão: valor igual primeiro, depois valor mais próximo, depois data
// mais próxima. Só pedidos até 45 dias de distância do pagamento.
export function sugerirPedidos(mp, pedidos, max = 3) {
  const dataMp = parseDateLocal(mp.data_local);
  const livre = Number(mp.a_conciliar);
  return pedidos
    .filter((p) => emAberto(p) > 0)
    .map((p) => ({
      p,
      dias: Math.abs(diffDias(parseDateLocal(p.data), dataMp)),
      dif: Math.abs(emAberto(p) - livre),
    }))
    .filter((s) => s.dias <= JANELA_SUGESTAO_DIAS)
    .sort((a, b) => a.dif - b.dif || a.dias - b.dias)
    .slice(0, max)
    .map((s) => s.p);
}

const rotuloPedido = (p) => `${p.cliente?.nome || '—'} · ${fmtData(p.data)} · ${fmtMoney(p.valor)}`;
const rotuloMp = (m) => `${m.metodo === 'pix' ? 'Pix' : 'Cartão'} de ${fmtData(m.data_local)} · ${fmtMoney(m.valor)}`;

// ---- Tela ----
export function initConciliacao({ onMudanca }) {
  const elStatus = document.getElementById('conc-status');
  const elAlertas = document.getElementById('conc-alertas');
  const elLista = document.getElementById('conc-lista');
  const tabs = [...document.querySelectorAll('#tabs-conciliacao .tab')];
  const mesInput = document.getElementById('conc-mes');
  mesInput.value = hojeISO().slice(0, 7);
  let aba = 'conciliar';
  let cache = null;
  let mostrarIgnorados = false;

  // ---- Modal de baixa (manual ou casada com o MP) ----
  const formBaixa = document.getElementById('form-baixa');
  const cb = {
    pedidoId: document.getElementById('baixa-pedido-id'),
    mpId: document.getElementById('baixa-mp-id'),
    grupoPedido: document.getElementById('baixa-grupo-pedido'),
    pedido: document.getElementById('baixa-pedido'),
    contexto: document.getElementById('baixa-contexto'),
    valor: document.getElementById('baixa-valor'),
    grupoManual: document.getElementById('baixa-grupo-manual'),
    data: document.getElementById('baixa-data'),
    forma: document.getElementById('baixa-forma'),
    taxa: document.getElementById('baixa-taxa'),
    obs: document.getElementById('baixa-obs'),
  };

  function abrirBaixaManual(p) {
    formBaixa.reset();
    cb.pedidoId.value = p.pedido_id;
    cb.mpId.value = '';
    cb.grupoPedido.classList.add('hidden');
    cb.grupoManual.classList.remove('hidden');
    cb.contexto.textContent = `${rotuloPedido(p)} — em aberto ${fmtMoney(emAberto(p))}`;
    cb.valor.value = String(emAberto(p)).replace('.', ',');
    cb.data.value = hojeISO();
    document.getElementById('modal-baixa-titulo').textContent = 'Dar baixa';
    openModal('modal-baixa');
  }

  function abrirBaixaMp(m, pedidoSugerido) {
    formBaixa.reset();
    cb.mpId.value = m.mp_id;
    cb.grupoManual.classList.add('hidden'); // data e taxa vêm do extrato
    const abertos = cache.pedidos.filter((p) => emAberto(p) > 0);
    cb.grupoPedido.classList.toggle('hidden', !!pedidoSugerido);
    renderInto(cb.pedido, [
      el('option', { value: '' }, 'Escolha o pedido'),
      ...abertos.map((p) => el('option', { value: p.pedido_id }, `${rotuloPedido(p)} (aberto ${fmtMoney(emAberto(p))})`)),
    ]);
    const atualizar = () => {
      const p = cache.pedidos.find((x) => x.pedido_id === (pedidoSugerido?.pedido_id || cb.pedido.value));
      cb.pedidoId.value = p?.pedido_id || '';
      const sugestao = p ? Math.min(emAberto(p), Number(m.a_conciliar)) : Number(m.a_conciliar);
      cb.valor.value = String(sugestao).replace('.', ',');
      cb.contexto.textContent = `${rotuloMp(m)} — disponível ${fmtMoney(m.a_conciliar)}`
        + (p ? ` · pedido de ${p.cliente?.nome || '—'} em aberto ${fmtMoney(emAberto(p))}` : '');
    };
    cb.pedido.onchange = atualizar;
    atualizar();
    document.getElementById('modal-baixa-titulo').textContent = 'Conciliar pagamento';
    openModal('modal-baixa');
  }

  submitOnce(formBaixa, async () => {
    const valor = parseDecimal(cb.valor.value);
    if (!cb.pedidoId.value) return toast('Escolha o pedido.');
    if (!(valor > 0)) return toast('Valor inválido.');
    const mp = cb.mpId.value ? cache.extrato.find((m) => String(m.mp_id) === cb.mpId.value) : null;
    if (mp && valor > Number(mp.a_conciliar)) return toast(`Só há ${fmtMoney(mp.a_conciliar)} disponível nesse pagamento.`);
    const linha = mp
      ? { pedido_id: cb.pedidoId.value, mp_pagamento_id: mp.mp_id, valor_bruto: valor,
          forma: mp.metodo === 'pix' ? 'pix' : 'cartao' }
      : { pedido_id: cb.pedidoId.value, valor_bruto: valor, data: cb.data.value, forma: cb.forma.value,
          taxa: parseDecimal(cb.taxa.value), observacao: cb.obs.value.trim() || null };
    try {
      await insert('recebimentos', linha);
      closeModal('modal-baixa');
      toast('Baixa registrada.');
      onMudanca();
    } catch (e) {
      toast(e.message.includes('ja_conciliado') ? 'Esse pagamento já foi usado em outra baixa.'
        : 'Não consegui registrar. Confere a conexão e tenta de novo.');
    }
  });

  // ---- Modal de pagamento ao fornecedor ----
  const formPl = document.getElementById('form-pagamento-lote');
  const cp = {
    compra: document.getElementById('pl-compra-id'),
    contexto: document.getElementById('pl-contexto'),
    valor: document.getElementById('pl-valor'),
    data: document.getElementById('pl-data'),
    forma: document.getElementById('pl-forma'),
    obs: document.getElementById('pl-obs'),
  };
  function abrirPagamentoLote(l) {
    formPl.reset();
    cp.compra.value = l.compra_id;
    cp.contexto.textContent = `${l.referencia || `Lote de ${fmtData(l.data)}`} — falta ${fmtMoney(l.a_pagar)} de ${fmtMoney(l.custo_total)}`;
    cp.valor.value = String(l.a_pagar).replace('.', ',');
    cp.data.value = hojeISO();
    openModal('modal-pagamento-lote');
  }
  submitOnce(formPl, async () => {
    const valor = parseDecimal(cp.valor.value);
    if (!(valor > 0)) return toast('Valor inválido.');
    try {
      await insert('pagamentos_lote', {
        compra_id: cp.compra.value, valor, data: cp.data.value, forma: cp.forma.value,
        observacao: cp.obs.value.trim() || null,
      });
      closeModal('modal-pagamento-lote');
      toast('Pagamento registrado.');
      onMudanca();
    } catch {
      toast('Não consegui registrar. Confere a conexão e tenta de novo.');
    }
  });

  // ---- Ações de linha ----
  async function ignorar(m, valor) {
    if (valor && !await confirmar(`${rotuloMp(m)} não é venda de Mounjaro? Ele sai da fila "A conciliar".`, { rotulo: 'Não é venda', perigo: false })) return;
    try {
      const { error } = await db.from('mp_pagamentos').update({ ignorado: valor }).eq('mp_id', m.mp_id);
      if (error) throw error;
      toast(valor ? 'Fora da fila.' : 'Voltou para a fila.');
      onMudanca();
    } catch {
      toast('Não consegui salvar. Tenta de novo.');
    }
  }

  async function desfazer(r) {
    const nome = r.pedido?.cliente?.nome || '—';
    if (!await confirmar(`Desfazer a baixa de ${fmtMoney(r.valor_bruto)} de ${nome}? O status do pedido não muda — ajuste em Pedidos se precisar.`, { rotulo: 'Desfazer' })) return;
    try {
      await softDelete('recebimentos', r.id);
      toast('Baixa desfeita.');
      onMudanca();
    } catch {
      toast('Não consegui desfazer. Tenta de novo.');
    }
  }

  // ---- Cards ----
  function cardMp(m) {
    const sugestoes = sugerirPedidos(m, cache.pedidos);
    const parcial = Number(m.conciliado) > 0;
    return el('div', { class: 'list-item conc-item' },
      el('div', { class: 'info' },
        el('div', { class: 'title' }, `${fmtMoney(m.a_conciliar)}${parcial ? ` de ${fmtMoney(m.valor)}` : ''}`),
        el('div', { class: 'sub' }, `${m.metodo === 'pix' ? 'Pix' : 'Cartão'} de ${fmtData(m.data_local)}${Number(m.taxa) > 0 ? ` · taxa ${fmtMoney(m.taxa)}` : ''}${m.descricao ? ` · ${m.descricao}` : ''}`),
        sugestoes.length
          ? el('div', { class: 'conc-sugestoes' },
              el('div', { class: 'form-hint' }, 'Parece ser:'),
              ...sugestoes.map((p) => el('button', {
                class: 'btn btn-outline btn-sm conc-sugestao', type: 'button',
                onclick: () => abrirBaixaMp(m, p),
              }, `${p.cliente?.nome || '—'} · ${fmtData(p.data)} · aberto ${fmtMoney(emAberto(p))}`)))
          : el('div', { class: 'form-hint' }, 'Nenhum pedido em aberto com valor/data parecidos.')),
      el('div', { class: 'actions' },
        el('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => abrirBaixaMp(m, null) }, 'Outro pedido'),
        el('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => ignorar(m, true) }, 'Não é venda')));
  }

  function cardIgnorado(m) {
    return el('div', { class: 'list-item' },
      el('div', { class: 'info' },
        el('div', { class: 'title' }, fmtMoney(m.valor)),
        el('div', { class: 'sub' }, `${rotuloMp(m)}${m.descricao ? ` · ${m.descricao}` : ''}`)),
      el('div', { class: 'actions' },
        el('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => ignorar(m, false) }, 'Voltar à fila')));
  }

  function cardAReceber(p) {
    const recebido = Number(p.recebido_bruto);
    return el('div', { class: 'list-item' },
      el('div', { class: 'info' },
        el('div', { class: 'title' }, p.cliente?.nome || '—'),
        el('div', { class: 'sub' }, `${fmtData(p.data)} · ${fmtMoney(p.valor)}${recebido > 0 ? ` · recebido ${fmtMoney(recebido)}` : ''}`),
        el('div', { class: 'badges' },
          el('span', { class: `badge ${p.pagamento === 'pago' ? 'badge-gray' : 'badge-yellow'}` },
            p.pagamento === 'pago' ? 'pago sem comprovante' : `falta ${fmtMoney(p.saldo)}`))),
      el('div', { class: 'actions' },
        el('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => abrirBaixaManual(p) }, 'Dar baixa')));
  }

  function cardAPagar(l) {
    return el('div', { class: 'list-item' },
      el('div', { class: 'info' },
        el('div', { class: 'title' }, l.referencia || `Lote de ${fmtData(l.data)}`),
        el('div', { class: 'sub' }, `custo ${fmtMoney(l.custo_total)} · pago ${fmtMoney(l.pago_registrado)}`),
        el('div', { class: 'badges' }, el('span', { class: 'badge badge-red' }, `falta ${fmtMoney(l.a_pagar)}`))),
      el('div', { class: 'actions' },
        el('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => abrirPagamentoLote(l) }, 'Pagar')));
  }

  function cardRecebimento(r) {
    const taxa = Number(r.taxa);
    return el('div', { class: 'list-item' },
      el('div', { class: 'info' },
        el('div', { class: 'title' }, r.pedido?.cliente?.nome || '—'),
        el('div', { class: 'sub' },
          `${fmtData(r.data)} · ${FORMAS[r.forma] || r.forma}${taxa > 0 ? ` · taxa ${fmtMoney(taxa)}` : ''}${r.observacao ? ` · ${r.observacao}` : ''}`),
        el('div', { class: 'badges' },
          el('span', { class: `badge ${r.mp_pagamento_id ? 'badge-purple' : 'badge-gray'}` },
            r.mp_pagamento_id ? 'extrato MP' : 'manual'))),
      el('div', { class: 'actions' },
        el('div', { class: 'title', style: 'color: var(--success)' }, fmtMoney(r.valor_liquido)),
        el('button', { class: 'btn btn-outline btn-sm', type: 'button', onclick: () => desfazer(r) }, 'Desfazer')));
  }

  function textoAlerta(a) {
    const ped = cache.pedidos.find((p) => p.pedido_id === a.ref);
    const nome = ped ? `${ped.cliente?.nome || '—'} (${fmtData(ped.data)})` : 'pedido removido';
    switch (a.tipo) {
      case 'recebido_a_mais': return `Pedido de ${nome} recebeu ${fmtMoney(a.valor)} a mais que o valor.`;
      case 'pago_com_saldo': return `Pedido de ${nome} está pago, mas faltam ${fmtMoney(a.valor)} nas baixas.`;
      case 'mp_estornado': return `Um pagamento do Mercado Pago com baixa de ${fmtMoney(a.valor)} foi estornado (total ou parcial) — revise a baixa em Conciliado.`;
      case 'baixa_em_pedido_invalido': return `Há ${fmtMoney(a.valor)} de baixa em um pedido que foi removido ou bonificado — desfaça a baixa em Conciliado.`;
      case 'lote_pago_a_mais': return `Um lote tem ${fmtMoney(a.valor)} pagos a mais que o custo.`;
      default: return a.tipo;
    }
  }

  // ---- Render ----
  function renderStatus(status) {
    const s = status?.[0];
    const quando = s?.ultima_sincronizacao
      ? new Date(s.ultima_sincronizacao).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
      : 'ainda não sincronizou';
    const erroRecente = s?.ultimo_erro && s.ultimo_erro_em && (!s.ultima_sincronizacao || s.ultimo_erro_em > s.ultima_sincronizacao);
    renderInto(elStatus, [
      el('span', {}, `Extrato Mercado Pago · atualizado ${quando}`),
      erroRecente ? el('span', { class: 'badge badge-red', style: 'margin-left:6px' }, 'falha na última leitura') : null,
    ]);
  }

  function renderAba() {
    if (!cache) return;
    const { pedidos, extrato, lotes, recebidos } = cache;
    if (aba === 'conciliar') {
      const fila = extrato.filter((m) => !m.ignorado && Number(m.a_conciliar) > 0);
      const ignorados = extrato.filter((m) => m.ignorado);
      const nodes = fila.length ? fila.map(cardMp)
        : [el('div', { class: 'empty' }, el('div', { class: 'icon', 'aria-hidden': 'true' }, '✅'), el('div', {}, 'Nada a conciliar no extrato.'))];
      if (ignorados.length) {
        nodes.push(el('button', {
          class: 'btn btn-outline btn-sm', type: 'button', style: 'margin-top:8px',
          onclick: () => { mostrarIgnorados = !mostrarIgnorados; renderAba(); },
        }, mostrarIgnorados ? 'Esconder os que não são venda' : `Ver os que não são venda (${ignorados.length})`));
        if (mostrarIgnorados) nodes.push(...ignorados.map(cardIgnorado));
      }
      renderInto(elLista, nodes);
    } else if (aba === 'receber') {
      const pendentes = pedidos.filter((p) => Number(p.saldo) > 0);
      const semComprovante = pedidos.filter((p) => Number(p.sem_comprovante) > 0);
      const nodes = pendentes.length ? pendentes.map(cardAReceber)
        : [el('div', { class: 'empty' }, el('div', { class: 'icon', 'aria-hidden': 'true' }, '🎉'), el('div', {}, 'Nenhum pedido pendente de pagamento.'))];
      if (semComprovante.length) {
        const total = semComprovante.reduce((s, p) => s + Number(p.sem_comprovante), 0);
        nodes.push(
          el('div', { class: 'section-title' }, `Pagos sem comprovante · ${semComprovante.length} · ${fmtMoney(total)}`),
          el('div', { class: 'form-hint', style: 'margin:-6px 0 10px' },
            'Marcados como pagos, mas ainda sem baixa casada. Concilie pela aba "A conciliar" ou dê baixa manual (dinheiro, outro banco).'),
          ...semComprovante.map(cardAReceber));
      }
      renderInto(elLista, nodes);
    } else if (aba === 'pagar') {
      const abertos = lotes.filter((l) => Number(l.a_pagar) > 0);
      renderInto(elLista, abertos.length ? abertos.map(cardAPagar)
        : [el('div', { class: 'empty' }, el('div', { class: 'icon', 'aria-hidden': 'true' }, '📦'), el('div', {}, 'Nenhum lote com pagamento em aberto.'))]);
    } else {
      const bruto = recebidos.reduce((s, r) => s + Number(r.valor_bruto), 0);
      const taxas = recebidos.reduce((s, r) => s + Number(r.taxa), 0);
      renderInto(elLista, [
        el('div', { class: 'form-hint', style: 'margin-bottom:10px' },
          `${recebidos.length} baixa(s) · bruto ${fmtMoney(bruto)} · taxas ${fmtMoney(taxas)} · líquido ${fmtMoney(bruto - taxas)}`),
        ...(recebidos.length ? recebidos.map(cardRecebimento)
          : [el('div', { class: 'empty' }, el('div', { class: 'icon', 'aria-hidden': 'true' }, '🧾'), el('div', {}, 'Nenhuma baixa neste mês.'))]),
      ]);
    }
    mesInput.closest('.form-group').classList.toggle('hidden', aba !== 'conciliado');
  }

  tabs.forEach((t) => t.addEventListener('click', () => {
    tabs.forEach((x) => x.classList.toggle('active', x === t));
    aba = t.dataset.aba;
    renderAba();
  }));
  mesInput.addEventListener('change', async () => {
    try {
      cache.recebidos = await recebimentosDoMes(mesInput.value || hojeISO().slice(0, 7));
      renderAba();
    } catch {
      errorState(elLista, refresh);
    }
  });

  async function refresh() {
    loadingState(elLista);
    try {
      const [pedidos, extrato, lotes, recebidos, alertas, status] = await Promise.all([
        pedidosFinanceiro(), extratoMP(), listView('v_lote_a_pagar'),
        recebimentosDoMes(mesInput.value || hojeISO().slice(0, 7)),
        listView('v_conciliacao_alertas'), listView('v_mp_status'),
      ]);
      cache = { pedidos, extrato, lotes, recebidos };
      renderStatus(status);

      const fila = extrato.filter((m) => !m.ignorado && Number(m.a_conciliar) > 0);
      document.getElementById('conc-kpi-receber').textContent =
        fmtMoney(pedidos.reduce((s, p) => s + Number(p.saldo), 0));
      document.getElementById('conc-kpi-conciliar').textContent =
        `${fmtMoney(fila.reduce((s, m) => s + Number(m.a_conciliar), 0))}`;
      document.getElementById('conc-kpi-pagar').textContent =
        fmtMoney(lotes.reduce((s, l) => s + Number(l.a_pagar), 0));
      document.getElementById('conc-kpi-conciliar-qtd').textContent = `${fila.length} pagamento(s)`;

      renderInto(elAlertas, alertas.map((a) => el('div', { class: 'conc-alerta', role: 'alert' }, `⚠ ${textoAlerta(a)}`)));
      renderAba();
    } catch {
      renderInto(elAlertas, []);
      errorState(elLista, refresh);
    }
  }

  return refresh;
}

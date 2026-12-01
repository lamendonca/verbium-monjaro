// financeiro.js — tela Dinheiro: lucro do mês, tendência, pendências e
// detalhes (por cliente, por lote, indicações, baixas, avulsos). Fórmulas
// em business-rules.md §4/§9. Toda receita sai de v_pedido_financeiro (só
// pedido pago, líquido de taxa) — lote, mês, cliente e total batem entre si.

import { db, list, insert, update, softDelete, listView } from './db.js';
import { carregarPedidos, carregarExtrato, filaDoExtrato, carregarClientes } from './dados.js';
import { graficoLucro } from './chart.js';
import {
  abrirConferencia, recebimentosDoMes, alertasConciliacao, textoAlerta, linhaBaixa, linhaIgnorado,
} from './conciliacao.js';
import {
  el, renderInto, loadingState, errorState, fmtCurto, fmtData, hojeISO, mesAtualISO, openModal,
  closeModal, toast, submitOnce, onClickOnce, confirmar, parseDecimal, fmtEntrada, topo, secao,
  linha, icone, mudou, irPara, nomeMes, deslocarMes, seta,
} from './ui.js';

export const lucroPorLote = () => listView('v_lucro_por_lote');
export const listarLancamentos = () => list('lancamentos', {
  order: 'data', ascending: false, select: '*, cliente:cliente_id(nome)',
});

export async function tendenciaMensal() {
  const data = await listView('v_financeiro_mensal');
  return data.map((m) => ({
    mes: String(m.mes).slice(0, 7), receita: Number(m.receita), custo: Number(m.custo), pedidos_pagos: Number(m.pedidos_pagos),
  }));
}

const avulsosDoMes = (lancamentos, ym) => lancamentos
  .filter((l) => l.data.startsWith(ym))
  .reduce((s, l) => s + (l.tipo === 'receita' ? Number(l.valor) : -Number(l.valor)), 0);

export function resumoDoMes(mensal, lancamentos, ym) {
  const m = mensal.find((x) => x.mes === ym) || { receita: 0, custo: 0, pedidos_pagos: 0 };
  const avulsos = avulsosDoMes(lancamentos, ym);
  const lucro = m.receita - m.custo + avulsos;
  return { ...m, avulsos, lucro, margem: m.receita ? lucro / m.receita : 0 };
}

// ---- Indicações do mês (business-rules.md §4) ----
// Venda paga de cliente indicado conta para quem indicou (direta) e para os
// de cima na cadeia (indireta). Bonificar é decisão manual — aqui é só visibilidade.
export async function indicacoesDoMes(ym) {
  const [clientes, pedidos] = await Promise.all([
    list('clientes', { select: 'id, nome, indicado_por' }),
    carregarPedidos(),
  ]);
  const doMes = pedidos.filter((p) => p.data.startsWith(ym));
  const porId = new Map(clientes.map((c) => [c.id, c]));
  const jaBonificados = new Set(doMes.filter((p) => p.pagamento === 'bonificado').map((p) => p.cliente_id));
  const stats = new Map();
  for (const v of doMes.filter((p) => p.pagamento === 'pago')) {
    const comprador = porId.get(v.cliente_id);
    if (!comprador?.indicado_por) continue;
    const visitados = new Set([comprador.id]); // trava contra ciclo na cadeia
    let nivel = 1;
    let indicadorId = comprador.indicado_por;
    while (indicadorId && !visitados.has(indicadorId)) {
      visitados.add(indicadorId);
      const indicador = porId.get(indicadorId);
      if (!indicador) break;
      const s = stats.get(indicadorId) || { nome: indicador.nome, diretas: { qtd: 0, total: 0, nomes: new Set() }, indiretas: { qtd: 0, total: 0, nomes: new Set() } };
      const alvo = nivel === 1 ? s.diretas : s.indiretas;
      alvo.qtd += 1;
      alvo.total += Number(v.valor);
      alvo.nomes.add(comprador.nome);
      stats.set(indicadorId, s);
      indicadorId = indicador.indicado_por;
      nivel += 1;
    }
  }
  return [...stats.entries()]
    .map(([id, s]) => ({ ...s, bonificado: jaBonificados.has(id) }))
    .sort((a, b) => (b.diretas.total + b.indiretas.total) - (a.diretas.total + a.indiretas.total));
}

// ---- Lançamento avulso (modal do index.html) ----
async function abrirModalLancamento(lancamento) {
  document.getElementById('form-lancamento').reset();
  try {
    const clientes = (await carregarClientes()).filter((c) => !c.generico);
    renderInto(document.getElementById('lancamento-cliente'), clientes.map((c) => el('option', { value: c.id }, c.nome)));
  } catch {
    return toast('Não consegui carregar os clientes. Tenta de novo.');
  }
  const v = (id, valor) => { document.getElementById(id).value = valor ?? ''; };
  v('lancamento-id', lancamento?.id);
  if (lancamento) v('lancamento-cliente', lancamento.cliente_id);
  v('lancamento-tipo', lancamento?.tipo || 'despesa');
  v('lancamento-data', lancamento?.data || hojeISO());
  v('lancamento-valor', lancamento ? fmtEntrada(lancamento.valor) : '');
  v('lancamento-descricao', lancamento?.descricao);
  document.getElementById('modal-lancamento-titulo').textContent = lancamento ? 'Editar lançamento' : 'Novo lançamento';
  document.getElementById('btn-remover-lancamento').classList.toggle('hidden', !lancamento);
  openModal('modal-lancamento');
}

const kv = (k, v, estilo) => el('div', { class: 'kv' }, el('span', { class: 'k' }, k), el('span', { class: 'num', style: estilo || null }, v));
const corValor = (v) => (v < 0 ? 'color:var(--danger)' : null);

// ---- Tela Dinheiro ----
export function initDinheiro(container) {
  const estado = { mes: mesAtualISO(), abertos: new Set() };

  submitOnce(document.getElementById('form-lancamento'), async () => {
    const val = (id) => document.getElementById(id).value;
    try {
      const reg = {
        cliente_id: val('lancamento-cliente'), tipo: val('lancamento-tipo'), data: val('lancamento-data'),
        valor: parseDecimal(val('lancamento-valor')), descricao: val('lancamento-descricao').trim() || null,
      };
      if (val('lancamento-id')) await update('lancamentos', val('lancamento-id'), reg);
      else await insert('lancamentos', reg);
      closeModal('modal-lancamento');
      toast('Salvo.');
      mudou();
    } catch {
      toast('Não consegui salvar. Confere a conexão e tenta de novo.');
    }
  });
  onClickOnce(document.getElementById('btn-remover-lancamento'), async () => {
    if (!await confirmar('Remover este lançamento?', { rotulo: 'Remover' })) return;
    try {
      await softDelete('lancamentos', document.getElementById('lancamento-id').value);
      closeModal('modal-lancamento');
      toast('Removido.');
      mudou();
    } catch {
      toast('Não consegui remover. Tenta de novo.');
    }
  });

  const corpo = el('div', { class: 'pad pilha' });
  renderInto(container, [topo('Dinheiro'), corpo]);

  // details que o operador abriu continuam abertos entre recargas
  const acc = (chave, titulo, dica, conteudo) => {
    const d = el('details', { class: 'acc', open: estado.abertos.has(chave) || null },
      el('summary', {}, titulo, dica != null ? el('span', { class: 'dica' }, dica) : null, seta()),
      el('div', { class: 'dentro' }, conteudo));
    d.addEventListener('toggle', () => { if (d.open) estado.abertos.add(chave); else estado.abertos.delete(chave); });
    return d;
  };

  async function refresh() {
    if (!corpo.childElementCount) loadingState(corpo);
    try {
      const ym = estado.mes;
      const [mensal, lancamentos, pedidos, lotes, extrato, alertas, compras, aPagar, baixas, indicacoes] = await Promise.all([
        tendenciaMensal(), listarLancamentos(), carregarPedidos(), lucroPorLote(), carregarExtrato(),
        alertasConciliacao(), list('compras', { select: 'custo_total' }), listView('v_lote_a_pagar'),
        recebimentosDoMes(ym), indicacoesDoMes(ym),
      ]);
      const r = resumoDoMes(mensal, lancamentos, ym);
      const ant = resumoDoMes(mensal, lancamentos, deslocarMes(ym, -1));
      const semMovimento = !r.pedidos_pagos && !r.avulsos;
      // mês sem venda paga ainda (ex.: dia 1) não é "queda de 100%"
      const variacao = ant.lucro && !semMovimento ? (r.lucro - ant.lucro) / Math.abs(ant.lucro) : null;
      const atual = mesAtualISO();
      const meses = [-5, -4, -3, -2, -1, 0].map((n) => deslocarMes(atual, n));
      const fila = filaDoExtrato(extrato);
      const ignorados = extrato.filter((m) => m.ignorado);
      const devendo = pedidos.filter((p) => p.saldo > 0);
      const dividas = aPagar.filter((x) => Number(x.a_pagar) > 0);

      // lucro por cliente no mês (receita líquida − custo, mesma view)
      const porCliente = new Map();
      for (const p of pedidos.filter((x) => x.data.startsWith(ym))) {
        const c = porCliente.get(p.cliente_id) || { nome: p.cliente?.nome || '—', lucro: 0, vendas: 0 };
        c.lucro += p.receita - p.custo;
        c.vendas += 1;
        porCliente.set(p.cliente_id, c);
      }
      for (const l of lancamentos.filter((x) => x.data.startsWith(ym))) {
        const c = porCliente.get(l.cliente_id) || { nome: l.cliente?.nome || '—', lucro: 0, vendas: 0 };
        c.lucro += l.tipo === 'receita' ? Number(l.valor) : -Number(l.valor);
        porCliente.set(l.cliente_id, c);
      }

      const avulsosTotal = lancamentos.reduce((s, l) => s + (l.tipo === 'receita' ? Number(l.valor) : -Number(l.valor)), 0);
      const total = {
        investido: compras.reduce((s, c) => s + Number(c.custo_total), 0),
        recebido: pedidos.reduce((s, p) => s + (p.pagamento === 'pago' ? p.receita : p.recebido_bruto - p.taxa), 0),
        aReceber: devendo.reduce((s, p) => s + p.saldo, 0),
        lucro: lotes.reduce((s, l) => s + Number(l.lucro), 0) + avulsosTotal,
        pagos: mensal.reduce((s, m) => s + m.pedidos_pagos, 0),
      };

      const pendencias = [
        fila.length ? linha({
          titulo: 'Conferir Mercado Pago', sub: `${fila.length} pagamento(s) sem venda`,
          fim: el('div', { class: 'fim' }, el('div', { class: 'v' }, fmtCurto(fila.reduce((s, m) => s + Number(m.a_conciliar), 0)))),
          chevron: true, onclick: abrirConferencia,
        }) : null,
        devendo.length ? linha({
          titulo: 'Clientes devendo', sub: `${devendo.length} venda(s)`,
          fim: el('div', { class: 'fim' }, el('div', { class: 'v' }, fmtCurto(total.aReceber))),
          chevron: true, onclick: () => irPara('vendas', { filtro: 'pend' }),
        }) : null,
        dividas.length ? linha({
          titulo: 'Pagar fornecedor', sub: dividas.map((d) => d.referencia || `lote de ${fmtData(d.data)}`).join(', '),
          fim: el('div', { class: 'fim' }, el('div', { class: 'v', style: 'color:var(--warning)' }, fmtCurto(dividas.reduce((s, d) => s + Number(d.a_pagar), 0)))),
          chevron: true, onclick: () => irPara('estoque'),
        }) : null,
      ].filter(Boolean);

      renderInto(corpo, [
        el('div', { class: 'seg' },
          el('button', { class: 'seta-mes', type: 'button', 'aria-label': 'Mês anterior', onclick: () => { estado.mes = deslocarMes(ym, -1); refresh(); } }, '‹'),
          el('div', { class: 'mes' }, `${nomeMes(ym)} ${ym.slice(0, 4)}`),
          el('button', { class: 'seta-mes', type: 'button', 'aria-label': 'Próximo mês', disabled: ym >= atual, onclick: () => { estado.mes = deslocarMes(ym, 1); refresh(); } }, '›')),
        el('div', { class: 'grupo' },
          el('div', { class: 'destaque' },
            el('span', { class: 'k' }, 'Lucro do mês'),
            el('span', { class: 'grande', style: corValor(r.lucro) }, fmtCurto(r.lucro)),
            variacao != null ? el('span', { class: `delta ${variacao >= 0 ? 'up' : 'down'}` },
              `${variacao >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(variacao * 100))}% vs ${nomeMes(deslocarMes(ym, -1))}`)
              : semMovimento ? el('span', { class: 'dica' }, 'nenhuma venda paga neste mês ainda') : null),
          el('div', { class: 'stats', style: 'border-top:1px solid var(--border)' },
            el('div', {}, el('div', { class: 'k' }, 'Entrou'), el('div', { class: 'v' }, fmtCurto(r.receita))),
            el('div', {}, el('div', { class: 'k' }, 'Custo'), el('div', { class: 'v' }, fmtCurto(r.custo))),
            el('div', {}, el('div', { class: 'k' }, 'Margem'), el('div', { class: 'v' }, r.receita ? `${Math.round(r.margem * 100)}%` : '—'))),
          el('div', { style: 'border-top:1px solid var(--border)' },
            graficoLucro(meses.map((m) => ({ mes: m, lucro: resumoDoMes(mensal, lancamentos, m).lucro })), ym, (m) => { estado.mes = m; refresh(); }))),
        alertas.length ? secao('Divergências', { conta: alertas.length },
          ...alertas.map((a) => el('div', { class: 'aviso erro', style: 'margin-bottom:8px' }, icone('alerta'),
            el('div', { class: 'principal' }, el('div', { class: 's', style: 'color:var(--text)' }, textoAlerta(a, pedidos)))))) : null,
        pendencias.length ? secao('Pendências', {}, el('div', { class: 'grupo' }, pendencias)) : null,
        secao(`Detalhes de ${nomeMes(ym)}`, {}, el('div', { class: 'grupo' },
          acc('clientes', 'Lucro por cliente', porCliente.size || null, porCliente.size
            ? [...porCliente.values()].sort((a, b) => b.lucro - a.lucro).map((c) => kv(c.nome, fmtCurto(c.lucro), corValor(c.lucro)))
            : el('div', { class: 'vazio-linha' }, 'Sem vendas no mês.')),
          acc('indicacoes', 'Indicações', indicacoes.length || null, indicacoes.length
            ? indicacoes.map((i) => linha({
              titulo: `${i.nome}${i.bonificado ? ' · brinde dado ✓' : ''}`,
              sub: [i.diretas.qtd ? `diretas: ${[...i.diretas.nomes].join(', ')}` : null, i.indiretas.qtd ? `indiretas: ${[...i.indiretas.nomes].join(', ')}` : null].filter(Boolean).join(' · '),
              fim: el('div', { class: 'fim' }, el('div', { class: 'v' }, fmtCurto(i.diretas.total + i.indiretas.total))),
            }))
            : el('div', { class: 'vazio-linha' }, 'Nenhuma venda de indicado no mês.')),
          acc('baixas', 'Baixas do mês', baixas.length || null, baixas.length
            ? baixas.map((b) => linhaBaixa(b, mudou))
            : el('div', { class: 'vazio-linha' }, 'Nenhum recebimento registrado no mês.')),
          acc('avulsos', 'Despesas e receitas avulsas', null, [
            ...lancamentos.filter((l) => l.data.startsWith(ym)).map((l) => linha({
              titulo: l.cliente?.nome || '—',
              sub: `${fmtData(l.data)}${l.descricao ? ` · ${l.descricao}` : ''}`,
              fim: el('div', { class: 'fim' }, el('div', { class: 'v', style: l.tipo === 'despesa' ? 'color:var(--danger)' : 'color:var(--success)' },
                `${l.tipo === 'despesa' ? '−' : '+'}${fmtCurto(l.valor)}`)),
              onclick: () => abrirModalLancamento(l),
            })),
            el('div', { style: 'padding:10px 14px' }, el('button', { class: 'pilula', type: 'button', onclick: () => abrirModalLancamento(null) }, '+ Lançar')),
          ]),
          ignorados.length ? acc('ignorados', 'Marcados como "não é venda"', ignorados.length,
            ignorados.map((m) => linhaIgnorado(m, mudou))) : null)),
        secao('Desde o início', {}, el('div', { class: 'grupo' },
          kv('Investido em lotes', fmtCurto(total.investido)),
          kv('Recebido (líquido)', fmtCurto(total.recebido)),
          kv('A receber', fmtCurto(total.aReceber)),
          kv('Lucro', fmtCurto(total.lucro), corValor(total.lucro)),
          kv('Ticket médio', total.pagos ? fmtCurto(total.recebido / total.pagos) : '—'),
          acc('lotes', 'Lucro por lote', lotes.length || null, lotes.map((l) => kv(
            `${l.referencia || 'Lote'}${l.qtd_disp > 0 ? ' (parcial)' : ''}`, fmtCurto(l.lucro), corValor(Number(l.lucro))))))),
      ]);
    } catch {
      errorState(corpo, () => refresh());
    }
  }
  return refresh;
}

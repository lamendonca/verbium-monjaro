// hoje.js — tela Hoje: o que fazer agora. Cada grupo só aparece se houver
// algo nele: chamar no WhatsApp, mensagens agendadas, entregar, receber,
// conferir o Mercado Pago, divergências, estoque e contagem.

import { list } from './db.js';
import {
  carregarBase, carregarLotes, carregarExtrato, filaDoExtrato, estoqueLivre, estoqueACaminho,
} from './dados.js';
import { listaParaChamar, linhaCliente, atualizarContadorClientes, abrirCliente, importarContatos } from './clientes.js';
import { marcarEntregue, abrirRecebimento, abrirPedido } from './pedidos.js';
import { abrirConferencia, alertasConciliacao } from './conciliacao.js';
import { abrirInventario } from './compras.js';
import { tendenciaMensal, resumoDoMes, listarLancamentos } from './financeiro.js';
import {
  el, renderInto, loadingState, errorState, fmtCurto, fmtData, topo, secao, linha, parar, icone,
  irPara, st, hojeLocal, parseDateLocal, diffDias, mesAtualISO, deslocarMes, nomeMes, MESES,
  abrirFolha, segmentado, fecharFolha,
} from './ui.js';
import { logout } from './auth.js';
import { abrirCampanhas, abrirCampanha, listarCampanhas } from './campanhas.js';

const SEMANA = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const ESTOQUE_BAIXO = 5;
const DIAS_CONTAGEM = 30;

function quandoFollowup(iso) {
  const d = diffDias(parseDateLocal(iso), hojeLocal());
  if (d < 0) return st('bad', `atrasada (${fmtData(iso)})`);
  if (d === 0) return st('warn', 'hoje');
  if (d === 1) return 'amanhã';
  return fmtData(iso);
}

function abrirAjustes() {
  const desenhar = () => {
    const tema = document.documentElement.dataset.theme || 'light';
    abrirFolha({
      titulo: 'Ajustes',
      corpo: [
        el('div', { class: 'campo' }, el('span', {}, 'Tema'),
          segmentado([['light', 'Claro'], ['dark', 'Escuro']], tema, (v) => {
            document.documentElement.dataset.theme = v;
            try { localStorage.setItem('monjaro.theme', v); } catch { /* sem storage */ }
            desenhar();
          }, 'Tema')),
        el('div', { class: 'grupo' },
          linha({ titulo: 'Mensagem em massa', sub: 'Campanha pelo WhatsApp para vários clientes', chevron: true, onclick: abrirCampanhas }),
          linha({ titulo: 'Importar contatos', sub: 'Da agenda do celular ou de um arquivo .vcf/.csv', chevron: true, onclick: () => { fecharFolha(); importarContatos(); } }),
          linha({ titulo: 'Contar estoque', sub: 'Conferir as ampolas que existem de fato', chevron: true, onclick: abrirInventario }),
          linha({ titulo: el('span', { style: 'color:var(--danger)' }, 'Sair'), onclick: () => { logout(); location.reload(); } })),
      ],
    });
  };
  desenhar();
}

export function initHoje(container) {
  const agora = hojeLocal();
  const corpo = el('div', { class: 'pad pilha' });
  renderInto(container, [
    topo('Hoje', `${SEMANA[agora.getDay()]}, ${agora.getDate()} de ${MESES[agora.getMonth()]}`,
      el('button', { class: 'icone-btn', type: 'button', 'aria-label': 'Ajustes', onclick: abrirAjustes }, icone('engrenagem', 24))),
    corpo,
  ]);

  async function refresh() {
    if (!corpo.childElementCount) loadingState(corpo);
    try {
      const [base, lotes, extrato, alertas, mensal, lancamentos, inventarios, campanhas] = await Promise.all([
        carregarBase(), carregarLotes(), carregarExtrato(), alertasConciliacao(), tendenciaMensal(),
        listarLancamentos(), list('inventarios', { order: 'data', ascending: false }),
        listarCampanhas().catch(() => []), // sem a 028 aplicada, o Hoje segue sem o bloco
      ]);
      const emAndamento = campanhas.filter((c) => ['rascunho', 'enviando', 'pausada'].includes(c.status));
      const chamar = listaParaChamar(base);
      atualizarContadorClientes(chamar.length);
      const agendadas = [...base.followups.values()]
        .map((f) => ({ f, c: base.clientes.find((c) => c.id === f.cliente_id) }))
        .filter((x) => x.c).sort((a, b) => a.f.data.localeCompare(b.f.data));
      const entregar = base.pedidos.filter((p) => p.entrega !== 'entregue').sort((a, b) => a.data.localeCompare(b.data));
      const receber = base.pedidos.filter((p) => p.saldo > 0).sort((a, b) => a.data.localeCompare(b.data));
      const fila = filaDoExtrato(extrato);
      const livre = estoqueLivre(lotes);
      const caminho = estoqueACaminho(lotes);
      const ultimaContagem = inventarios[0];
      const diasContagem = ultimaContagem ? diffDias(hojeLocal(), parseDateLocal(ultimaContagem.data)) : null;

      // lucro do mês; no começo do mês, sem venda paga ainda, mostra o anterior
      let ym = mesAtualISO();
      let r = resumoDoMes(mensal, lancamentos, ym);
      if (!r.pedidos_pagos && !r.avulsos) { ym = deslocarMes(ym, -1); r = resumoDoMes(mensal, lancamentos, ym); }
      const ant = resumoDoMes(mensal, lancamentos, deslocarMes(ym, -1));
      const variacao = ant.lucro ? (r.lucro - ant.lucro) / Math.abs(ant.lucro) : null;

      const secoes = [
        chamar.length ? secao('Chamar no WhatsApp', {
          conta: chamar.length,
          mais: chamar.length > 4 ? { rotulo: 'Ver todos', onClick: () => irPara('clientes', { filtro: 'chamar' }) } : null,
        }, el('div', { class: 'grupo' }, chamar.slice(0, 4).map((x) => linhaCliente(x, base, { comWhatsApp: true })))) : null,
        agendadas.length ? secao('Mensagens agendadas', { conta: agendadas.length },
          el('div', { class: 'grupo' }, agendadas.slice(0, 5).map(({ f, c }) => linha({
            ponto: 'ok', titulo: c.nome, sub: ['envio automático ', quandoFollowup(f.data)], chevron: true,
            onclick: () => abrirCliente(c.id),
          })))) : null,
        entregar.length ? secao('Entregar', { conta: entregar.length },
          el('div', { class: 'grupo' }, entregar.map((p) => linha({
            titulo: p.cliente?.nome || '—',
            sub: `${p.qtd} un · ${fmtData(p.data)} · ${p.pagamento === 'pago' || p.pagamento === 'bonificado' ? 'já pagou' : 'não pagou'}`,
            acao: el('button', { class: 'pilula', type: 'button', onclick: parar(() => marcarEntregue(p)) }, 'Entreguei'),
            onclick: () => abrirPedido(p.id),
          })))) : null,
        receber.length ? secao('Receber', { conta: receber.length },
          el('div', { class: 'grupo' }, receber.map((p) => linha({
            titulo: p.cliente?.nome || '—',
            sub: [st('bad', `falta ${fmtCurto(p.saldo)}`), p.recebido_bruto > 0 ? ` · pagou ${fmtCurto(p.recebido_bruto)}` : ` · venda de ${fmtData(p.data)}`],
            acao: el('button', { class: 'pilula', type: 'button', onclick: parar(() => abrirRecebimento(p)) }, 'Recebi'),
            onclick: () => abrirPedido(p.id),
          })))) : null,
        fila.length ? secao('Conferir Mercado Pago', {},
          el('div', { class: 'grupo' }, linha({
            titulo: `${fila.length} pagamento(s) sem venda`,
            sub: `${fmtCurto(fila.reduce((s, m) => s + Number(m.a_conciliar), 0))} · um por vez, leva poucos minutos`,
            acao: el('span', { class: 'wa roxo', 'aria-hidden': 'true' }, icone('cartao')),
            chevron: true,
            onclick: abrirConferencia,
          }))) : null,
        emAndamento.length ? secao('Mensagem em massa', {},
          el('div', { class: 'grupo' }, emAndamento.map((c) => {
            const ativas = c.mensagens.filter((m) => m.is_active);
            const enviadas = ativas.filter((m) => m.status === 'enviada').length;
            const sub = {
              rascunho: st('muted', 'rascunho: revise e aprove'),
              enviando: st('ok', `enviando · ${enviadas} de ${ativas.length}`),
              pausada: st('warn', `pausada · ${enviadas} de ${ativas.length}`),
            }[c.status];
            return linha({ titulo: c.nome, sub, chevron: true, onclick: () => abrirCampanha(c.id) });
          }))) : null,
        alertas.length ? el('button', { class: 'aviso erro', type: 'button', style: 'text-align:left;width:100%', onclick: () => irPara('dinheiro') },
          icone('alerta'), el('div', { class: 'principal' },
            el('div', { class: 't' }, `${alertas.length} divergência(s) no financeiro`),
            el('div', { class: 's' }, 'Toque para ver em Dinheiro.'))) : null,
        livre <= ESTOQUE_BAIXO ? el('button', { class: 'aviso', type: 'button', style: 'text-align:left;width:100%', onclick: () => irPara('estoque') },
          icone('caixa'), el('div', { class: 'principal' },
            el('div', { class: 't' }, `${livre} ampola(s) livre(s)`),
            el('div', { class: 's' }, caminho ? `${caminho} a caminho.` : 'Hora de pensar no próximo lote (mínimo 20).'))) : null,
        !ultimaContagem || diasContagem > DIAS_CONTAGEM ? el('button', { class: 'aviso', type: 'button', style: 'text-align:left;width:100%', onclick: abrirInventario },
          icone('contar'), el('div', { class: 'principal' },
            el('div', { class: 't' }, 'Contar o estoque'),
            el('div', { class: 's' }, ultimaContagem ? `Última contagem há ${diasContagem} dias.` : 'Nunca foi contado. Some as suas ampolas e as da Maysa.'))) : null,
      ].filter(Boolean);

      renderInto(corpo, [
        el('button', { class: 'grupo destaque', type: 'button', onclick: () => irPara('dinheiro') },
          el('span', { class: 'k' }, `Lucro de ${nomeMes(ym)}`),
          el('span', { class: 'grande', style: r.lucro < 0 ? 'color:var(--danger)' : null }, fmtCurto(r.lucro)),
          variacao != null ? el('span', { class: `delta ${variacao >= 0 ? 'up' : 'down'}` },
            `${variacao >= 0 ? '▲' : '▼'} ${Math.abs(Math.round(variacao * 100))}% vs ${nomeMes(deslocarMes(ym, -1))}`) : null),
        ...(secoes.length ? secoes : [el('div', { class: 'grupo' }, el('div', { class: 'vazio-linha' }, 'Tudo em dia por hoje.'))]),
      ]);
    } catch {
      errorState(corpo, () => refresh());
    }
  }
  return refresh;
}

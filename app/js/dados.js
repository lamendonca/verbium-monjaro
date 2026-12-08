// dados.js — leituras compartilhadas pelas telas (tudo via db.js).
// Pedido "completo" = linha de pedidos (cliente, lote, entrega, dose) +
// colunas de v_pedido_financeiro (saldo, sem comprovante, receita, custo):
// a mesma regra de receita do lote, do mês e do consolidado (§4/§9).

import { db, list, listView } from './db.js';

function unwrap({ data, error }) {
  if (error) throw new Error(error.message);
  return data;
}

export const carregarClientes = () =>
  list('clientes', { order: 'nome', select: '*, indicador:indicado_por(nome)' });

export async function carregarRecompra() {
  const rows = await listView('v_cliente_recompra');
  return new Map(rows.map((r) => [r.cliente_id, r]));
}

export async function carregarPedidos() {
  const [pedidos, fin] = await Promise.all([
    db.from('pedidos')
      .select('*, cliente:cliente_id(nome, generico), lote:compra_id(referencia, data)')
      .eq('is_active', true)
      .order('data', { ascending: false })
      .order('created_at', { ascending: false })
      .then(unwrap),
    listView('v_pedido_financeiro'),
  ]);
  const porId = new Map(fin.map((f) => [f.pedido_id, f]));
  return pedidos.map((p) => {
    const f = porId.get(p.id) || {};
    return {
      ...p,
      recebido_bruto: Number(f.recebido_bruto || 0),
      taxa: Number(f.taxa || 0),
      saldo: Number(f.saldo || 0),
      sem_comprovante: Number(f.sem_comprovante || 0),
      receita: Number(f.receita || 0),
      custo: Number(f.custo || 0),
    };
  });
}

export const carregarLotes = () => list('compras', { order: 'data', ascending: false });

export async function carregarFollowups() {
  const data = unwrap(await db.from('followups')
    .select('*').eq('is_active', true).is('enviado_em', null).order('data'));
  return new Map(data.map((f) => [f.cliente_id, f]));
}

// Envios avulsos (botão do WhatsApp, sql/029) dos últimos 3 dias: o mais
// recente por cliente. Recusado pela Evolution (falhou/incerta, sql/030)
// não conta — o cliente não recebeu e continua no "Chamar".
export async function carregarEnviadas() {
  const desde = new Date(Date.now() - 3 * 86400000).toISOString();
  const data = unwrap(await db.from('followups')
    .select('cliente_id, data, enviado_em').eq('is_active', true).eq('avulso', true)
    .or('status_envio.is.null,status_envio.eq.enviada')
    .gte('enviado_em', desde).order('enviado_em', { ascending: false }));
  const porCliente = new Map();
  for (const f of data) if (!porCliente.has(f.cliente_id)) porCliente.set(f.cliente_id, f);
  return porCliente;
}

export async function carregarExtrato() {
  return unwrap(await db.from('v_mp_extrato')
    .select('*').eq('status', 'approved').order('data', { ascending: false }));
}
export const filaDoExtrato = (extrato) =>
  extrato.filter((m) => !m.ignorado && Number(m.a_conciliar) > 0.005);

// Quanto do pedido ainda não foi casado com dinheiro (falta receber ou
// "pago" sem comprovante).
export const emAberto = (p) => (p.pagamento === 'bonificado' ? 0 : Number(p.saldo) + Number(p.sem_comprovante));

// Estoque livre = lotes que já chegaram. Lote a caminho não é vendável.
export const lotesComEstoque = (lotes) => lotes
  .filter((l) => !l.a_caminho && l.qtd_disp > 0)
  .sort((a, b) => a.data.localeCompare(b.data)); // o mais antigo sai primeiro
export const estoqueLivre = (lotes) => lotes.filter((l) => !l.a_caminho).reduce((s, l) => s + l.qtd_disp, 0);
export const estoqueACaminho = (lotes) => lotes.filter((l) => l.a_caminho).reduce((s, l) => s + l.qtd, 0);

export async function carregarBase() {
  const [clientes, recompra, pedidos, followups, enviadas] = await Promise.all([
    carregarClientes(), carregarRecompra(), carregarPedidos(), carregarFollowups(),
    carregarEnviadas().catch(() => new Map()), // sem a 029 aplicada, segue sem a pausa
  ]);
  // pedidos vem do mais recente — o 1º de cada cliente é o último.
  const ultimoPedido = new Map();
  for (const p of pedidos) if (!ultimoPedido.has(p.cliente_id)) ultimoPedido.set(p.cliente_id, p);
  return { clientes, recompra, pedidos, followups, enviadas, ultimoPedido };
}

// followups.js — mensagens ao cliente pela Evolution (business-rules.md §5/§6):
// agendada (pg_cron às 9h), enviada na hora pelo botão do WhatsApp (sql/029)
// e reescrita por IA. O modal de agendamento vive no index.html; quem fala
// com a Evolution é sempre o banco, nunca o app.

import { db, insert } from './db.js';
import {
  el, hojeLocal, isoLocal, openModal, closeModal, toast, submitOnce, abrirFolha, fecharFolha,
  botaoAsync, mudou,
} from './ui.js';

export const mensagemPadrao = (nome) => `Oi ${nome}! Passando pra ver se você já vai querer repor o Mounjaro. 😊`;

export async function followupsPendentes() {
  const { data, error } = await db.from('followups')
    .select('*').eq('is_active', true).is('enviado_em', null).order('data');
  if (error) throw new Error(error.message);
  return data;
}

// Cancela follow-ups agendados e ainda não enviados do cliente — sem isso o
// pg_cron mandaria mensagem a quem já comprou ou recusou.
export async function cancelarFollowupsPendentes(clienteId) {
  const { error } = await db.from('followups')
    .update({ is_active: false })
    .eq('cliente_id', clienteId).eq('is_active', true).is('enviado_em', null);
  if (error) throw new Error(error.message);
}

async function agendarFollowup(clienteId, data, mensagem) {
  await cancelarFollowupsPendentes(clienteId); // um pendente por cliente
  return insert('followups', { cliente_id: clienteId, data, mensagem });
}

// Amanhã é o default: dá a folga de 1 dia entre agendar e o cron das 9h.
function amanhaISO() {
  const d = hojeLocal();
  d.setDate(d.getDate() + 1);
  return isoLocal(d);
}

let aoSalvar = null;
let clienteAtual = null; // pro "reescrever com IA" saber o nome

export function abrirModalFollowup(cliente, onSave) {
  document.getElementById('followup-cliente').value = cliente.id;
  document.getElementById('followup-data').value = amanhaISO();
  document.getElementById('followup-mensagem').value = mensagemPadrao(cliente.nome);
  aoSalvar = onSave || null;
  clienteAtual = cliente;
  openModal('modal-followup');
}

const pausa = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// anon tem statement_timeout=3s — a função não pode esperar a LLM. São duas
// chamadas curtas: inicia (retorna na hora) e o client consulta a cada 1s.
async function reescreverTexto(rascunho, nome) {
  const { data: reqId, error: erroInicio } = await db.rpc('iniciar_reescrita_ia', {
    p_rascunho: rascunho, p_cliente_nome: nome || '',
  });
  if (erroInicio) throw new Error(erroInicio.message);
  for (let tentativa = 0; tentativa < 20; tentativa++) {
    await pausa(1000);
    const { data, error } = await db.rpc('checar_resposta_ia', { p_request_id: reqId });
    if (error) throw new Error(error.message);
    if (data != null) return data;
  }
  throw new Error('ia_timeout');
}

function avisarErroIA(err) {
  const msgs = {
    ia_nao_configurada: 'IA ainda não configurada (monjaro.config: ai_chat_url/ai_chat_token/ai_model).',
    ia_sem_rascunho: 'Escreve um rascunho antes de reescrever.',
    ia_timeout: 'A IA demorou demais pra responder. Tenta de novo.',
  };
  toast(msgs[err.message] || (err.message?.startsWith('ia_erro_http')
    ? 'A API de IA respondeu com erro. Tenta de novo.'
    : 'Não consegui gerar com a IA. Tenta de novo.'));
}

async function reescreverComIA() {
  const campo = document.getElementById('followup-mensagem');
  const rascunho = campo.value.trim();
  if (!rascunho) return;
  const btn = document.getElementById('btn-ia-followup');
  const rotuloOriginal = btn.textContent;
  btn.disabled = true;
  btn.textContent = '✨ Gerando...';
  try {
    campo.value = await reescreverTexto(rascunho, clienteAtual?.nome);
  } catch (err) {
    avisarErroIA(err);
  } finally {
    btn.disabled = false;
    btn.textContent = rotuloOriginal;
  }
}

// ---- Envio na hora pelo botão do WhatsApp (sql/029) ----
// O operador sempre vê e confirma o texto antes de sair. O banco resolve o
// número pelo cadastro e manda pela Evolution; aqui só esperamos a resposta.
const ERROS_ENVIO = {
  mensagem_vazia: 'Escreve a mensagem antes de enviar.',
  mensagem_longa: 'Mensagem longa demais (máx. 1500 caracteres).',
  cliente_invalido: 'Cliente não encontrado.',
  numero_invalido: 'WhatsApp do cadastro inválido. Corrija o número ou abra o WhatsApp.',
  envio_repetido: 'Acabou de enviar para este cliente. Espere um minuto.',
  teto_do_dia: 'Limite de envios avulsos de hoje atingido.',
  evolution_nao_configurada: 'Evolution não configurada no banco.',
};

async function esperarEnvio(id) {
  for (let tentativa = 0; tentativa < 8; tentativa++) {
    await pausa(1000);
    const { data, error } = await db.rpc('status_whatsapp', { p_id: id });
    if (error) throw new Error(error.message);
    if (data !== 'aguardando') return data;
  }
  return 'aguardando';
}

export function abrirEnvioWhatsApp(cliente, { link, voltar } = {}) {
  let texto = mensagemPadrao(cliente.nome);
  const campo = el('textarea', {
    class: 'entrada', rows: '6', maxlength: '1500', 'aria-label': 'Mensagem',
    oninput: (e) => { texto = e.target.value; },
  }, texto);

  const ia = botaoAsync({ class: 'pilula' }, '✨ Reescrever com IA', async () => {
    if (!texto.trim()) return;
    try {
      texto = await reescreverTexto(texto.trim(), cliente.nome);
      campo.value = texto;
    } catch (err) {
      avisarErroIA(err);
    }
  });

  const enviar = botaoAsync({ class: 'btn btn-primary' }, 'Enviar pelo WhatsApp', async () => {
    const mensagem = texto.trim();
    if (!mensagem) return toast(ERROS_ENVIO.mensagem_vazia);
    const { data: id, error } = await db.rpc('enviar_whatsapp_agora', { p_cliente_id: cliente.id, p_mensagem: mensagem });
    if (error) return toast(ERROS_ENVIO[error.message] || 'Não consegui enviar. Tenta de novo.');
    // daqui em diante a mensagem já saiu do banco: nunca reenviar sozinho
    mudou();
    if (voltar) voltar(); else fecharFolha();
    let status;
    try { status = await esperarEnvio(id); } catch { status = 'aguardando'; }
    if (status === 'enviada') toast(`Mensagem enviada para ${cliente.nome}.`);
    else if (status === 'aguardando') toast('Mensagem a caminho; a Evolution ainda não confirmou.', { duracao: 5000 });
    else toast(`A Evolution não entregou (${status.replace('falhou_', '')}). Confira a instância antes de tentar de novo.`, { duracao: 7000 });
  });

  abrirFolha({
    titulo: 'WhatsApp',
    voltar,
    corpo: [
      el('div', { class: 'kv' }, el('span', { class: 'k' }, 'Para'), el('span', {}, `${cliente.nome} · `, el('span', { class: 'num' }, cliente.contato || '—'))),
      el('label', { class: 'campo' }, el('span', {}, 'Mensagem'), campo),
      el('div', { style: 'display:flex;gap:8px;justify-content:space-between;flex-wrap:wrap' },
        ia,
        link ? el('button', { class: 'pilula', type: 'button', onclick: () => window.open(link, '_blank') }, 'Abrir conversa') : null),
      el('div', { class: 'dica' }, 'Sai na hora pelo seu WhatsApp (Evolution). Depois de enviada, o cliente sai do "Chamar" por 3 dias.'),
    ],
    rodape: [enviar],
  });
}

export function initFollowups() {
  document.getElementById('btn-ia-followup').addEventListener('click', reescreverComIA);
  submitOnce(document.getElementById('form-followup'), async () => {
    try {
      await agendarFollowup(
        document.getElementById('followup-cliente').value,
        document.getElementById('followup-data').value,
        document.getElementById('followup-mensagem').value.trim(),
      );
      closeModal('modal-followup');
      toast('Mensagem agendada.');
      const cb = aoSalvar;
      aoSalvar = null;
      cb?.();
    } catch {
      toast('Não consegui agendar. Tenta de novo.');
    }
  });
}

// followups.js — mensagem automática agendada (Evolution + pg_cron,
// business-rules.md §6) e reescrita por IA. O modal de agendamento vive no
// index.html; o envio é do banco (pg_cron às 9h), nunca do app.

import { db, insert } from './db.js';
import { hojeLocal, isoLocal, openModal, closeModal, toast, submitOnce } from './ui.js';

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
  document.getElementById('followup-mensagem').value =
    `Oi ${cliente.nome}! Passando pra ver se você já vai querer repor o Mounjaro. 😊`;
  aoSalvar = onSave || null;
  clienteAtual = cliente;
  openModal('modal-followup');
}

const pausa = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// anon tem statement_timeout=3s — a função não pode esperar a LLM. São duas
// chamadas curtas: inicia (retorna na hora) e o client consulta a cada 1s.
async function reescreverComIA() {
  const campo = document.getElementById('followup-mensagem');
  const rascunho = campo.value.trim();
  if (!rascunho) return;
  const btn = document.getElementById('btn-ia-followup');
  const rotuloOriginal = btn.textContent;
  btn.disabled = true;
  btn.textContent = '✨ Gerando...';
  try {
    const { data: reqId, error: erroInicio } = await db.rpc('iniciar_reescrita_ia', {
      p_rascunho: rascunho, p_cliente_nome: clienteAtual?.nome || '',
    });
    if (erroInicio) throw new Error(erroInicio.message);
    let texto = null;
    for (let tentativa = 0; tentativa < 20 && texto == null; tentativa++) {
      await pausa(1000);
      const { data, error } = await db.rpc('checar_resposta_ia', { p_request_id: reqId });
      if (error) throw new Error(error.message);
      texto = data;
    }
    if (texto == null) throw new Error('ia_timeout');
    campo.value = texto;
  } catch (err) {
    const msgs = {
      ia_nao_configurada: 'IA ainda não configurada (monjaro.config: ai_chat_url/ai_chat_token/ai_model).',
      ia_sem_rascunho: 'Escreve um rascunho antes de reescrever.',
      ia_timeout: 'A IA demorou demais pra responder. Tenta de novo.',
    };
    toast(msgs[err.message] || (err.message?.startsWith('ia_erro_http')
      ? 'A API de IA respondeu com erro. Tenta de novo.'
      : 'Não consegui gerar com a IA. Tenta de novo.'));
  } finally {
    btn.disabled = false;
    btn.textContent = rotuloOriginal;
  }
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

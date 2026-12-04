# Spec: botão do WhatsApp envia pela Evolution

## Pedido

O botão do WhatsApp da tela inicial, em vez de abrir o link do WhatsApp, deve mandar a mensagem direto pela Evolution, em background.

## Decisões do Lucas

- **Confirmação**: abre uma folha com o texto pronto e editável (com "✨ Reescrever com IA"); só sai ao tocar "Enviar pelo WhatsApp".
- **Escopo**: em todo lugar — Hoje, lista de Clientes e ficha do cliente.
- **Depois do envio**: o cliente sai do "Chamar" por 3 dias ("mensagem enviada em dd/mm"); se não comprar, volta.

## Solução

### Banco — `sql/029_whatsapp_agora.sql`

- `followups.avulso` (bool): envio na hora fica no histórico de `followups`, já com `enviado_em`, para o cron das 9h não reenviar.
- `enviar_whatsapp_agora(cliente_id, mensagem)` (SECURITY DEFINER, anon): número sempre do cadastro (cliente ativo, não genérico, padrão BR); texto ≤ 1500; 1 envio por cliente por minuto; teto de 60 avulsos/dia; envia via `pg_net` para `/message/sendText/<instância>`.
- `status_whatsapp(id)`: `aguardando` / `enviada` / `falhou_<código>` a partir de `net._http_response`.
- Grants de `followups` por coluna (sem `avulso`) e trigger `proteger_followup_avulso`: o anon não marca nem altera linha avulsa (base do teto).

### App

- `followups.js`: `mensagemPadrao()`, reescrita por IA reaproveitada, `abrirEnvioWhatsApp()` (folha; espera até ~8s pela confirmação da Evolution e avisa o resultado; nunca reenvia sozinho).
- `clientes.js`: `botaoWhatsApp()` abre a folha (na ficha, com "voltar" para a ficha); `situacaoCliente()` ganha a regra dos 3 dias.
- `dados.js`: `carregarEnviadas()` (avulsos dos últimos 3 dias) em `carregarBase()`.
- A folha mantém "Abrir conversa" (wa.me) para conversar ou quando a Evolution falhar.

## Fora do escopo

- Follow-up agendado e campanha não mudaram.
- Envio automático continua só no cron (agendado) e na campanha aprovada; o botão sempre passa pela folha.

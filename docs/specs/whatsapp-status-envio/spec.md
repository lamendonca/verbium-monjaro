# Spec: só envio confirmado tira o cliente do "Chamar"

## Problema

Com a instância da Evolution desconectada, o envio para o Sergio voltou `500 Connection Closed`, mas o cliente saiu do "Chamar" por 3 dias como se tivesse recebido. A tela não sabia o resultado do envio.

## Solução

- Migration `030`: `followups.status_envio` (`NULL` aguardando · `enviada` · `falhou` · `incerta`) e `erro_envio`.
  - `resolver_envio_avulso(id)` lê a resposta do `pg_net` e grava o resultado; sem resposta em 10 min vira `incerta` (o pg_net descarta respostas antigas).
  - `status_whatsapp(id)` passa a usar a função acima (mesmo contrato para o app).
  - Job `monjaro_whatsapp_status` (a cada minuto) resolve os envios cujo app fechou antes da resposta.
  - Envios já feitos resolvidos na própria migration.
- `app/js/dados.js`: `carregarEnviadas()` só conta `status_envio` nulo (aguardando) ou `enviada`.

## Validação

- Banco: Sergio → `falhou / 500: Connection Closed`; Osmar → `enviada`; job agendado.
- Como `anon` (transação revertida): `status_whatsapp` devolve `falhou_500` e `enviada`; anon não grava `status_envio` nem chama o resolvedor; lê a coluna normalmente.
- API REST com a chave anon e o filtro novo: só o Osmar conta para a pausa.
- Revisão de segurança (guidance, diff pequeno): o anon só consegue fazer o banco gravar o resultado real do pg_net para um envio avulso existente; nada novo é exposto (`erro_envio` não sai pela RPC; `content` da Evolution não é guardado).

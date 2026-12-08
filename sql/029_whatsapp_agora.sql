-- =====================================================================
-- 029 — botão do WhatsApp envia pela Evolution, na hora.
--
-- Antes o botão só abria o wa.me com a mensagem pronta. Agora o app abre
-- uma folha com o texto (editável), o operador confere e toca "Enviar":
-- o banco manda pela Evolution (pg_net) e registra o envio em `followups`
-- (data = hoje, enviado_em já preenchido) — assim o envio fica no
-- histórico, o enviar_followups() das 9h não reenvia e a tela sabe que o
-- cliente foi chamado (some do "Chamar" por 3 dias).
--
-- Fronteira (ADR-011): a chave anon é pública. Para limitar o estrago de
-- um uso indevido, igual à campanha (028):
--   * o número vem do cadastro do cliente ativo, nunca do anon;
--   * texto limitado a 1500 caracteres;
--   * no máximo 1 envio por cliente por minuto (toque duplo) e um teto
--     diário de envios avulsos — contados em linhas que o anon não marca
--     nem altera (grant por coluna + trigger).
--   * Não muda o que o anon já podia antes (agendar follow-up para hoje,
--     campanha): só antecipa o envio, com teto.
-- Idempotente.
-- =====================================================================

ALTER TABLE monjaro.followups ADD COLUMN IF NOT EXISTS avulso BOOLEAN NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION monjaro.enviar_whatsapp_agora(p_cliente_id UUID, p_mensagem TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro, net
AS $$
DECLARE
  teto_dia CONSTANT INT := 60;
  hoje_br  DATE := (NOW() AT TIME ZONE 'America/Sao_Paulo')::date;
  cli      monjaro.clientes;
  v_texto  TEXT := trim(coalesce(p_mensagem, ''));
  v_numero TEXT;
  cfg_url  TEXT;
  cfg_inst TEXT;
  cfg_key  TEXT;
  req      BIGINT;
  v_id     UUID;
BEGIN
  IF length(v_texto) = 0 THEN RAISE EXCEPTION 'mensagem_vazia'; END IF;
  IF length(v_texto) > 1500 THEN RAISE EXCEPTION 'mensagem_longa'; END IF;

  -- trava a linha do cliente: dois toques simultâneos esperam um pelo outro
  SELECT * INTO cli FROM monjaro.clientes WHERE id = p_cliente_id AND is_active FOR UPDATE;
  IF NOT FOUND OR cli.generico THEN RAISE EXCEPTION 'cliente_invalido'; END IF;

  v_numero := regexp_replace(coalesce(cli.contato, ''), '\D', '', 'g');
  IF length(v_numero) BETWEEN 10 AND 11 THEN
    v_numero := '55' || v_numero;  -- sem DDI → Brasil (mesma regra da campanha)
  END IF;
  IF v_numero !~ '^55[1-9][0-9]9?[0-9]{8}$' THEN RAISE EXCEPTION 'numero_invalido'; END IF;

  -- serializa contagem + INSERT: chamadas paralelas veriam a mesma contagem
  PERFORM pg_advisory_xact_lock(hashtext('monjaro.enviar_whatsapp_agora'));
  IF EXISTS (SELECT 1 FROM monjaro.followups
              WHERE cliente_id = p_cliente_id AND avulso AND enviado_em > NOW() - INTERVAL '1 minute') THEN
    RAISE EXCEPTION 'envio_repetido';
  END IF;
  IF (SELECT count(*) FROM monjaro.followups
       WHERE avulso AND (enviado_em AT TIME ZONE 'America/Sao_Paulo')::date = hoje_br) >= teto_dia THEN
    RAISE EXCEPTION 'teto_do_dia';
  END IF;

  SELECT valor INTO cfg_url  FROM monjaro.config WHERE chave = 'evolution_url';
  SELECT valor INTO cfg_inst FROM monjaro.config WHERE chave = 'evolution_instance';
  SELECT valor INTO cfg_key  FROM monjaro.config WHERE chave = 'evolution_apikey';
  IF cfg_url IS NULL OR cfg_inst IS NULL OR cfg_key IS NULL THEN RAISE EXCEPTION 'evolution_nao_configurada'; END IF;

  SELECT net.http_post(
    url     := cfg_url || '/message/sendText/' || cfg_inst,
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', cfg_key),
    body    := jsonb_build_object('number', v_numero, 'text', v_texto),
    timeout_milliseconds := 30000
  ) INTO req;

  INSERT INTO monjaro.followups (cliente_id, data, mensagem, enviado_em, request_id, avulso)
  VALUES (p_cliente_id, hoje_br, v_texto, NOW(), req, true)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- Resposta da Evolution para um envio avulso: 'aguardando' enquanto o
-- pg_net não respondeu; 'enviada' (2xx); 'falhou_<código>' caso contrário.
CREATE OR REPLACE FUNCTION monjaro.status_whatsapp(p_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro, net
AS $$
DECLARE
  req  BIGINT;
  resp RECORD;
BEGIN
  SELECT request_id INTO req FROM monjaro.followups WHERE id = p_id AND avulso;
  IF req IS NULL THEN RAISE EXCEPTION 'envio_desconhecido'; END IF;
  SELECT status_code, timed_out, error_msg INTO resp FROM net._http_response WHERE id = req;
  IF NOT FOUND THEN RETURN 'aguardando'; END IF;
  IF resp.status_code BETWEEN 200 AND 299 THEN RETURN 'enviada'; END IF;
  RETURN 'falhou_' || coalesce(resp.status_code::text, CASE WHEN resp.timed_out THEN 'timeout' ELSE 'rede' END);
END;
$$;

-- avulso só é marcado pelas funções acima: o grant de tabela inteira daria
-- ao anon como forjar o teto/limite; troca por grant nas demais colunas.
-- DELETE físico nunca é usado pelo app (soft delete) e apagaria as linhas
-- avulsas que sustentam o teto. A 003 não cobriu followups (criada na 007).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON monjaro.followups FROM anon, authenticated;
GRANT INSERT (id, cliente_id, data, mensagem, enviado_em, request_id, is_active, created_at, updated_at),
      UPDATE (id, cliente_id, data, mensagem, enviado_em, request_id, is_active, created_at, updated_at)
  ON monjaro.followups TO anon, authenticated;

-- Linha avulsa é registro do que já saiu e base do teto/limite: o anon não
-- pode reescrever enviado_em/created_at (zeraria o teto) nem request_id.
CREATE OR REPLACE FUNCTION monjaro.proteger_followup_avulso()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, monjaro
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') AND OLD.avulso THEN
    RAISE EXCEPTION 'envio_avulso_imutavel';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_followups_avulso ON monjaro.followups;
CREATE TRIGGER trg_followups_avulso BEFORE UPDATE ON monjaro.followups
  FOR EACH ROW EXECUTE FUNCTION monjaro.proteger_followup_avulso();
REVOKE EXECUTE ON FUNCTION monjaro.proteger_followup_avulso() FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION monjaro.enviar_whatsapp_agora(UUID, TEXT) FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION monjaro.status_whatsapp(UUID) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION monjaro.enviar_whatsapp_agora(UUID, TEXT) TO anon;
GRANT EXECUTE ON FUNCTION monjaro.status_whatsapp(UUID) TO anon;

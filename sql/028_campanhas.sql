-- =====================================================================
-- 028 — campanhas de WhatsApp pela tela (mensagem em massa).
--
-- Fluxo: o operador monta a campanha (texto base + público), a IA gera uma
-- variação por cliente, ele lê/edita e APROVA. A aprovação põe as
-- mensagens na fila e o pg_cron envia pela Evolution, uma por vez, com
-- intervalo irregular, só das 9h às 20h e com teto diário.
--
-- Fronteira (decisão do operador, ADR-011): a chave anon é pública e já
-- agenda follow-up; aqui ela também monta e aprova campanha. Para limitar
-- o estrago de um uso indevido:
--   * o anon só grava colunas de rascunho (nome, base, mensagem) e só
--     enquanto a campanha é rascunho — status muda só pelas funções abaixo;
--   * o número vem do cadastro do cliente ativo (não do anon) e é
--     validado/deduplicado na aprovação;
--   * uma campanha enviando por vez, teto diário, janela de horário,
--     pausa/cancelamento a qualquer momento.
-- Idempotente.
-- =====================================================================

CREATE TABLE IF NOT EXISTS monjaro.campanhas (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  nome          TEXT NOT NULL,
  base          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'rascunho',
  aprovada_em   TIMESTAMPTZ,
  concluida_em  TIMESTAMPTZ,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT campanhas_status_check CHECK (status IN ('rascunho', 'enviando', 'pausada', 'concluida', 'cancelada'))
);

CREATE TABLE IF NOT EXISTS monjaro.campanha_mensagens (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campanha_id  UUID NOT NULL REFERENCES monjaro.campanhas(id),
  cliente_id   UUID NOT NULL REFERENCES monjaro.clientes(id),
  mensagem     TEXT,
  numero       TEXT,                      -- gravado na aprovação, a partir do cadastro
  status       TEXT NOT NULL DEFAULT 'rascunho',
  request_id   BIGINT,                    -- pg_net
  enviado_em   TIMESTAMPTZ,
  erro         TEXT,
  is_active    BOOLEAN NOT NULL DEFAULT true,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT campanha_mensagens_status_check
    CHECK (status IN ('rascunho', 'na_fila', 'enviando', 'enviada', 'falhou', 'incerta', 'cancelada')),
  CONSTRAINT campanha_mensagens_tamanho CHECK (mensagem IS NULL OR length(mensagem) <= 1500),
  CONSTRAINT campanha_mensagens_unica UNIQUE (campanha_id, cliente_id)
);

CREATE INDEX IF NOT EXISTS ix_campanha_mensagens_fila ON monjaro.campanha_mensagens(campanha_id, status);

DROP TRIGGER IF EXISTS trg_campanhas_updated ON monjaro.campanhas;
CREATE TRIGGER trg_campanhas_updated BEFORE UPDATE ON monjaro.campanhas
  FOR EACH ROW EXECUTE FUNCTION monjaro.set_updated_at();
DROP TRIGGER IF EXISTS trg_campanha_mensagens_updated ON monjaro.campanha_mensagens;
CREATE TRIGGER trg_campanha_mensagens_updated BEFORE UPDATE ON monjaro.campanha_mensagens
  FOR EACH ROW EXECUTE FUNCTION monjaro.set_updated_at();

-- ---- Rascunho só se edita enquanto é rascunho (para o app) ----
-- As funções SECURITY DEFINER rodam como dono e passam direto.
CREATE OR REPLACE FUNCTION monjaro.proteger_campanha()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = pg_catalog, monjaro
AS $$
DECLARE
  st TEXT;
BEGIN
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME = 'campanhas' THEN
    IF TG_OP = 'UPDATE' AND OLD.status <> 'rascunho' THEN
      RAISE EXCEPTION 'campanha_fora_de_rascunho';
    END IF;
    RETURN NEW;
  END IF;
  SELECT status INTO st FROM monjaro.campanhas WHERE id = NEW.campanha_id;
  IF st IS DISTINCT FROM 'rascunho' THEN
    RAISE EXCEPTION 'campanha_fora_de_rascunho';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.campanha_id <> OLD.campanha_id OR NEW.cliente_id <> OLD.cliente_id) THEN
    RAISE EXCEPTION 'campanha_fora_de_rascunho';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_campanhas_proteger ON monjaro.campanhas;
CREATE TRIGGER trg_campanhas_proteger BEFORE UPDATE ON monjaro.campanhas
  FOR EACH ROW EXECUTE FUNCTION monjaro.proteger_campanha();
DROP TRIGGER IF EXISTS trg_campanha_mensagens_proteger ON monjaro.campanha_mensagens;
CREATE TRIGGER trg_campanha_mensagens_proteger BEFORE INSERT OR UPDATE ON monjaro.campanha_mensagens
  FOR EACH ROW EXECUTE FUNCTION monjaro.proteger_campanha();

-- ---- Aprovação: confere a contagem, resolve número, põe na fila ----
CREATE OR REPLACE FUNCTION monjaro.aprovar_campanha(p_id UUID, p_total INT)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro
AS $$
DECLARE
  camp     monjaro.campanhas;
  m        RECORD;
  v_numero TEXT;
  prontas  INT;
  na_fila  INT := 0;
BEGIN
  SELECT * INTO camp FROM monjaro.campanhas WHERE id = p_id AND is_active FOR UPDATE;
  IF NOT FOUND OR camp.status <> 'rascunho' THEN
    RAISE EXCEPTION 'campanha_indisponivel';
  END IF;
  IF EXISTS (SELECT 1 FROM monjaro.campanhas WHERE status = 'enviando' AND is_active AND id <> p_id) THEN
    RAISE EXCEPTION 'outra_campanha_enviando';
  END IF;
  SELECT count(*) INTO prontas FROM monjaro.campanha_mensagens
   WHERE campanha_id = p_id AND is_active AND length(trim(coalesce(mensagem, ''))) > 0;
  -- a contagem digitada pelo operador tem que bater com o que ele leu
  IF prontas = 0 OR prontas <> p_total THEN
    RAISE EXCEPTION 'contagem_nao_confere';
  END IF;
  IF EXISTS (SELECT 1 FROM monjaro.campanha_mensagens
              WHERE campanha_id = p_id AND is_active AND length(trim(coalesce(mensagem, ''))) = 0) THEN
    RAISE EXCEPTION 'mensagem_vazia';
  END IF;

  FOR m IN
    SELECT cm.id, cl.contato, cl.is_active AS cliente_ativo, cl.generico
      FROM monjaro.campanha_mensagens cm
      JOIN monjaro.clientes cl ON cl.id = cm.cliente_id
     WHERE cm.campanha_id = p_id AND cm.is_active
     ORDER BY cm.created_at
  LOOP
    v_numero := regexp_replace(coalesce(m.contato, ''), '\D', '', 'g');
    IF length(v_numero) BETWEEN 10 AND 11 THEN
      v_numero := '55' || v_numero;  -- sem DDI → Brasil (mesma regra do follow-up)
    END IF;
    IF NOT m.cliente_ativo OR m.generico OR v_numero !~ '^55[1-9][0-9]9?[0-9]{8}$' THEN
      UPDATE monjaro.campanha_mensagens
         SET status = 'cancelada', erro = 'numero_invalido', numero = NULLIF(v_numero, '')
       WHERE id = m.id;
    ELSIF EXISTS (SELECT 1 FROM monjaro.campanha_mensagens cm2
                   WHERE cm2.campanha_id = p_id AND cm2.numero = v_numero
                     AND cm2.status = 'na_fila' AND cm2.id <> m.id) THEN
      -- dois cadastros com o mesmo WhatsApp: só um recebe
      UPDATE monjaro.campanha_mensagens
         SET status = 'cancelada', erro = 'numero_repetido', numero = v_numero
       WHERE id = m.id;
    ELSE
      UPDATE monjaro.campanha_mensagens SET status = 'na_fila', numero = v_numero, erro = NULL WHERE id = m.id;
      na_fila := na_fila + 1;
    END IF;
  END LOOP;

  UPDATE monjaro.campanhas SET status = 'enviando', aprovada_em = NOW() WHERE id = p_id;
  RETURN na_fila;
END;
$$;

CREATE OR REPLACE FUNCTION monjaro.mudar_status_campanha(p_id UUID, p_acao TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro
AS $$
DECLARE
  camp monjaro.campanhas;
BEGIN
  SELECT * INTO camp FROM monjaro.campanhas WHERE id = p_id AND is_active FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'campanha_indisponivel';
  END IF;
  IF p_acao = 'pausar' AND camp.status = 'enviando' THEN
    UPDATE monjaro.campanhas SET status = 'pausada' WHERE id = p_id;
    RETURN 'pausada';
  ELSIF p_acao = 'retomar' AND camp.status = 'pausada' THEN
    IF EXISTS (SELECT 1 FROM monjaro.campanhas WHERE status = 'enviando' AND is_active AND id <> p_id) THEN
      RAISE EXCEPTION 'outra_campanha_enviando';
    END IF;
    UPDATE monjaro.campanhas SET status = 'enviando' WHERE id = p_id;
    RETURN 'enviando';
  ELSIF p_acao = 'cancelar' AND camp.status IN ('rascunho', 'enviando', 'pausada') THEN
    UPDATE monjaro.campanha_mensagens SET status = 'cancelada', erro = coalesce(erro, 'campanha_cancelada')
     WHERE campanha_id = p_id AND status IN ('rascunho', 'na_fila');
    UPDATE monjaro.campanhas SET status = 'cancelada', concluida_em = NOW() WHERE id = p_id;
    RETURN 'cancelada';
  END IF;
  RAISE EXCEPTION 'acao_invalida';
END;
$$;

-- ---- Envio (pg_cron, a cada minuto) ----
-- 1) fecha as respostas pendentes da Evolution; 2) envia UMA mensagem se
-- estiver na janela 9h–20h (Brasília), abaixo do teto do dia e se o sorteio
-- não pular este minuto (intervalo irregular, ~1 a 3 min). Mensagem sem
-- resposta em 10 min vira "incerta" e nunca é reenviada sozinha.
CREATE OR REPLACE FUNCTION monjaro.enviar_campanhas()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro, net
AS $$
DECLARE
  teto_dia  CONSTANT INT := 80;
  pend      RECORD;
  resp      RECORD;
  camp      monjaro.campanhas;
  m         monjaro.campanha_mensagens;
  agora_br  TIMESTAMP := NOW() AT TIME ZONE 'America/Sao_Paulo';
  hoje_br   DATE := (NOW() AT TIME ZONE 'America/Sao_Paulo')::date;
  enviadas  INT;
  cfg_url   TEXT;
  cfg_inst  TEXT;
  cfg_key   TEXT;
  req       BIGINT;
BEGIN
  FOR pend IN SELECT id, request_id, enviado_em FROM monjaro.campanha_mensagens WHERE status = 'enviando' LOOP
    SELECT status_code, error_msg INTO resp FROM net._http_response WHERE id = pend.request_id;
    IF FOUND THEN
      IF resp.status_code BETWEEN 200 AND 299 THEN
        UPDATE monjaro.campanha_mensagens SET status = 'enviada' WHERE id = pend.id;
      ELSE
        UPDATE monjaro.campanha_mensagens
           SET status = 'falhou', erro = left(coalesce(resp.error_msg, 'http_' || resp.status_code), 200)
         WHERE id = pend.id;
      END IF;
      DELETE FROM net._http_response WHERE id = pend.request_id;
    ELSIF pend.enviado_em < NOW() - INTERVAL '10 minutes' THEN
      UPDATE monjaro.campanha_mensagens SET status = 'incerta', erro = 'sem_resposta_da_evolution' WHERE id = pend.id;
    END IF;
  END LOOP;

  -- campanha sem nada na fila nem em envio: concluída
  UPDATE monjaro.campanhas c SET status = 'concluida', concluida_em = NOW()
   WHERE c.status = 'enviando' AND NOT EXISTS (
     SELECT 1 FROM monjaro.campanha_mensagens cm
      WHERE cm.campanha_id = c.id AND cm.status IN ('na_fila', 'enviando'));

  SELECT * INTO camp FROM monjaro.campanhas WHERE status = 'enviando' AND is_active ORDER BY aprovada_em LIMIT 1;
  IF NOT FOUND THEN RETURN 'sem_campanha'; END IF;
  IF agora_br::time < TIME '09:00' OR agora_br::time >= TIME '20:00' THEN RETURN 'fora_do_horario'; END IF;
  SELECT count(*) INTO enviadas FROM monjaro.campanha_mensagens
   WHERE enviado_em IS NOT NULL AND (enviado_em AT TIME ZONE 'America/Sao_Paulo')::date = hoje_br;
  IF enviadas >= teto_dia THEN RETURN 'teto_do_dia'; END IF;
  IF EXISTS (SELECT 1 FROM monjaro.campanha_mensagens WHERE status = 'enviando') THEN RETURN 'aguardando_resposta'; END IF;
  IF random() < 0.35 THEN RETURN 'pulou_minuto'; END IF;

  SELECT valor INTO cfg_url  FROM monjaro.config WHERE chave = 'evolution_url';
  SELECT valor INTO cfg_inst FROM monjaro.config WHERE chave = 'evolution_instance';
  SELECT valor INTO cfg_key  FROM monjaro.config WHERE chave = 'evolution_apikey';
  IF cfg_url IS NULL OR cfg_inst IS NULL OR cfg_key IS NULL THEN RETURN 'evolution_nao_configurada'; END IF;

  SELECT * INTO m FROM monjaro.campanha_mensagens
   WHERE campanha_id = camp.id AND status = 'na_fila' AND is_active
   ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'fila_vazia'; END IF;

  SELECT net.http_post(
    url     := cfg_url || '/message/sendText/' || cfg_inst,
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', cfg_key),
    body    := jsonb_build_object('number', m.numero, 'text', m.mensagem),
    timeout_milliseconds := 30000
  ) INTO req;
  UPDATE monjaro.campanha_mensagens SET status = 'enviando', request_id = req, enviado_em = NOW() WHERE id = m.id;
  RETURN 'enviou';
END;
$$;

-- ---- Permissões ----
ALTER TABLE monjaro.campanhas          ENABLE ROW LEVEL SECURITY;
ALTER TABLE monjaro.campanha_mensagens ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON monjaro.campanhas, monjaro.campanha_mensagens FROM anon, authenticated;
GRANT SELECT ON monjaro.campanhas, monjaro.campanha_mensagens TO anon;
GRANT INSERT (nome, base) ON monjaro.campanhas TO anon;
GRANT UPDATE (nome, base, is_active) ON monjaro.campanhas TO anon;
GRANT INSERT (campanha_id, cliente_id, mensagem) ON monjaro.campanha_mensagens TO anon;
GRANT UPDATE (mensagem, is_active) ON monjaro.campanha_mensagens TO anon;

DROP POLICY IF EXISTS anon_all ON monjaro.campanhas;
CREATE POLICY anon_all ON monjaro.campanhas FOR ALL TO anon USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS anon_all ON monjaro.campanha_mensagens;
CREATE POLICY anon_all ON monjaro.campanha_mensagens FOR ALL TO anon USING (true) WITH CHECK (true);

REVOKE EXECUTE ON FUNCTION monjaro.aprovar_campanha(UUID, INT) FROM PUBLIC, authenticated;
REVOKE EXECUTE ON FUNCTION monjaro.mudar_status_campanha(UUID, TEXT) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION monjaro.aprovar_campanha(UUID, INT) TO anon;
GRANT EXECUTE ON FUNCTION monjaro.mudar_status_campanha(UUID, TEXT) TO anon;
REVOKE EXECUTE ON FUNCTION monjaro.enviar_campanhas() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION monjaro.proteger_campanha() FROM PUBLIC, anon, authenticated;

-- A variação por IA passa a ser pedida pela tela (antes só pelo script).
-- Mesmo nível de exposição de iniciar_reescrita_ia (022), já liberada ao anon.
GRANT EXECUTE ON FUNCTION monjaro.iniciar_reescrita_campanha(TEXT) TO anon;

-- ---- Agenda ----
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'monjaro_campanhas') THEN
    PERFORM cron.unschedule('monjaro_campanhas');
  END IF;
  PERFORM cron.schedule('monjaro_campanhas', '* * * * *', 'SELECT monjaro.enviar_campanhas()');
END;
$$;

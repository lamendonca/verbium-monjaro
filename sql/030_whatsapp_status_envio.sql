-- =====================================================================
-- 030 — resultado da Evolution gravado no envio avulso (029).
--
-- Antes, todo envio avulso tirava o cliente do "Chamar" por 3 dias, mesmo
-- quando a Evolution recusava (ex.: instância desconectada → 500). Agora a
-- resposta do pg_net vira `status_envio` na própria linha e só envio
-- confirmado (ou ainda aguardando a resposta) conta para a pausa.
--   NULL      aguardando a resposta da Evolution
--   enviada   2xx
--   falhou    qualquer outro status / erro de rede
--   incerta   sem resposta em 10 min (o pg_net descarta respostas antigas)
-- Quem grava: status_whatsapp() (quando o app consulta) e o job
-- monjaro_whatsapp_status (a cada minuto), para quando o app fechou antes.
-- O anon só lê a coluna (grant por coluna da 029 não a inclui).
-- Idempotente.
-- =====================================================================

ALTER TABLE monjaro.followups ADD COLUMN IF NOT EXISTS status_envio TEXT;
ALTER TABLE monjaro.followups ADD COLUMN IF NOT EXISTS erro_envio TEXT;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'followups_status_envio_check') THEN
    ALTER TABLE monjaro.followups ADD CONSTRAINT followups_status_envio_check
      CHECK (status_envio IS NULL OR status_envio IN ('enviada', 'falhou', 'incerta'));
  END IF;
END;
$$;

-- Resolve um envio avulso a partir do pg_net. Devolve o status final ou
-- NULL se ainda aguardando.
CREATE OR REPLACE FUNCTION monjaro.resolver_envio_avulso(p_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro, net
AS $$
DECLARE
  f    monjaro.followups;
  resp RECORD;
  v_st TEXT;
  v_er TEXT;
BEGIN
  SELECT * INTO f FROM monjaro.followups WHERE id = p_id AND avulso;
  IF NOT FOUND THEN RAISE EXCEPTION 'envio_desconhecido'; END IF;
  IF f.status_envio IS NOT NULL THEN RETURN f.status_envio; END IF;

  SELECT status_code, timed_out, error_msg, content INTO resp FROM net._http_response WHERE id = f.request_id;
  IF FOUND THEN
    IF resp.status_code BETWEEN 200 AND 299 THEN
      v_st := 'enviada';
    ELSE
      v_st := 'falhou';
      v_er := nullif(resp.error_msg, '');
      IF v_er IS NULL THEN
        BEGIN
          v_er := resp.content::jsonb #>> '{response,message}';
        EXCEPTION WHEN others THEN
          v_er := left(resp.content, 80);  -- corpo não-JSON (ex.: página de erro do proxy)
        END;
      END IF;
      v_er := left(coalesce(resp.status_code::text, CASE WHEN resp.timed_out THEN 'timeout' ELSE 'rede' END)
                   || coalesce(': ' || v_er, ''), 200);
    END IF;
  ELSIF f.enviado_em < NOW() - INTERVAL '10 minutes' THEN
    v_st := 'incerta';
    v_er := 'sem_resposta_da_evolution';
  ELSE
    RETURN NULL;
  END IF;

  UPDATE monjaro.followups SET status_envio = v_st, erro_envio = v_er WHERE id = p_id;
  RETURN v_st;
END;
$$;

-- Mesmo contrato da 029 para o app: aguardando | enviada | falhou_<código>.
CREATE OR REPLACE FUNCTION monjaro.status_whatsapp(p_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro, net
AS $$
DECLARE
  v_st TEXT;
  v_er TEXT;
BEGIN
  v_st := monjaro.resolver_envio_avulso(p_id);
  IF v_st IS NULL THEN RETURN 'aguardando'; END IF;
  IF v_st = 'enviada' THEN RETURN 'enviada'; END IF;
  SELECT erro_envio INTO v_er FROM monjaro.followups WHERE id = p_id;
  RETURN 'falhou_' || coalesce(split_part(v_er, ':', 1), v_st);
END;
$$;

CREATE OR REPLACE FUNCTION monjaro.resolver_envios_avulsos()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro, net
AS $$
DECLARE
  r RECORD;
  n INT := 0;
BEGIN
  FOR r IN SELECT id FROM monjaro.followups WHERE avulso AND status_envio IS NULL LOOP
    IF monjaro.resolver_envio_avulso(r.id) IS NOT NULL THEN n := n + 1; END IF;
  END LOOP;
  RETURN n;
END;
$$;

REVOKE EXECUTE ON FUNCTION monjaro.resolver_envio_avulso(UUID) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION monjaro.resolver_envios_avulsos() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION monjaro.status_whatsapp(UUID) FROM PUBLIC, authenticated;
GRANT EXECUTE ON FUNCTION monjaro.status_whatsapp(UUID) TO anon;

-- os envios já feitos (resposta ainda guardada no pg_net, ou viram incerta)
SELECT monjaro.resolver_envios_avulsos();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'monjaro_whatsapp_status') THEN
    PERFORM cron.unschedule('monjaro_whatsapp_status');
  END IF;
  PERFORM cron.schedule('monjaro_whatsapp_status', '* * * * *', 'SELECT monjaro.resolver_envios_avulsos()');
END;
$$;

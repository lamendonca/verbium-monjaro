-- =====================================================================
-- 024 — variação de mensagem de CAMPANHA (scripts/campanha.py).
-- O prompt do follow-up (022) é genérico e, num disparo em massa, a IA
-- trocava palavras por inglês ("merchandise"), perdia o *negrito* do
-- WhatsApp e as quebras de linha. Aqui o prompt é específico: pt-BR,
-- sem nome, sem preço, formatação preservada.
-- Só a service_role executa (script local) — anon não dispara campanha.
-- A leitura da resposta reaproveita monjaro.checar_resposta_ia (022).
-- Idempotente.
-- =====================================================================

CREATE OR REPLACE FUNCTION monjaro.iniciar_reescrita_campanha(p_base TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, monjaro, net
AS $$
DECLARE
  cfg_url   TEXT;
  cfg_token TEXT;
  cfg_model TEXT;
  prompt    TEXT;
  req_id    BIGINT;
BEGIN
  SELECT valor INTO cfg_url   FROM monjaro.config WHERE chave = 'ai_chat_url';
  SELECT valor INTO cfg_token FROM monjaro.config WHERE chave = 'ai_chat_token';
  SELECT valor INTO cfg_model FROM monjaro.config WHERE chave = 'ai_model';
  IF cfg_url IS NULL OR cfg_token IS NULL OR cfg_model IS NULL THEN
    RAISE EXCEPTION 'ia_nao_configurada';
  END IF;
  IF p_base IS NULL OR length(trim(p_base)) = 0 THEN
    RAISE EXCEPTION 'ia_sem_rascunho';
  END IF;

  prompt := 'Você escreve mensagens de WhatsApp em português do Brasil, tom ' ||
    'informal e próximo, de quem vende para amigos. Reescreva a mensagem ' ||
    'abaixo com outras palavras, mantendo exatamente a mesma oferta. Regras: ' ||
    '(1) só português do Brasil, nenhuma palavra em inglês; ' ||
    '(2) não use nome de pessoa nem placeholder; ' ||
    '(3) não cite preço, valor ou número; ' ||
    '(4) mantenha o *negrito* do WhatsApp (asteriscos) nas mesmas ideias; ' ||
    '(5) mantenha quebras de linha, no máximo 3 linhas curtas; ' ||
    '(6) no máximo 1 emoji; ' ||
    '(7) termine com uma pergunta convidando a responder. ' ||
    'Responda só com a mensagem final, sem aspas e sem explicação.' ||
    E'\n\nMensagem original:\n' || p_base;

  SELECT net.http_post(
    url     := cfg_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || cfg_token),
    body    := jsonb_build_object(
      'model', cfg_model, 'stream', false, 'temperature', 0.9,
      'messages', jsonb_build_array(jsonb_build_object('role', 'user', 'content', prompt))),
    timeout_milliseconds := 30000
  ) INTO req_id;

  RETURN req_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION monjaro.iniciar_reescrita_campanha(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION monjaro.iniciar_reescrita_campanha(TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION monjaro.checar_resposta_ia(BIGINT) TO service_role;

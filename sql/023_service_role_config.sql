-- =====================================================================
-- 023 — scripts locais do operador (ex.: scripts/campanha.py) precisam
-- das credenciais da Evolution que vivem em monjaro.config. Em vez de
-- duplicá-las num arquivo local (e deixar as duas cópias divergirem), a
-- service_role ganha só LEITURA do config. anon continua sem acesso.
-- A service_role já ignora RLS; faltava apenas USAGE no schema + SELECT.
-- Idempotente.
-- =====================================================================

GRANT USAGE ON SCHEMA monjaro TO service_role;
GRANT SELECT ON monjaro.config TO service_role;

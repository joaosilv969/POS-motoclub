-- Contas individuais: deixam de ter estado ativo/inativo; passam a poder ser apagadas.
ALTER TABLE bar_tables ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMP NULL DEFAULT NULL;

-- O nome só tem de ser único entre contas não apagadas (verificado na aplicação).
ALTER TABLE bar_tables DROP INDEX IF EXISTS name;
CREATE INDEX IF NOT EXISTS idx_bar_tables_name ON bar_tables(name);

-- As contas que estavam inativas passam a apagadas (corre uma vez: a app já não cria contas inativas).
UPDATE bar_tables SET deleted_at = NOW(), active = 1 WHERE active = 0 AND deleted_at IS NULL;

-- Contas apagadas sem histórico (sem contas abertas/fechadas nem vendas) são removidas de vez.
DELETE FROM bar_tables
WHERE deleted_at IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM table_orders o WHERE o.table_id = bar_tables.id)
  AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.table_id = bar_tables.id);

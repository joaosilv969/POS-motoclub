-- Rota desenhada no Google Maps (opcional). Sem ela, a rota é gerada do ponto de encontro ao destino.
ALTER TABLE rides ADD COLUMN IF NOT EXISTS map_url VARCHAR(1000) NULL AFTER destination;

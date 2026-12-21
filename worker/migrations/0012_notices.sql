-- Aviso que la web muestra arriba en todas las páginas entre dos fechas de España, ambas incluidas.
-- close_sales = 1 cierra además las ventas: la cesta no deja crear órdenes y el Worker las rechaza.
CREATE TABLE notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message TEXT NOT NULL CHECK (length(message) BETWEEN 1 AND 500),
    starts_on TEXT NOT NULL,
    ends_on TEXT NOT NULL CHECK (ends_on >= starts_on),
    close_sales INTEGER NOT NULL DEFAULT 0 CHECK (close_sales IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX notices_dates ON notices (ends_on, starts_on);

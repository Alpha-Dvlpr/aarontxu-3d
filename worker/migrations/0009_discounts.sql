-- Precio rebajado de una entrada del catálogo («PROD_XX», «PROD_XX/opcion» o, para un extra, «…:extra») entre dos fechas de España, ambas incluidas.
-- name y regular_cents copian el catálogo al crearlo, para que los pasados se lean aunque el catálogo cambie.
CREATE TABLE discounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target TEXT NOT NULL,
    name TEXT NOT NULL,
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
    regular_cents INTEGER NOT NULL CHECK (regular_cents > price_cents),
    starts_on TEXT NOT NULL,
    ends_on TEXT NOT NULL CHECK (ends_on >= starts_on),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX discounts_dates ON discounts (ends_on, starts_on);

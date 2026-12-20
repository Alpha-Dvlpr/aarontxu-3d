-- Grupos de la galería de una ficha («1 persona», «2 personas»…). Las fotos son las de la ficha (gallery.json); aquí solo se dice a qué grupo va cada una.
CREATE TABLE gallery_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id TEXT NOT NULL,
    label TEXT NOT NULL COLLATE NOCASE,
    UNIQUE (product_id, label)
);

-- La foto es la clave: una misma foto no puede estar en dos grupos. Las que no están aquí solo salen en «Todo».
CREATE TABLE gallery_images (
    image TEXT PRIMARY KEY,
    group_id INTEGER NOT NULL REFERENCES gallery_groups(id) ON DELETE CASCADE
);
CREATE INDEX gallery_images_group ON gallery_images (group_id);

-- Opción de compra a la que corresponde un grupo («2-personas»…): al elegirla en la ficha, la galería pasa a ese grupo. Como mucho un grupo por opción.
ALTER TABLE gallery_groups ADD COLUMN option_id TEXT;
CREATE UNIQUE INDEX gallery_groups_option ON gallery_groups (product_id, option_id) WHERE option_id IS NOT NULL;

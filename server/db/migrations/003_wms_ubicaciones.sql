-- =====================================================================
-- 003 · F1 WMS: ubicaciones de rack (pasillo-módulo-nivel-posición) y stock por lote × ubicación.
-- Convierte el texto libre inventory_batches.ubicacion_rack a entidades, sin pérdida de datos.
-- =====================================================================

CREATE TABLE storage_locations (
  id               INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  complex_id       INT UNSIGNED NOT NULL,
  pasillo          VARCHAR(4)   NOT NULL,
  modulo           SMALLINT UNSIGNED NOT NULL,
  nivel            SMALLINT UNSIGNED NOT NULL,
  posicion         SMALLINT UNSIGNED NOT NULL,
  -- Código derivado y garantizado consistente: A-01-03-02
  codigo           VARCHAR(20) AS (CONCAT(pasillo, '-', LPAD(modulo, 2, '0'), '-', LPAD(nivel, 2, '0'), '-', LPAD(posicion, 2, '0'))) STORED,
  descripcion      VARCHAR(160) NULL,
  capacidad        INT UNSIGNED NULL COMMENT 'Unidades máximas (NULL = sin límite)',
  peso_maximo      DECIMAL(10,2) NULL COMMENT 'kg',
  -- DISPONIBLE/OCUPADA se derivan del stock (no se almacenan para no duplicar datos)
  estado_operativo ENUM('HABILITADA','BLOQUEADA','MANTENIMIENTO') NOT NULL DEFAULT 'HABILITADA',
  activo           TINYINT(1) NOT NULL DEFAULT 1,
  stock_minimo     INT UNSIGNED NULL COMMENT 'Reabastecimiento de ubicación (F2)',
  stock_maximo     INT UNSIGNED NULL,
  deleted_at       TIMESTAMP NULL,
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_location_codigo (complex_id, codigo),
  KEY ix_location_recorrido (complex_id, pasillo, modulo, nivel, posicion),
  CONSTRAINT fk_location_complex FOREIGN KEY (complex_id) REFERENCES complexes(id) ON DELETE CASCADE,
  CONSTRAINT ck_location_pasillo CHECK (pasillo REGEXP '^[A-Z]{1,4}$'),
  CONSTRAINT ck_location_niveles CHECK (stock_minimo IS NULL OR stock_maximo IS NULL OR stock_maximo >= stock_minimo)
) ENGINE=InnoDB;

-- Stock real por lote y ubicación (= producto_lote_ubicaciones). Las filas no se borran: cantidad 0 o soft delete.
CREATE TABLE batch_locations (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  batch_id      INT UNSIGNED NOT NULL,
  location_id   INT UNSIGNED NOT NULL,
  cantidad      INT NOT NULL DEFAULT 0,
  fecha_ingreso TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at    TIMESTAMP NULL,
  updated_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_batch_location (batch_id, location_id),
  KEY ix_bl_location (location_id, cantidad),
  CONSTRAINT fk_bl_batch FOREIGN KEY (batch_id) REFERENCES inventory_batches(id) ON DELETE RESTRICT,
  CONSTRAINT fk_bl_location FOREIGN KEY (location_id) REFERENCES storage_locations(id) ON DELETE RESTRICT,
  CONSTRAINT ck_bl_cantidad CHECK (cantidad >= 0)
) ENGINE=InnoDB;

ALTER TABLE inventory_batches ADD COLUMN fecha_elaboracion DATE NULL AFTER numero_lote;

-- Trazabilidad por ubicación en asignaciones de picking y movimientos
ALTER TABLE order_item_allocations
  ADD COLUMN location_id INT UNSIGNED NULL AFTER batch_id,
  ADD CONSTRAINT fk_alloc_location FOREIGN KEY (location_id) REFERENCES storage_locations(id),
  DROP INDEX uq_alloc,
  ADD UNIQUE KEY uq_alloc (order_item_id, batch_id, location_id);
ALTER TABLE stock_movements
  ADD COLUMN location_id INT UNSIGNED NULL AFTER batch_id,
  ADD KEY ix_mov_location (location_id),
  ADD CONSTRAINT fk_mov_location FOREIGN KEY (location_id) REFERENCES storage_locations(id);

-- ---------- Conversión de datos existentes
-- Formato previo "A-01-1" (pasillo-módulo-nivel) o "A-01-02-03"; posición 1 si no se indicó.
-- Textos no reconocidos van a una ubicación de cuarentena BLOQUEADA (ZZ-99-99-99) para revisión manual.
CREATE TEMPORARY TABLE tmp_batch_loc AS
SELECT b.id AS batch_id, p.complex_id, b.stock_fisico, b.created_at, b.ubicacion_rack AS original,
       (b.ubicacion_rack REGEXP '^[A-Za-z]{1,4}-[0-9]+-[0-9]+(-[0-9]+)?$') AS valido,
       UPPER(SUBSTRING_INDEX(b.ubicacion_rack, '-', 1)) AS pasillo,
       CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(b.ubicacion_rack, '-', 2), '-', -1) AS UNSIGNED) AS modulo,
       CAST(SUBSTRING_INDEX(SUBSTRING_INDEX(b.ubicacion_rack, '-', 3), '-', -1) AS UNSIGNED) AS nivel,
       IF(LENGTH(b.ubicacion_rack) - LENGTH(REPLACE(b.ubicacion_rack, '-', '')) >= 3,
          CAST(SUBSTRING_INDEX(b.ubicacion_rack, '-', -1) AS UNSIGNED), 1) AS posicion
  FROM inventory_batches b JOIN products p ON p.id = b.product_id;
UPDATE tmp_batch_loc SET pasillo = 'ZZ', modulo = 99, nivel = 99, posicion = 99 WHERE valido = 0;

INSERT IGNORE INTO storage_locations (complex_id, pasillo, modulo, nivel, posicion, descripcion, estado_operativo)
SELECT complex_id, pasillo, modulo, nivel, posicion,
       IF(MAX(valido) = 1, CONCAT('Migrada desde "', MIN(original), '"'), 'Cuarentena: ubicaciones sin formato reconocido (migración 003)'),
       IF(MAX(valido) = 1, 'HABILITADA', 'BLOQUEADA')
  FROM tmp_batch_loc GROUP BY complex_id, pasillo, modulo, nivel, posicion;

ALTER TABLE tmp_batch_loc ADD COLUMN location_id INT UNSIGNED NULL;
UPDATE tmp_batch_loc t JOIN storage_locations l
    ON l.complex_id = t.complex_id AND l.pasillo = t.pasillo AND l.modulo = t.modulo AND l.nivel = t.nivel AND l.posicion = t.posicion
   SET t.location_id = l.id;

INSERT INTO batch_locations (batch_id, location_id, cantidad, fecha_ingreso)
SELECT batch_id, location_id, stock_fisico, created_at FROM tmp_batch_loc;

-- Movimientos históricos del depósito: cada lote tenía una única ubicación → asignación exacta
UPDATE stock_movements m JOIN tmp_batch_loc t ON t.batch_id = m.batch_id SET m.location_id = t.location_id WHERE m.point_of_sale_id IS NULL;
UPDATE order_item_allocations a JOIN tmp_batch_loc t ON t.batch_id = a.batch_id SET a.location_id = t.location_id;
DROP TEMPORARY TABLE tmp_batch_loc;

-- El texto libre queda reemplazado por la entidad; la API sigue exponiendo `ubicacion_rack` calculada.
ALTER TABLE inventory_batches DROP COLUMN ubicacion_rack;

-- Vista con la forma pedida en el requerimiento (producto_lote_ubicaciones), sin duplicar datos
CREATE VIEW producto_lote_ubicaciones AS
SELECT bl.id, b.product_id AS producto_id, b.numero_lote AS lote, bl.location_id AS rack_id, sl.codigo AS rack_codigo,
       bl.cantidad, bl.fecha_ingreso, b.fecha_elaboracion, b.fecha_vencimiento, bl.deleted_at
  FROM batch_locations bl
  JOIN inventory_batches b ON b.id = bl.batch_id
  JOIN storage_locations sl ON sl.id = bl.location_id;

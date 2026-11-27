/**
 * Datos de demostración. Contraseña de todos los usuarios demo: Demo1234!
 */
import bcrypt from 'bcryptjs';
import { pool } from '../src/config/db.js';
import { DEFAULT_CHANNELS } from '../src/controllers/channels.controller.js';
import { defaultRoleId, ensureComplexRoles } from '../src/services/rbac.js';
import { generateTasks } from '../src/services/locationReplenishment.js';
import { ensureCatalogSettings } from '../src/services/catalog.js';
import { storeImage } from '../src/services/media.js';
import sharp from 'sharp';

const PASS = await bcrypt.hash('Demo1234!', 10);
const conn = await pool.getConnection();
const q = async (sql, p) => (await conn.query(sql, p))[0];
const dateIn = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }; // fecha local

try {
  const [{ n }] = await q('SELECT COUNT(*) AS n FROM users');
  if (n > 0) {
    console.log('La base ya tiene datos; use npm run db:reset para recrearla.');
    process.exit(0);
  }
  await conn.beginTransaction();

  await q(`INSERT INTO users (nombre, email, password_hash, rol) VALUES ('Super Admin','super@demo.com',?, 'SUPER_ADMIN')`, [PASS]);

  const complexes = [
    { nombre: 'Complejo Norte', ubicacion: 'Parque Industrial Norte, Nave 4', slug: 'norte' },
    { nombre: 'Complejo Sur', ubicacion: 'Ruta 3 Km 42, Depósito Central', slug: 'sur' },
  ];

  const productosBase = [
    ['AGU-500', 'Agua mineral 500ml x12', 2400, 'PACK', 365],
    ['GAL-CHO', 'Galletitas chocolate 300g', 980, 'UN', 120],
    ['ACE-GIR', 'Aceite girasol 1.5L', 3100, 'UN', 400],
    ['LEC-ENT', 'Leche entera 1L x12', 9800, 'PACK', 20],
    ['CAF-MOL', 'Café molido 500g', 7400, 'UN', 240],
    ['YER-1KG', 'Yerba mate 1kg', 3900, 'UN', 300],
    ['DET-750', 'Detergente 750ml', 1350, 'UN', null],
    ['SER-PAP', 'Servilletas papel x100', 650, 'UN', null],
  ];

  for (const c of complexes) {
    const { insertId: cid } = await q('INSERT INTO complexes (nombre, ubicacion) VALUES (?,?)', [c.nombre, c.ubicacion]);
    await ensureComplexRoles(conn, cid);
    const roleOf = {};
    for (const scope of ['ADMIN_COMPLEJO', 'OPERARIO', 'PUNTO_VENTA']) roleOf[scope] = await defaultRoleId(conn, cid, scope);

    const userId = async (nombre, rol) =>
      (await q('INSERT INTO users (complex_id, role_id, nombre, email, password_hash, rol) VALUES (?,?,?,?,?,?)',
        [cid, roleOf[rol], nombre, `${rol.toLowerCase().split('_')[0]}.${c.slug}@demo.com`, PASS, rol])).insertId;

    // Racks: pasillos A y B, módulos 01-08, niveles 01-03, posiciones 01-02 (96 ubicaciones); pasillo R = reserva
    const grid = [];
    for (const pasillo of ['A', 'B']) for (let m = 1; m <= 8; m++) for (let n = 1; n <= 3; n++) for (let pos = 1; pos <= 2; pos++) grid.push([cid, pasillo, m, n, pos, 500]);
    for (let m = 1; m <= 4; m++) grid.push([cid, 'R', m, 1, 1, null]);
    await q('INSERT INTO storage_locations (complex_id, pasillo, modulo, nivel, posicion, capacidad) VALUES ?', [grid]);
    const locRows = await q('SELECT id, codigo FROM storage_locations WHERE complex_id = ?', [cid]);
    const loc = Object.fromEntries(locRows.map((l) => [l.codigo, l.id]));
    const mod = (i) => String(i + 1).padStart(2, '0');
    const adminId = await userId(`Admin ${c.nombre}`, 'ADMIN_COMPLEJO');
    await userId(`Operario ${c.nombre}`, 'OPERARIO');

    const ch = {};
    for (const [codigo, nombre] of DEFAULT_CHANNELS) {
      ch[codigo] = (await q('INSERT INTO sales_channels (complex_id, codigo, nombre) VALUES (?,?,?)', [cid, codigo, nombre])).insertId;
    }

    const clientes = [
      ['Almacén Don Pepe', 'MINORISTA'], ['Super Ahorro SA', 'SUPERMERCADO'], ['Hotel Plaza', 'HORECA'],
      ['Distribuidora Mayor', 'MAYORISTA'], ['Kiosco 24hs', 'DRUGSTORE'],
    ];
    for (const [i, [rs, canal]] of clientes.entries()) {
      const { insertId } = await q(
        `INSERT INTO users (complex_id, nombre, email, password_hash, rol) VALUES (?,?,?,?, 'CLIENTE')`,
        [cid, rs, `cliente${i + 1}.${c.slug}@demo.com`, PASS],
      );
      await q('INSERT INTO client_accounts (user_id, sales_channel_id, razon_social, cuit, direccion_entrega) VALUES (?,?,?,?,?)',
        [insertId, ch[canal], rs, `30-${70000000 + i * 1111 + cid}-${i}`, `Calle ${100 + i}, Ciudad`]);
    }

    const prov1 = (await q('INSERT INTO providers (complex_id, razon_social, cuit, contacto) VALUES (?,?,?,?)',
      [cid, 'Alimentos del Valle SRL', '30-11111111-1', 'compras@valle.example'])).insertId;
    await q('INSERT INTO providers (complex_id, razon_social, cuit, contacto) VALUES (?,?,?,?)',
      [cid, 'Limpieza Total SA', '30-22222222-2', '+54 11 5555-0000']);

    const { insertId: recId } = await q('INSERT INTO receptions (complex_id, provider_id, remito, recibido_por) VALUES (?,?,?,?)',
      [cid, prov1, `R-0001-${cid}`, adminId]);

    // Listas: base (+35%), mayorista (+18%), HORECA (+28%)
    const lists = {
      base: (await q('INSERT INTO price_lists (complex_id, nombre, es_base, fecha_vigencia_inicio) VALUES (?,?,1,?)', [cid, 'Lista Base', dateIn(-30)])).insertId,
      may: (await q('INSERT INTO price_lists (complex_id, nombre, es_base, fecha_vigencia_inicio) VALUES (?,?,0,?)', [cid, 'Lista Mayorista', dateIn(-30)])).insertId,
      sup: (await q('INSERT INTO price_lists (complex_id, nombre, es_base, fecha_vigencia_inicio) VALUES (?,?,0,?)', [cid, 'Lista Supermercados', dateIn(-30)])).insertId,
      hor: (await q('INSERT INTO price_lists (complex_id, nombre, es_base, fecha_vigencia_inicio) VALUES (?,?,0,?)', [cid, 'Lista HORECA', dateIn(-30)])).insertId,
    };
    await q('INSERT INTO channel_price_lists (canal_id, price_list_id) VALUES (?,?),(?,?),(?,?),(?,?),(?,?)',
      [ch.MINORISTA, lists.base, ch.DRUGSTORE, lists.base, ch.MAYORISTA, lists.may, ch.SUPERMERCADO, lists.sup, ch.HORECA, lists.hor]);
    const margins = { [lists.base]: 35, [lists.may]: 18, [lists.sup]: 22, [lists.hor]: 28 };

    for (const [i, [sku, nombre, costo, um, vto]] of productosBase.entries()) {
      const { insertId: pid } = await q('INSERT INTO products (complex_id, sku, nombre_producto, costo_base, unidad_medida) VALUES (?,?,?,?,?)',
        [cid, sku, nombre, costo, um]);
      for (const [listId, m] of Object.entries(margins)) {
        await q('INSERT INTO product_prices (price_list_id, product_id, precio, margen_aplicado) VALUES (?,?,?,?)',
          [listId, pid, Math.round(costo * (1 + m / 100) * 100) / 100, m]);
      }
      // Dos lotes por producto con vencimientos distintos (demuestra FEFO). El lote A del primer producto
      // queda repartido en dos posiciones (demuestra picking multiubicación).
      const lotes = [
        [`L${cid}${i}A`, vto ? dateIn(Math.round(vto / 3)) : null, 40 + i * 10, i === 0 ? [[`A-${mod(i)}-01-01`, 25], [`A-${mod(i)}-01-02`, 15]] : [[`A-${mod(i)}-01-01`, 40 + i * 10]]],
        [`L${cid}${i}B`, vto ? dateIn(vto) : null, 120 + i * 15, [[`B-${mod(i)}-02-01`, 120 + i * 15]]],
      ];
      for (const [lote, venc, total, ubic] of lotes) {
        const { insertId: bid } = await q(
          'INSERT INTO inventory_batches (product_id, reception_id, numero_lote, fecha_elaboracion, fecha_vencimiento, stock_fisico) VALUES (?,?,?,?,?,?)',
          [pid, recId, lote, dateIn(-20), venc, total]);
        await q('INSERT INTO batch_locations (batch_id, location_id, cantidad) VALUES ?', [ubic.map(([code, qty]) => [bid, loc[code], qty])]);
      }
      await q(`INSERT INTO volume_discounts (sales_channel_id, product_id, cantidad_minima, tipo_descuento, valor_descuento) VALUES (?,?,?, 'PORCENTAJE', ?),(?,?,?, 'PORCENTAJE', ?)`,
        [ch.MAYORISTA, pid, 24, 5, ch.MAYORISTA, pid, 60, 9]);
    }

    // Slots de picking: la posición A-0n-01-01 de cada producto queda dedicada con mínimo 50 / máximo 100.
    // Los productos con menos de 50 en el slot generan tarea de reabastecimiento (origen: pasillo B).
    for (const [i] of productosBase.entries()) {
      await q(`UPDATE storage_locations SET product_id = (SELECT id FROM products WHERE complex_id = ? AND sku = ?), stock_minimo = 50, stock_maximo = 100
                WHERE complex_id = ? AND codigo = ?`, [cid, productosBase[i][0], cid, `A-${mod(i)}-01-01`]);
    }

    // Libro de movimientos: ingreso de los lotes recibidos
    await q(`INSERT INTO stock_movements (complex_id, tipo, product_id, batch_id, location_id, cantidad, reception_id, user_id, observacion)
             SELECT ?, 'INGRESO', b.product_id, b.id, bl.location_id, bl.cantidad, b.reception_id, ?, 'Recepción inicial (seed)'
               FROM inventory_batches b JOIN batch_locations bl ON bl.batch_id = b.id JOIN products p ON p.id = b.product_id
              WHERE p.complex_id = ?`, [cid, adminId, cid]);

    // Puntos de venta propios + usuarios PUNTO_VENTA + stock y niveles de reposición
    const prods = await q('SELECT id FROM products WHERE complex_id = ? ORDER BY id', [cid]);
    await q(`UPDATE products SET alicuota_iva = 10.5 WHERE complex_id = ? AND sku IN ('AGU-500','LEC-ENT','YER-1KG','CAF-MOL','GAL-CHO','ACE-GIR')`, [cid]);

    // Clientes de mostrador: con cuenta corriente (límite) y sin ella
    await q(`INSERT INTO customers (complex_id, tipo, nombre, dni, telefono, email, limite_credito) VALUES ?`, [[
      [cid, 'REGISTRADO', 'María González', '28111222', '1155550001', 'maria@example.com', 200000],
      [cid, 'REGISTRADO', 'Bar El Puerto', '30711222330', '1155550002', 'compras@elpuerto.example', 500000],
      [cid, 'REGISTRADO', 'Juan Pérez', '33444555', '1155550003', null, null],
    ]]);

    const sucursales = [['PV01', 'Sucursal Centro', 'Av. Principal 100'], ['PV02', 'Sucursal Shopping', 'Local 24, Shopping Oeste'], ['PV03', 'Sucursal Estación', 'Terminal de ómnibus']];
    for (const [k, [codigo, nombre, dir]] of sucursales.entries()) {
      const { insertId: posId } = await q('INSERT INTO points_of_sale (complex_id, codigo, nombre, direccion) VALUES (?,?,?,?)', [cid, codigo, nombre, dir]);
      await q('INSERT INTO cash_registers (point_of_sale_id, codigo, nombre) VALUES ?', [k === 0 ? [[posId, 'C1', 'Caja 1'], [posId, 'C2', 'Caja 2']] : [[posId, 'C1', 'Caja 1']]]);
      await q(`INSERT INTO users (complex_id, point_of_sale_id, role_id, nombre, email, password_hash, rol) VALUES (?,?,?,?,?,?, 'PUNTO_VENTA')`,
        [cid, posId, roleOf.PUNTO_VENTA, `Encargado ${nombre}`, `pv${k + 1}.${c.slug}@demo.com`, PASS]);
      const rows = prods.map((p, i) => {
        // El primer producto del PV01 reproduce el ejemplo funcional: actual 6, mínimo 20, óptimo 50 → sugerido 44
        const actual = k === 0 && i === 0 ? 6 : [4, 30, 12, 50, 8, 25, 0, 40][(i + k) % 8];
        return [posId, p.id, actual, 20, 50];
      });
      await q('INSERT INTO pos_stock (point_of_sale_id, product_id, stock_actual, stock_minimo, stock_optimo) VALUES ?', [rows]);
      await q(`INSERT INTO stock_movements (complex_id, tipo, product_id, point_of_sale_id, cantidad, user_id, observacion)
               SELECT ?, 'AJUSTE', product_id, point_of_sale_id, stock_actual, ?, 'Inventario inicial del punto de venta (seed)'
                 FROM pos_stock WHERE point_of_sale_id = ? AND stock_actual > 0`, [cid, adminId, posId]);
    }
  }
  for (const { id } of await q('SELECT id FROM complexes')) await generateTasks(conn, { complexId: id, origen: 'AUTOMATICA' });

  // ---- Catálogo digital (F4): categorías, descripciones, destacados e imágenes de muestra
  // Las imágenes de muestra son ilustraciones generadas (no fotos de producto): se reemplazan desde Catálogo.
  const CATS = { Bebidas: ['AGU-500', 'LEC-ENT'], Almacén: ['GAL-CHO', 'ACE-GIR', 'CAF-MOL', 'YER-1KG'], Limpieza: ['DET-750', 'SER-PAP'] };
  const DESC = {
    'AGU-500': 'Pack de 12 botellas de agua mineral sin gas de 500 ml.',
    'GAL-CHO': 'Galletitas dulces sabor chocolate, paquete familiar de 300 g.',
    'ACE-GIR': 'Aceite de girasol puro, botella de 1,5 litros.',
    'LEC-ENT': 'Leche entera larga vida, pack de 12 unidades de 1 litro.',
    'CAF-MOL': 'Café tostado molido, intensidad media, 500 g.',
    'YER-1KG': 'Yerba mate con palo, estacionamiento natural, 1 kg.',
    'DET-750': 'Detergente concentrado para vajilla, 750 ml.',
    'SER-PAP': 'Servilletas de papel tissue, paquete de 100 unidades.',
  };
  const COLORS = ['#0f766e', '#1d4ed8', '#b45309', '#7c3aed', '#be123c', '#047857', '#0369a1', '#4d7c0f'];
  const art = (name, color) => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">
    <rect width="800" height="800" fill="#f8fafc"/><circle cx="400" cy="340" r="210" fill="${color}" opacity="0.12"/>
    <rect x="270" y="190" width="260" height="320" rx="36" fill="${color}"/>
    <text x="400" y="390" font-family="Arial" font-size="120" font-weight="700" fill="#fff" text-anchor="middle">${name.slice(0, 2).toUpperCase()}</text>
    <text x="400" y="640" font-family="Arial" font-size="44" fill="#0f172a" text-anchor="middle">${name.replace(/&/g, '&amp;').slice(0, 26)}</text></svg>`)).png().toBuffer();
  for (const c of await q('SELECT id, nombre FROM complexes')) {
    await ensureCatalogSettings(conn, c.id, c.nombre);
    let orden = 0;
    for (const [cat, skus] of Object.entries(CATS)) {
      const { insertId: catId } = await q('INSERT INTO categories (complex_id, nombre, slug, orden) VALUES (?,?,?,?)',
        [c.id, cat, cat.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(), orden++]);
      await q('UPDATE products SET category_id = ? WHERE complex_id = ? AND sku IN (?)', [catId, c.id, skus]);
    }
    const prods = await q('SELECT id, sku, nombre_producto FROM products WHERE complex_id = ? ORDER BY id', [c.id]);
    for (const [i, p] of prods.entries()) {
      await q('UPDATE products SET descripcion = ?, destacado = ? WHERE id = ?', [DESC[p.sku] || null, Number(['YER-1KG', 'CAF-MOL', 'ACE-GIR'].includes(p.sku)), p.id]);
      const base = await storeImage(await art(p.nombre_producto, COLORS[i % COLORS.length]), c.id, 'producto');
      await q('INSERT INTO product_images (product_id, archivo, orden, es_principal) VALUES (?,?,0,1)', [p.id, base]);
    }
  }
  // El catálogo del Complejo Norte queda publicado con WhatsApp de ejemplo
  await q(`UPDATE catalog_settings cs JOIN complexes c ON c.id = cs.complex_id
              SET cs.publico = 1, cs.slug = 'complejo-norte', cs.subtitulo = 'Lista de precios mayorista y minorista', cs.whatsapp = '5491155550000',
                  cs.email_pedidos = 'pedidos@norte.example', cs.mostrar_stock = 1
            WHERE c.nombre = 'Complejo Norte'`);
  await conn.commit();
  console.log('Seed completo. Usuarios demo (contraseña Demo1234!):');
  console.log('  super@demo.com | admin.norte@demo.com | operario.norte@demo.com | cliente1.norte@demo.com | pv1.norte@demo.com');
  console.log('Catálogo público: /c/complejo-norte  ·  Revista: /c/complejo-norte/revista');
} catch (e) {
  await conn.rollback();
  console.error(e);
  process.exitCode = 1;
} finally {
  conn.release();
  await pool.end();
}

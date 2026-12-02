// Pruebas de la API del portal contra una base SQLite en memoria. Correr con: npm test
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { crearD1 } from './d1-memoria.mjs';
import { manejar } from '../portal-api/router.js';
import { reiniciarEsquema } from '../portal-api/esquema.js';

const deB64 = (s) => Buffer.from(s, 'base64url');
const BASE = 'https://naamastudio.cl/api/portal/';
let env;

beforeEach(() => {
  reiniciarEsquema();
  env = { DB: crearD1(), SETUP_SECRET: 'secreto-de-prueba' };
});

/** Cliente con su propio «navegador»: guarda la cookie de sesión. */
const cliente = (ip = '1.1.1.1') => {
  let cookie = '';
  const pedir = async (camino, { metodo = 'GET', body, headers = {} } = {}) => {
    const h = { 'CF-Connecting-IP': ip, ...headers };
    if (cookie) h.Cookie = cookie;
    if (metodo !== 'GET') {
      h['Content-Type'] = 'application/json';
      if (!('x-naama' in headers)) h['x-naama'] = '1';
    }
    const res = await manejar(new Request(BASE + camino, { method: metodo, headers: h, body: body ? JSON.stringify(body) : undefined }), env);
    const sc = res.headers.get('Set-Cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json(), setCookie: sc };
  };
  return { pedir, post: (c, body, o = {}) => pedir(c, { metodo: 'POST', body, ...o }), get cookie() { return cookie; } };
};

const configurar = async (c = cliente()) => {
  const r = await c.post('configurar', { secreto: 'secreto-de-prueba', nombre: 'Diego', email: 'Diego@Naama.cl', clave: 'claveDiego123' });
  assert.equal(r.status, 201);
  return c;
};

test('primer ingreso: crea la cuenta de Administración una sola vez', async () => {
  const c = cliente();
  assert.equal((await c.pedir('estado')).data.configurado, false);
  const malo = await c.post('configurar', { secreto: 'otro', nombre: 'X', email: 'x@x.cl', clave: '12345678' });
  assert.equal(malo.status, 403);
  await configurar(c);
  const est = await c.pedir('estado');
  assert.equal(est.data.configurado, true);
  assert.equal(est.data.cuenta.email, 'diego@naama.cl');
  assert.equal(est.data.cuenta.rol, 'admin');
  const otra = await cliente('2.2.2.2').post('configurar', { secreto: 'secreto-de-prueba', nombre: 'Y', email: 'y@y.cl', clave: '12345678' });
  assert.equal(otra.status, 409);
});

test('la cookie de sesión es HttpOnly, Secure y SameSite=Strict, y dura 30 días', async () => {
  const c = cliente();
  const r = await c.post('configurar', { secreto: 'secreto-de-prueba', nombre: 'Diego', email: 'd@n.cl', clave: 'claveDiego123' });
  assert.match(r.setCookie, /HttpOnly/);
  assert.match(r.setCookie, /Secure/);
  assert.match(r.setCookie, /SameSite=Strict/);
  assert.match(r.setCookie, /Max-Age=2592000/);
});

test('nunca se guarda ni se devuelve la clave en texto plano', async () => {
  await configurar();
  const fila = await env.DB.prepare('SELECT * FROM cuentas').first();
  assert.notEqual(fila.hash, 'claveDiego123');
  assert.equal(fila.hash.length, 64);
  assert.equal(fila.sal.length, 32);
  const est = await cliente().post('entrar', { email: 'diego@naama.cl', clave: 'claveDiego123' });
  assert.equal(est.data.cuenta.hash, undefined);
  assert.equal(est.data.cuenta.sal, undefined);
});

test('escrituras sin el encabezado x-naama o desde otro sitio se rechazan', async () => {
  const c = cliente();
  const sinHeader = await c.post('configurar', { secreto: 'secreto-de-prueba', nombre: 'D', email: 'd@n.cl', clave: '12345678' }, { headers: { 'x-naama': '0' } });
  assert.equal(sinHeader.status, 403);
  const otroSitio = await c.post('configurar', { secreto: 'secreto-de-prueba', nombre: 'D', email: 'd@n.cl', clave: '12345678' }, { headers: { Origin: 'https://malo.com' } });
  assert.equal(otroSitio.status, 403);
});

test('entrar: clave mala da 401 y tras 5 intentos bloquea ese correo', async () => {
  await configurar();
  const c = cliente('9.9.9.9');
  for (let i = 0; i < 5; i++) assert.equal((await c.post('entrar', { email: 'diego@naama.cl', clave: 'mala' })).status, 401);
  assert.equal((await c.post('entrar', { email: 'diego@naama.cl', clave: 'claveDiego123' })).status, 429);
  // El correo inexistente responde igual que una clave mala
  assert.equal((await cliente('8.8.8.8').post('entrar', { email: 'nadie@naama.cl', clave: 'x' })).status, 401);
});

test('Administración crea cuentas con clave temporal y la persona debe crear la suya', async () => {
  const admin = await configurar();
  const r = await admin.post('cuentas', { nombre: 'Gaby', email: 'gaby@naama.cl', rol: 'socia', extras: [] });
  assert.equal(r.status, 201);
  assert.match(r.data.claveTemporal, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
  assert.equal(r.data.cuenta.debeCambiar, true);

  const gaby = cliente('3.3.3.3');
  const e = await gaby.post('entrar', { email: 'gaby@naama.cl', clave: r.data.claveTemporal });
  assert.equal(e.status, 200);
  assert.equal(e.data.cuenta.debeCambiar, true);
  // Mientras no cambie la clave, no puede usar nada más
  assert.equal((await gaby.post('clave', { actual: 'otra', nueva: 'nuevaClave1' })).status, 401);
  assert.equal((await gaby.post('clave', { actual: r.data.claveTemporal, nueva: 'corta' })).status, 400);
  assert.equal((await gaby.post('clave', { actual: r.data.claveTemporal, nueva: 'nuevaClave1' })).status, 200);
  const est = await gaby.pedir('estado');
  assert.equal(est.data.cuenta.debeCambiar, false);
});

test('Gaby (socia) no ve plata ni caja ni cuentas; Vivy (dueña) ve todo menos cuentas', async () => {
  const admin = await configurar();
  const g = await admin.post('cuentas', { nombre: 'Gaby', email: 'gaby@naama.cl', rol: 'socia', extras: [] });
  const v = await admin.post('cuentas', { nombre: 'Vivy', email: 'vivy@naama.cl', rol: 'duena', extras: [] });
  assert.deepEqual(g.data.cuenta.permisos, []);
  assert.ok(v.data.cuenta.permisos.includes('finanzas'));
  assert.ok(v.data.cuenta.permisos.includes('caja'));
  assert.ok(!v.data.cuenta.permisos.includes('cuentas'));

  const gaby = cliente('4.4.4.4');
  await gaby.post('entrar', { email: 'gaby@naama.cl', clave: g.data.claveTemporal });
  await gaby.post('clave', { actual: g.data.claveTemporal, nueva: 'gabyClave1' });
  assert.equal((await gaby.pedir('cuentas')).status, 403);
  assert.equal((await gaby.post('cuentas', { nombre: 'X', email: 'x@x.cl', rol: 'admin' })).status, 403);
});

test('permisos extra por persona y validación de roles', async () => {
  const admin = await configurar();
  const val = await admin.post('cuentas', { nombre: 'Valeria', email: 'vale@naama.cl', rol: 'equipo', extras: ['insumos'] });
  assert.deepEqual(val.data.cuenta.permisos, ['insumos']);
  assert.equal((await admin.post('cuentas', { nombre: 'X', email: 'x@naama.cl', rol: 'jefa' })).status, 400);
  assert.equal((await admin.post('cuentas', { nombre: 'X', email: 'x@naama.cl', rol: 'equipo', extras: ['todo'] })).status, 400);
  assert.equal((await admin.post('cuentas', { nombre: 'Vale 2', email: 'VALE@naama.cl', rol: 'equipo' })).status, 409);
});

test('desactivar cierra la sesión; restablecer clave invalida la anterior', async () => {
  const admin = await configurar();
  const k = await admin.post('cuentas', { nombre: 'Kata', email: 'kata@naama.cl', rol: 'equipo' });
  const id = k.data.cuenta.id;
  const kata = cliente('5.5.5.5');
  await kata.post('entrar', { email: 'kata@naama.cl', clave: k.data.claveTemporal });
  assert.ok((await kata.pedir('estado')).data.cuenta);

  const rest = await admin.post(`cuentas/${id}/restablecer`, {});
  assert.equal(rest.status, 200);
  assert.equal((await kata.pedir('estado')).data.cuenta, null, 'la sesión vieja se cierra');
  assert.equal((await cliente('6.6.6.6').post('entrar', { email: 'kata@naama.cl', clave: k.data.claveTemporal })).status, 401);
  await kata.post('entrar', { email: 'kata@naama.cl', clave: rest.data.claveTemporal });
  assert.ok((await kata.pedir('estado')).data.cuenta);

  await admin.post(`cuentas/${id}`, { activa: false });
  assert.equal((await kata.pedir('estado')).data.cuenta, null);
  assert.equal((await cliente('7.7.7.7').post('entrar', { email: 'kata@naama.cl', clave: rest.data.claveTemporal })).status, 401);
});

test('nadie puede quitarse su propio acceso de Administración', async () => {
  const admin = await configurar();
  const yo = (await admin.pedir('estado')).data.cuenta;
  assert.equal((await admin.post(`cuentas/${yo.id}`, { rol: 'equipo' })).status, 400);
  assert.equal((await admin.post(`cuentas/${yo.id}`, { activa: false })).status, 400);
});

test('salir borra la sesión', async () => {
  const admin = await configurar();
  await admin.post('salir', {});
  assert.equal((await admin.pedir('estado')).data.cuenta, null);
  assert.equal((await admin.pedir('cuentas')).status, 401);
});

test('lista de cuentas marca quién entró hoy (hora de Chile)', async () => {
  const admin = await configurar();
  await admin.post('cuentas', { nombre: 'Allison', email: 'allison@naama.cl', rol: 'admin' });
  const r = await admin.pedir('cuentas');
  assert.equal(r.status, 200);
  const diego = r.data.cuentas.find((c) => c.nombre === 'Diego');
  const allison = r.data.cuentas.find((c) => c.nombre === 'Allison');
  assert.equal(diego.entroHoy, true);
  assert.equal(allison.entroHoy, false);
  assert.match(r.data.hoy, /^\d{4}-\d{2}-\d{2}$/);
});

/* ── Clientas ── */
import { limpiarNombre, normalizarTelefono, leerVcf, mostrarTelefono } from '../src/portal/contactos.js';

test('limpia nombres de contactos guardados como «Clienta …»', () => {
  assert.deepEqual(limpiarNombre('Clienta María uñas 💅'), { nombre: 'María', nota: 'uñas' });
  assert.deepEqual(limpiarNombre('cliente JAVIERA soto (balayage)'), { nombre: 'Javiera Soto', nota: 'balayage' });
  assert.deepEqual(limpiarNombre('Carmen Gloria - Naamá'), { nombre: 'Carmen Gloria', nota: '' });
  assert.equal(limpiarNombre('Clienta 2').nombre, '');
});

test('normaliza teléfonos chilenos', () => {
  assert.equal(normalizarTelefono('9 1234 5678'), '+56912345678');
  assert.equal(normalizarTelefono('+56 9 1234-5678'), '+56912345678');
  assert.equal(normalizarTelefono('56912345678'), '+56912345678');
  assert.equal(normalizarTelefono('(09) 1234 5678'), '+56912345678');
  assert.equal(normalizarTelefono('12345678'), '+56912345678');
  assert.equal(normalizarTelefono('123'), null);
  assert.equal(mostrarTelefono('+56912345678'), '+56 9 1234 5678');
});

test('lee un archivo .vcf del iPhone', () => {
  const vcf = 'BEGIN:VCARD\r\nVERSION:3.0\r\nN:Clienta;Ana;;;\r\nFN:Ana Clienta Uñas\r\nTEL;type=CELL;type=VOICE;type=pref:+56 9 8765 4321\r\nEND:VCARD\r\nBEGIN:VCARD\r\nVERSION:3.0\r\nFN:Sin Fono\r\nEND:VCARD\r\n';
  assert.deepEqual(leerVcf(vcf), [{ original: 'Ana Clienta Uñas', telefono: '+56 9 8765 4321' }]);
});

const crearEquipo = async () => {
  const admin = await configurar();
  const g = await admin.post('cuentas', { nombre: 'Gaby', email: 'gaby@naama.cl', rol: 'socia' });
  const gaby = cliente('4.4.4.4');
  await gaby.post('entrar', { email: 'gaby@naama.cl', clave: g.data.claveTemporal });
  await gaby.post('clave', { actual: g.data.claveTemporal, nueva: 'gabyClave1' });
  return { admin, gaby };
};

test('Gaby sube una clienta pero no ve números; Administración sí', async () => {
  const { admin, gaby } = await crearEquipo();
  const r = await gaby.post('clientas', { contactos: [{ nombre: 'Clienta Fernanda uñas', telefono: '9 1111 2222' }], origen: 'contacto' });
  assert.equal(r.status, 201);
  assert.equal(r.data.creadas, 1);
  const vistaGaby = await gaby.pedir('clientas');
  assert.equal(vistaGaby.data.verNumeros, false);
  assert.equal(vistaGaby.data.clientas[0].nombre, 'Fernanda');
  assert.equal(vistaGaby.data.clientas[0].telefono, undefined);
  const vistaAdmin = await admin.pedir('clientas');
  assert.equal(vistaAdmin.data.clientas[0].telefono, '+56911112222');
  assert.equal(vistaAdmin.data.clientas[0].nota, 'uñas');
  // Gaby no puede importar listas ni editar
  assert.equal((await gaby.post('clientas', { contactos: [{ nombre: 'A', telefono: '911112223' }, { nombre: 'B', telefono: '911112224' }] })).status, 403);
  assert.equal((await gaby.post(`clientas/${vistaAdmin.data.clientas[0].id}`, { nombre: 'X' })).status, 403);
});

test('importar lista: salta repetidas e inválidas', async () => {
  const { admin } = await crearEquipo();
  await admin.post('clientas', { contactos: [{ nombre: 'Ana', telefono: '+56 9 3333 4444' }] });
  const r = await admin.post('clientas', {
    origen: 'archivo',
    contactos: [
      { nombre: 'Clienta Ana', telefono: '933334444' },
      { nombre: 'Bea cejas', telefono: '955556666' },
      { nombre: 'Bea otra vez', telefono: '+56955556666' },
      { nombre: 'Sin número', telefono: '12' },
      ...Array.from({ length: 120 }, (_, i) => ({ nombre: `Clienta ${String.fromCharCode(65 + (i % 26))}ita`, telefono: `97${String(i).padStart(7, '0')}` })),
    ],
  });
  assert.equal(r.status, 201);
  assert.equal(r.data.creadas, 121);
  assert.equal(r.data.repetidas, 2);
  assert.equal(r.data.invalidas, 1);
  const lista = await admin.pedir('clientas');
  assert.equal(lista.data.clientas.length, 122);
});

test('«Vino hoy» anota una visita por día y calcula hace cuánto no viene', async () => {
  const { admin, gaby } = await crearEquipo();
  await gaby.post('clientas', { contactos: [{ nombre: 'Rosa', telefono: '922223333' }] });
  const id = (await gaby.pedir('clientas')).data.clientas[0].id;
  const a = await gaby.post(`clientas/${id}/visita`, { fecha: '2026-09-01' });
  assert.equal(a.data.clienta.visitas, 1);
  assert.ok(a.data.clienta.diasSinVenir > 30);
  const b = await gaby.post(`clientas/${id}/visita`, {});
  assert.equal(b.data.clienta.diasSinVenir, 0);
  assert.equal(b.data.clienta.visitas, 2);
  const c = await admin.post(`clientas/${id}/visita`, {});
  assert.equal(c.data.yaEstaba, true);
  assert.equal(c.data.clienta.visitas, 2);
  assert.equal((await gaby.post(`clientas/${id}/visita`, { fecha: '2999-01-01' })).status, 400);
  const v = await admin.pedir(`clientas/${id}/visitas`);
  assert.equal(v.data.visitas.length, 2);
  assert.equal(v.data.visitas[0].anotadaPor, 'Gaby');
});

/* ── Insumos y compras ── */
const FOTO = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=';

test('insumos: crear con foto, anotar uso con la pesa y descontar stock', async () => {
  const { admin, gaby } = await crearEquipo();
  const r = await gaby.post('insumos', { nombre: 'Decolorante', marca: 'Wella', categoria: 'Color', unidad: 'g', tamano: 500, envases: 2, minimo: 1, costo: 20000, foto: FOTO });
  assert.equal(r.status, 201);
  assert.equal(r.data.producto.stock, 1000);
  assert.equal(r.data.producto.costo, undefined, 'Gaby no ve costos');
  const id = r.data.producto.id;
  const foto = await manejar(new Request(`${BASE}insumos/foto/${r.data.producto.fotoId}`, { headers: { Cookie: gaby.cookie } }), env);
  assert.equal(foto.headers.get('Content-Type'), 'image/webp');
  // Gaby no puede poner precios: lo hace Administración.
  assert.equal((await admin.post(`insumos/${id}`, { costo: 20000 })).status, 200);

  assert.equal((await gaby.post('insumos/uso', { servicio: 'Balayage', items: [{ productoId: id, cantidad: 60 }] })).status, 200);
  await gaby.post('insumos/uso', { servicio: 'Balayage', items: [{ productoId: id, cantidad: '40' }] });
  const lista = await admin.pedir('insumos');
  const p = lista.data.productos[0];
  assert.equal(p.stock, 900);
  assert.equal(p.envases, 1.8);
  assert.equal(p.consumo30, 100);
  assert.equal(p.costo, 20000, 'Administración sí ve costos');

  const datos = await admin.pedir('insumos-datos');
  assert.equal(datos.data.porServicio[0].servicio, 'Balayage');
  assert.equal(datos.data.porServicio[0].veces, 2);
  assert.equal(datos.data.porServicio[0].productos[0].promedio, 50);
  assert.equal(datos.data.porServicio[0].costoPromedio, 2000); // 50 g × $40/g
  assert.equal((await gaby.pedir('insumos-datos')).status, 403);

  assert.equal((await gaby.post('insumos/uso', { servicio: 'X', items: [{ productoId: id, cantidad: 0 }] })).status, 400);
  assert.equal((await gaby.post(`insumos/${id}/ajuste`, { envases: 3 })).status, 403);
  assert.equal((await admin.post(`insumos/${id}/ajuste`, { envases: 3 })).status, 200);
  assert.equal((await admin.pedir('insumos')).data.productos[0].stock, 1500);
});

test('compras: Gaby pide, Administración marca comprado y suma stock', async () => {
  const { admin, gaby } = await crearEquipo();
  const p = (await admin.post('insumos', { nombre: 'Cera', unidad: 'g', tamano: 800, envases: 0, minimo: 1 })).data.producto;
  assert.equal(p.bajo, true);
  assert.equal((await gaby.post('compras', { productoId: p.id, urgente: true })).status, 201);
  assert.equal((await gaby.post('compras', { productoId: p.id })).data.yaEstaba, true);
  await gaby.post('compras', { texto: 'Algodón', cantidad: '2 bolsas' });
  const lista = await gaby.pedir('compras');
  assert.equal(lista.data.pedidos.length, 2);
  assert.equal(lista.data.puedeResolver, false);
  const pedido = lista.data.pedidos.find((x) => x.productoId === p.id);
  assert.equal(pedido.urgente, true);
  assert.equal((await gaby.post(`compras/${pedido.id}`, { estado: 'comprado' })).status, 403);
  assert.equal((await admin.post(`compras/${pedido.id}`, { estado: 'comprado', monto: 29100, envases: 2 })).status, 200);
  const prod = (await admin.pedir('insumos')).data.productos.find((x) => x.id === p.id);
  assert.equal(prod.stock, 1600);
  const vista = await gaby.pedir('compras');
  assert.equal(vista.data.pedidos.find((x) => x.id === pedido.id).monto, undefined, 'Gaby no ve el monto');
});

test('tonos y ventas: variantes del mismo tinte y «Vendí uno»', async () => {
  const { admin, gaby } = await crearEquipo();
  const a = (await admin.post('insumos', { nombre: 'Tinte Igora', marca: 'Schwarzkopf', categoria: 'Color', unidad: 'g', tamano: 60, envases: 3, variante: '7.1 Rubio ceniza' })).data.producto;
  const b = (await admin.post('insumos', { nombre: 'Tinte Igora', marca: 'Schwarzkopf', categoria: 'Color', unidad: 'g', tamano: 60, envases: 2, variante: '9.0' })).data.producto;
  assert.equal(a.variante, '7.1 Rubio ceniza');
  await gaby.post('insumos/uso', { servicio: 'Tintura', items: [{ productoId: a.id, cantidad: 30 }, { productoId: b.id, cantidad: 15 }] });
  const ps = (await admin.pedir('insumos')).data.productos;
  assert.equal(ps.find((x) => x.id === a.id).stock, 150);
  assert.equal(ps.find((x) => x.id === b.id).stock, 105);
  const s = (await admin.post('insumos', { nombre: 'Protector térmico', unidad: 'u', tamano: 1, envases: 10, uso: 'venta', precioVenta: 17999 })).data.producto;
  assert.equal(s.precioVenta, 17999, 'el precio de venta lo ven todas');
  assert.equal((await gaby.post(`insumos/${a.id}/venta`, { unidades: 1 })).status, 400, 'un producto de trabajo no se vende');
  assert.equal((await gaby.post(`insumos/${s.id}/venta`, { unidades: 2 })).status, 200);
  assert.equal((await admin.pedir('insumos')).data.productos.find((x) => x.id === s.id).stock, 8);
  const d = await admin.pedir('insumos-datos');
  assert.equal(d.data.ventas[0].total, 35998);
  const c = await gaby.post('compras', { productoId: a.id });
  assert.equal(c.status, 201);
  assert.match((await gaby.pedir('compras')).data.pedidos[0].texto, /7\.1/);
});

/* ── Plata ── */
test('plata: solo finanzas, lee pagos de Mercado Pago y calcula disponible', async () => {
  const { admin, gaby } = await crearEquipo();
  assert.equal((await gaby.pedir('plata')).status, 403, 'Gaby no ve la plata');
  const sinLlave = await admin.pedir('plata');
  assert.equal(sinLlave.data.conectado, false);

  const ahora = new Date().toISOString();
  env.MP_ACCESS_TOKEN = 'TEST-llave';
  env.MP_FETCH = async (url, opciones) => {
    assert.equal(opciones.headers.Authorization, 'Bearer TEST-llave');
    if (url.endsWith('/users/me')) return new Response(JSON.stringify({ id: 99 }));
    assert.match(url, /payments\/search/);
    return new Response(
      JSON.stringify({
        results: [
          { id: 1, status: 'approved', date_created: ahora, date_approved: ahora, transaction_amount: 30000, fee_details: [{ amount: 1050 }], transaction_details: { net_received_amount: 28950 }, money_release_status: 'pending', money_release_date: ahora, payment_type_id: 'credit_card' },
          { id: 2, status: 'approved', date_created: ahora, date_approved: ahora, transaction_amount: 10000, fee_details: [{ amount: 350 }], transaction_details: { net_received_amount: 9650 }, money_release_status: 'released', payment_type_id: 'debit_card' },
          { id: 3, status: 'rejected', date_created: ahora, transaction_amount: 5000, fee_details: [] },
          { id: 4, status: 'approved', collector_id: 555, date_created: ahora, date_approved: ahora, transaction_amount: 14990, fee_details: [], payment_type_id: 'account_money' },
          { id: 6, status: 'approved', operation_type: 'account_fund', collector_id: 99, date_created: ahora, date_approved: ahora, transaction_amount: 20000, fee_details: [], payment_type_id: 'bank_transfer', money_release_status: 'released' },
          { id: 7, status: 'approved', collector_id: 555, date_created: ahora, date_approved: ahora, transaction_amount: 900000, description: 'Arriendo local', fee_details: [], payment_type_id: 'account_money' },
          { id: 8, status: 'approved', collector_id: 555, date_created: ahora, date_approved: ahora, transaction_amount: 49809, description: 'Enel', fee_details: [], payment_type_id: 'account_money' },
          { id: 5, status: 'authorized', collector_id: 99, date_created: ahora, transaction_amount: 5500, fee_details: [], payment_type_id: 'account_money' },
        ],
      }),
    );
  };
  await admin.post('plata/saldo', { monto: '1.500.000' });
  await admin.post('plata/compromisos', { nombre: 'Arriendo', monto: '900.000', dia: 28 });
  await admin.post('plata/compromisos', { nombre: 'Luz (Enel)', monto: '80.000', dia: 10 });
  const r = await admin.pedir('plata');
  assert.equal(r.data.conectado, true);
  assert.equal(r.data.hoyMP.bruto, 60000);
  assert.equal(r.data.hoyMP.comision, 1400);
  assert.equal(r.data.hoyMP.neto, 58600);
  assert.equal(r.data.porLiberar.total, 28950);
  assert.equal(r.data.disponible, 1500000, 'el arriendo pagado por MP se marca solo');
  assert.equal(r.data.compromisos.find((c) => c.nombre === 'Arriendo').pagado, true);
  const luz = r.data.compromisos.find((c) => c.nombre.startsWith('Luz'));
  assert.equal(luz.pagado, true, 'se reconoce por el nombre aunque el monto cambie');
  assert.equal(luz.pagadoMonto, 49809);
  assert.equal(r.data.salidas.length, 3);
  assert.equal(r.data.porDia.length, 14);
  assert.deepEqual(r.data.ultimos.map((p) => p.id).sort(), [1, 2, 6]);
  // Inyecciones: compra de 3 por $102.552; se cobra una en $120.000 → para Vivy la diferencia.
  const cv = r.data.salidas.find((x) => x.id === 7);
  assert.ok(cv);
  await admin.post('plata/inyecciones', { costo: 102552, cantidad: 3, detalle: 'Cruz Verde' });
  let iny = (await admin.pedir('plata')).data;
  assert.equal(iny.inyResumen.porReponer, 102552);
  await admin.post(`plata/inyecciones/${iny.inyecciones[0].id}`, { cobrado: 120000, clienta: 'Naty' });
  iny = (await admin.pedir('plata')).data;
  assert.equal(iny.inyResumen.paraVivy, 120000 - 34184);
  assert.equal(iny.inyResumen.porReponer, 68368);
  const otra = await admin.post('plata/compromisos', { nombre: 'arriendo', monto: '900.000', dia: 28 });
  assert.equal(otra.status, 409);
  const arriendo = r.data.compromisos.find((c) => c.nombre === 'Arriendo');
  await admin.post(`plata/compromisos/${arriendo.id}`, { pagado: false });
  assert.equal((await admin.pedir('plata')).data.disponible, 600000, 'si lo desmarcan no vuelve a marcarse solo');
  await admin.post(`plata/compromisos/${arriendo.id}`, { pagado: true });
  assert.equal((await admin.pedir('plata')).data.disponible, 1500000);
});

/** Crea una cuenta y entra con ella (ya con clave propia). */
const crearYEntrar = async (admin, nombre, rol, ip) => {
  const email = `${nombre.toLowerCase()}@naama.cl`;
  const r = await admin.post('cuentas', { nombre, email, rol, extras: [] });
  const c = cliente(ip);
  await c.post('entrar', { email, clave: r.data.claveTemporal });
  await c.post('clave', { actual: r.data.claveTemporal, nueva: `${nombre}Clave123` });
  return c;
};

test('anotar servicios: se guardan, el Apps Script viene a buscar la fila y queda en la planilla', async () => {
  const admin = await configurar();
  const gaby = await crearYEntrar(admin, 'Gaby', 'socia', '5.5.5.5');
  assert.equal((await gaby.pedir('servicios')).status, 403);

  // Sin planilla conectada: queda guardado y pendiente.
  let r = await admin.post('servicios', { clienta: 'Rosita Jara', medio: 'Mercado Pago', items: [{ profesional: 'GABY - MANICURISTA', servicio: 'Manos', monto: '23.000' }] });
  assert.equal(r.status, 201);
  assert.equal(r.data.servicios[0].estado, 'pendiente');
  assert.equal(r.data.servicios[0].comision, 0.5);

  assert.equal((await admin.post('planilla/conectar', { url: 'https://evil.example/exec' })).status, 400);
  assert.equal((await admin.post('planilla/conectar', { url: 'https://script.google.com/macros/s/AKfycbx_abcdefghijklmnopqrstuvwxyz/exec' })).status, 200);

  // El «Apps Script» de prueba: recibe solo el código y pide la fila al portal, sin sesión.
  const filas = [];
  env.PLANILLA_FETCH = async (url, opciones) => {
    assert.match(url, /script\.google\.com/);
    const { token } = JSON.parse(opciones.body);
    assert.match(token, /^[0-9a-f]{64}$/);
    const fila = await cliente('9.9.9.9').pedir(`planilla/fila/${token}`);
    assert.equal(fila.status, 200);
    filas.push(fila.data.fila);
    return new Response(JSON.stringify({ ok: true, hoja: 'INGRESO NOV 26', fila: 54 + filas.length }));
  };
  r = await admin.post('servicios/reintentar');
  assert.equal(r.data.listos, 1);
  assert.equal(filas[0].maquina, 23000);
  assert.equal(filas[0].efectivo, '');

  r = await admin.post('servicios', {
    clienta: 'Naty',
    medio: 'Transferencia',
    items: [
      { profesional: 'VALERIA - ESTILISTA', servicio: 'Color', monto: 55000 },
      { profesional: 'VALERIA - ESTILISTA', servicio: 'Corte', monto: 16000, propina: 2000 },
    ],
  });
  assert.equal(r.data.servicios.length, 2);
  assert.ok(r.data.servicios.every((x) => x.estado === 'en_planilla'));
  assert.equal(r.data.servicios[0].comision, 0.4, 'Valeria: color al 40%');
  assert.equal(r.data.servicios[1].comision, 0.5, 'Valeria: corte al 50%');
  assert.equal(filas[2].propina, 2000);
  assert.equal(filas[1].efectivo, 55000);

  // Ya en planilla: el código no vuelve a servir.
  const usados = await env.DB.prepare('SELECT token FROM servicios').all();
  assert.equal((await cliente('9.9.9.9').pedir(`planilla/fila/${usados.results[0].token}`)).status, 404);
  assert.equal((await cliente('9.9.9.9').pedir(`planilla/fila/${'0'.repeat(64)}`)).status, 404);

  const lista = await admin.pedir('servicios');
  assert.equal(lista.data.servicios.length, 3);
  assert.equal(lista.data.pendientes, 0);
});

test('cierre de caja: compara lo anotado con Mercado Pago y el efectivo contado', async () => {
  const admin = await configurar();
  env.MP_ACCESS_TOKEN = 'TEST';
  const ahora = new Date().toISOString();
  env.MP_FETCH = async (url) => {
    if (url.endsWith('/users/me')) return new Response(JSON.stringify({ id: 1 }));
    return new Response(
      JSON.stringify({
        results: [
          { id: 1, collector_id: 1, status: 'approved', date_created: ahora, date_approved: ahora, transaction_amount: 23000, fee_details: [{ amount: 600 }], payment_type_id: 'debit_card' },
          { id: 2, collector_id: 1, status: 'approved', operation_type: 'account_fund', date_created: ahora, date_approved: ahora, transaction_amount: 16000, fee_details: [], payment_type_id: 'bank_transfer' },
        ],
      }),
    );
  };
  await admin.post('servicios', { clienta: 'A', medio: 'Mercado Pago', items: [{ profesional: 'GABY - MANICURISTA', servicio: 'Manos', monto: 23000 }] });
  await admin.post('servicios', { clienta: 'B', medio: 'Transferencia', items: [{ profesional: 'VIVY - MASOTERAPEUTA', servicio: 'Corte', monto: 16000 }] });
  await admin.post('servicios', { clienta: 'C', medio: 'Efectivo', items: [{ profesional: 'GABY - MANICURISTA', servicio: 'Bozo', monto: 3500 }] });
  const c = await admin.pedir('caja');
  assert.equal(c.data.mp.maquina, 23000);
  assert.equal(c.data.mp.transferencias, 16000);
  assert.equal(c.data.anotado.Efectivo, 3500);
  let r = await admin.post('caja', { efectivo: 3500 });
  assert.equal(r.data.cierre.cuadra, true);
  r = await admin.post('caja', { efectivo: 1000, nota: 'faltan' });
  assert.equal(r.data.cierre.cuadra, false);
  assert.equal(r.data.cierre.difEfectivo, -2500);
  assert.equal((await admin.pedir('caja')).data.anteriores.length, 1);
});

test('disponibilidad: cada una marca sus días y todas ven al equipo', async () => {
  const admin = await configurar();
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '6.6.6.6');
  const d = await kata.pedir('disponibilidad');
  assert.equal(d.data.dias.length, 14);
  assert.ok(d.data.dias.every((f) => new Date(`${f}T12:00:00Z`).getUTCDay() !== 0), 'sin domingos');
  assert.equal((await kata.post('disponibilidad', { fechas: d.data.dias.slice(0, 2), estado: 'manana' })).status, 200);
  assert.equal((await kata.post('disponibilidad', { fecha: '2020-01-01', estado: 'todo' })).status, 400);
  assert.equal((await kata.post('disponibilidad', { fecha: d.data.dias[0], estado: 'cualquiera' })).status, 400);
  const vista = await admin.pedir('disponibilidad');
  const k = vista.data.equipo.find((p) => p.nombre === 'Kata');
  assert.equal(k.marcas[d.data.dias[0]].estado, 'manana');
  await kata.post('disponibilidad', { fecha: d.data.dias[0], estado: '' });
  assert.equal((await kata.pedir('disponibilidad')).data.yo.marcas[d.data.dias[0]], undefined);
});

test('Mi mes: Gaby anota lo suyo, no ve lo de otras, y Administración lo cruza con lo anotado', async () => {
  const admin = await configurar();
  const gaby = await crearYEntrar(admin, 'Gaby', 'socia', '7.7.7.7');
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '8.8.8.8');
  await gaby.post('mi-mes', { servicio: 'Manos', clienta: 'Rosita', monto: '23.000' });
  await gaby.post('mi-mes', { servicio: 'Pedicure', clienta: 'Ely', monto: 25000 });
  await gaby.post('mi-mes', { servicio: 'Bozo', clienta: 'Rosita', monto: 3500 });
  await kata.post('mi-mes', { servicio: 'Manos', monto: 21000 });
  await admin.post('servicios', { clienta: 'Rosita Jara', medio: 'Efectivo', items: [{ profesional: 'GABY - MANICURISTA', servicio: 'Manos', monto: 23000 }] });
  await admin.post('servicios', { clienta: 'Olga', medio: 'Efectivo', items: [{ profesional: 'GABY - MANICURISTA', servicio: 'Bozo', monto: 3500 }] });

  const suyo = await gaby.pedir('mi-mes');
  assert.equal(suyo.data.servicios.length, 3);
  assert.equal(suyo.data.total, 51500);
  assert.equal(suyo.data.cruce, undefined, 'ella no ve el cruce');
  const idKata = (await admin.pedir('mi-mes')).data.equipo.find((p) => p.nombre === 'Kata').id;
  assert.equal((await gaby.pedir(`mi-mes?cuenta=${idKata}`)).status, 403);

  const idGaby = (await admin.pedir('mi-mes')).data.equipo.find((p) => p.nombre === 'Gaby').id;
  const cruce = (await admin.pedir(`mi-mes?cuenta=${idGaby}`)).data.cruce;
  assert.equal(cruce.filas.find((f) => f.servicio === 'Manos').coincide.servicio, 'Manos', 'no se confunde con el bozo de la misma clienta');
  assert.equal(cruce.filas.find((f) => f.servicio === 'Bozo').coincide.clienta, 'Olga', 'mismo monto y servicio, aunque escriba otro nombre');
  assert.equal(cruce.filas.find((f) => f.servicio === 'Pedicure').coincide, null);
  assert.equal(cruce.soloNuestros.length, 0);

  const mio = suyo.data.servicios.find((x) => x.servicio === 'Pedicure');
  assert.equal((await kata.post(`mi-mes/${mio.id}`, { borrar: true })).status, 404);
  assert.equal((await gaby.post(`mi-mes/${mio.id}`, { borrar: true })).status, 200);
});

test('Vivy ve los servicios pero no los anota ni borra; Gaby no los ve', async () => {
  const admin = await configurar();
  const vivy = await crearYEntrar(admin, 'Vivy', 'duena', '11.1.1.1');
  const gaby = await crearYEntrar(admin, 'Gaby', 'socia', '11.1.1.2');
  const r = await admin.post('servicios', { clienta: 'Ana', medio: 'Efectivo', items: [{ profesional: 'GABY - MANICURISTA', servicio: 'Manos', monto: 23000 }] });
  const v = await vivy.pedir('servicios');
  assert.equal(v.status, 200);
  assert.equal(v.data.puedeEditar, false);
  assert.equal(v.data.servicios.length, 1);
  assert.equal((await vivy.post('servicios', { clienta: 'X', medio: 'Efectivo', items: [{ profesional: 'GABY - MANICURISTA', servicio: 'Manos', monto: 1 }] })).status, 403);
  assert.equal((await vivy.post(`servicios/${r.data.servicios[0].id}`, { borrar: true })).status, 403);
  assert.equal((await gaby.pedir('servicios')).status, 403);
  assert.equal((await vivy.pedir('caja')).status, 200, 'Vivy sí hace la caja');
});

test('caja: Vivy suma tarjeta, transferencias y efectivo por separado', async () => {
  const admin = await configurar();
  env.MP_ACCESS_TOKEN = 'TEST';
  const ahora = new Date().toISOString();
  env.MP_FETCH = async (url) => {
    if (url.endsWith('/users/me')) return new Response(JSON.stringify({ id: 1 }));
    return new Response(
      JSON.stringify({
        results: [
          { id: 1, collector_id: 1, status: 'approved', date_created: ahora, date_approved: ahora, transaction_amount: 50000, fee_details: [], payment_type_id: 'credit_card' },
          { id: 2, collector_id: 1, status: 'approved', date_created: ahora, date_approved: ahora, transaction_amount: 30000, fee_details: [], payment_type_id: 'bank_transfer' },
        ],
      }),
    );
  };
  let r = await admin.post('caja', { tarjeta: '50.000', transferencia: '30000', efectivo: 12000 });
  assert.equal(r.data.cierre.cuadra, true);
  assert.equal(r.data.cierre.totalContado, 92000);
  r = await admin.post('caja', { tarjeta: 45000, transferencia: 30000, efectivo: 12000 });
  assert.equal(r.data.cierre.cuadra, false);
  assert.equal(r.data.cierre.difMaquina, -5000);
});

test('ficha de clienta: alergias, cumpleaños y fórmulas; «te toca» y cumpleaños de la semana', async () => {
  const admin = await configurar();
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '12.1.1.1');
  await admin.post('clientas', { contactos: [{ nombre: 'Rosita Jara', telefono: '+56911112222' }], origen: 'contacto' });
  const c = (await admin.pedir('clientas')).data.clientas[0];
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  const cumple = hoy.slice(5);
  assert.equal((await kata.post(`clientas/${c.id}/ficha`, { cumple: '13-45' })).status, 400);
  assert.equal((await kata.post(`clientas/${c.id}/ficha`, { cumple, alergias: 'Amoníaco', preferencias: 'Té verde' })).status, 200);
  assert.equal((await kata.post(`clientas/${c.id}/formulas`, { texto: '7.1 + 20 vol, 45 g' })).status, 201);
  const f = await kata.pedir(`clientas/${c.id}/ficha`);
  assert.equal(f.data.ficha.alergias, 'Amoníaco');
  assert.equal(f.data.formulas.length, 1);
  const cumples = await kata.pedir('cumpleanos');
  assert.equal(cumples.data.cumples[0].dias, 0);
  assert.equal(cumples.data.cumples[0].telefono, undefined, 'sin números para el equipo');

  // Vino hace 25 días a hacerse las manos: le toca (cada 21).
  const hace25 = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(Date.now() - 25 * 86400000));
  await admin.post('servicios', { fecha: hace25, clienta: 'Rosita Jara', clientaId: c.id, medio: 'Efectivo', items: [{ profesional: 'GABY - MANICURISTA', servicio: 'Manos', monto: 23000 }] });
  assert.equal((await kata.pedir('te-toca')).status, 403);
  let t = await admin.pedir('te-toca');
  assert.equal(t.data.toca.length, 1);
  assert.equal(t.data.toca[0].cada, 21);
  assert.equal(t.data.cumples.length, 1);
  await admin.post(`te-toca/${c.id}`, { tipo: 'toca' });
  t = await admin.pedir('te-toca');
  assert.equal(t.data.toca.length, 0, 'ya avisada: sale de la lista hasta que vuelva');
});

test('aseo: Administración crea tareas por persona y día; cada una marca las suyas', async () => {
  const admin = await configurar();
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '13.1.1.1');
  const gaby = await crearYEntrar(admin, 'Gaby', 'socia', '13.1.1.2');
  const idKata = (await admin.pedir('cuentas')).data.cuentas.find((x) => x.nombre === 'Kata').id;
  const todos = [0, 1, 2, 3, 4, 5, 6];
  assert.equal((await kata.post('tareas', { texto: 'X', dias: todos })).status, 403);
  await admin.post('tareas', { texto: 'Esterilizar alicates', cuentaId: idKata, dias: todos });
  await admin.post('tareas', { texto: 'Barrer', dias: todos });
  let k = await kata.pedir('tareas');
  assert.equal(k.data.mias.length, 2);
  const g = await gaby.pedir('tareas');
  assert.equal(g.data.mias.length, 1, 'Gaby solo ve «Barrer» como suya');
  const ester = k.data.mias.find((x) => x.texto.startsWith('Ester'));
  assert.equal((await gaby.post(`tareas/${ester.id}/hecha`, {})).status, 403);
  await kata.post(`tareas/${ester.id}/hecha`, {});
  k = await kata.pedir('tareas');
  assert.equal(k.data.mias.find((x) => x.id === ester.id).hecha.por, 'Kata');
});

test('gift cards: crear con código, canjear una sola vez; metas y reseñas', async () => {
  const admin = await configurar();
  const gaby = await crearYEntrar(admin, 'Gaby', 'socia', '14.1.1.1');
  assert.equal((await gaby.pedir('giftcards')).status, 403);
  assert.equal((await admin.post('giftcards', { para: 'Ana' })).status, 400);
  const r = await admin.post('giftcards', { para: 'Ana', de: 'Tomás', monto: '30.000', diseno: 'arcilla', mensaje: 'Para ti' });
  assert.equal(r.status, 201);
  assert.match(r.data.giftcard.codigo, /^NAAMA-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(r.data.giftcard.monto, 30000);
  const id = r.data.giftcard.id;
  assert.equal((await admin.post(`giftcards/${id}`, { accion: 'canjear' })).data.giftcard.estado, 'canjeada');
  assert.equal((await admin.post(`giftcards/${id}`, { accion: 'canjear' })).status, 409);

  await gaby.post('mi-mes/meta', { monto: '400.000' });
  await gaby.post('mi-mes', { servicio: 'Manos', monto: 100000 });
  const m = await gaby.pedir('mi-mes');
  assert.equal(m.data.meta, 400000);
  assert.equal(m.data.total, 100000);
  assert.match((await gaby.pedir('resenas')).data.url, /writereview\?placeid=ChIJ/);
  assert.equal((await gaby.post('resenas', { url: 'https://evil.cl' })).status, 403);
  assert.equal((await admin.pedir('plata/margen')).status, 200);
  assert.equal((await gaby.pedir('plata/margen')).status, 403);
});

test('agenda: horas por persona, choques, avisos de citas nuevas y alergias a la vista', async () => {
  const admin = await configurar();
  const gaby = await crearYEntrar(admin, 'Gaby', 'socia', '15.1.1.1');
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '15.1.1.2');
  const ids = Object.fromEntries((await admin.pedir('cuentas')).data.cuentas.map((x) => [x.nombre, x.id]));
  const manana = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(Date.now() + 86400000));
  await admin.post('clientas', { contactos: [{ nombre: 'Rosita Jara', telefono: '+56911112222' }], origen: 'contacto' });
  const cid = (await admin.pedir('clientas')).data.clientas[0].id;
  await admin.post(`clientas/${cid}/ficha`, { alergias: 'Amoníaco' });

  // Diego agenda a Gaby y a Kata a la misma hora: se puede, son personas distintas.
  let r = await admin.post('agenda', { fecha: manana, hora: '15:00', cuentaId: ids.Gaby, clienta: 'Rosita Jara', servicio: 'Manos' });
  assert.equal(r.status, 201);
  r = await admin.post('agenda', { fecha: manana, hora: '15:00', cuentaId: ids.Kata, clienta: 'Ely', servicio: 'Pedicure' });
  assert.equal(r.status, 201);
  // Pero no dos a la vez con Gaby.
  r = await admin.post('agenda', { fecha: manana, hora: '15:30', cuentaId: ids.Gaby, clienta: 'Otra', servicio: 'Bozo' });
  assert.equal(r.status, 409);
  assert.match(r.data.error, /Rosita/);

  // Gaby ve el aviso de hora nueva; al abrir la agenda queda vista.
  let n = await gaby.pedir('agenda/nuevas');
  assert.equal(n.data.nuevas.length, 1);
  const ag = await gaby.pedir(`agenda?fecha=${manana}`);
  assert.equal(ag.data.citas.length, 2);
  const suya = ag.data.citas.find((c) => c.clienta === 'Rosita Jara');
  assert.equal(suya.alergias, 'Amoníaco');
  assert.equal(suya.minutos, 60);
  assert.equal(suya.telefono, undefined, 'Gaby no ve números');
  n = await gaby.pedir('agenda/nuevas');
  assert.equal(n.data.nuevas.length, 0);
  // Admin sí ve el número (para el recordatorio).
  assert.equal((await admin.pedir(`agenda?fecha=${manana}`)).data.citas.find((c) => c.clienta === 'Rosita Jara').telefono, '+56911112222');

  // Cualquiera puede agendarle a otra (ej.: Valeria anota una hora para Vivy).
  assert.equal((await kata.post('agenda', { fecha: manana, hora: '17:00', cuentaId: ids.Gaby, clienta: 'X' })).status, 201);
  // Choque a la misma hora: 409 con choque=true; con sobrecupo sí entra y queda marcada.
  const ch = await kata.post('agenda', { fecha: manana, hora: '17:00', cuentaId: ids.Gaby, clienta: 'Y' });
  assert.equal(ch.status, 409);
  assert.equal(ch.data.choque, true);
  assert.equal((await kata.post('agenda', { fecha: manana, hora: '17:00', cuentaId: ids.Gaby, clienta: 'Y', sobrecupo: true })).status, 201);
  const sc = (await kata.pedir(`agenda?fecha=${manana}`)).data.citas.filter((c) => c.cuentaId === ids.Gaby && c.hora === '17:00');
  assert.deepEqual(sc.map((c) => c.sobrecupo).sort(), [false, true]);
  assert.equal((await kata.post('agenda', { fecha: manana, hora: '17:00', clienta: 'Mía' })).status, 201);
  await kata.post(`agenda/${suya.id}`, { estado: 'no-vino' }).then((x) => assert.equal(x.status, 403));
  await gaby.post(`agenda/${suya.id}`, { estado: 'no-vino' });
  await admin.post('agenda', { fecha: manana, hora: '18:00', cuentaId: ids.Gaby, clienta: 'rosita jara' });
  const otra = (await admin.pedir(`agenda?fecha=${manana}`)).data.citas.find((c) => c.hora === '18:00');
  assert.equal(otra.faltas, 1);
});

test('aseo por turnos: se reparte entre las que marcaron que vienen', async () => {
  const admin = await configurar();
  const gaby = await crearYEntrar(admin, 'Gaby', 'socia', '16.1.1.1');
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '16.1.1.2');
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  await gaby.post('disponibilidad', { fecha: hoy, estado: 'todo' });
  await kata.post('disponibilidad', { fecha: hoy, estado: 'manana' });
  const todos = [0, 1, 2, 3, 4, 5, 6];
  await admin.post('tareas', { lote: [{ texto: 'Barrer', cuentaId: -1, dias: todos }, { texto: 'Toallas', cuentaId: -1, dias: todos }] });
  const g = await gaby.pedir('tareas');
  const k = await kata.pedir('tareas');
  assert.equal(g.data.mias.length + k.data.mias.length, 2);
  assert.equal(g.data.mias.length, 1, 'una para cada una');
  assert.match(g.data.mias[0].quien, /Gaby \(turno\)/);
});

test('se puede cambiar el correo de una cuenta (sin repetir)', async () => {
  const admin = await configurar();
  const r = await admin.post('cuentas', { nombre: 'Gaby', email: 'gaby@pendiente.naamastudio.cl', rol: 'socia', extras: [] });
  await admin.post('cuentas', { nombre: 'Kata', email: 'kata@pendiente.naamastudio.cl', rol: 'equipo', extras: [] });
  assert.equal((await admin.post(`cuentas/${r.data.cuenta.id}`, { email: 'kata@pendiente.naamastudio.cl' })).status, 409);
  const ok = await admin.post(`cuentas/${r.data.cuenta.id}`, { email: 'Gaby@Gmail.com' });
  assert.equal(ok.data.cuenta.email, 'gaby@gmail.com');
});

test('avisos push: cifrado correcto (RFC 8291) y llegan a la profesional y a las que vienen ese día', async () => {
  const { cifrar } = await import('../portal-api/push.js');
  const b64u = (b) => Buffer.from(b).toString('base64url');
  // Un «celular» de prueba con sus llaves.
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPub = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const sub = { endpoint: 'https://push.ejemplo/abc', keys: { p256dh: b64u(uaPub), auth: b64u(auth) } };
  const cuerpo = await cifrar(sub, '{"titulo":"Hola"}');
  // Descifrar como lo haría el celular.
  const sal = cuerpo.slice(0, 16);
  const idlen = cuerpo[20];
  const asPub = cuerpo.slice(21, 21 + idlen);
  const datos = cuerpo.slice(21 + idlen);
  const as = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secreto = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: as }, ua.privateKey, 256));
  const hk = async (s, ikm, info, bits) =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info }, await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']), bits));
  const te = new TextEncoder();
  const ikm = await hk(auth, secreto, new Uint8Array([...te.encode('WebPush: info\0'), ...uaPub, ...asPub]), 256);
  const cek = await hk(sal, ikm, te.encode('Content-Encoding: aes128gcm\0'), 128);
  const nonce = await hk(sal, ikm, te.encode('Content-Encoding: nonce\0'), 96);
  const plano = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), datos));
  assert.equal(new TextDecoder().decode(plano.slice(0, -1)), '{"titulo":"Hola"}');
  assert.equal(plano.at(-1), 2);

  // Agenda: avisa a Gaby (su hora) y a Kata (viene ese día), no a Diego (la anotó) ni a Vivy (no viene).
  const admin = await configurar();
  const gaby = await crearYEntrar(admin, 'Gaby', 'socia', '17.1.1.1');
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '17.1.1.2');
  const vivy = await crearYEntrar(admin, 'Vivy', 'duena', '17.1.1.3');
  const llave = (await gaby.pedir('avisos/llave')).data.llave;
  assert.equal(deB64(llave).length, 65);
  for (const [c, n] of [[gaby, 'g'], [kata, 'k'], [vivy, 'v'], [admin, 'd']]) {
    await c.post('avisos/suscribir', { suscripcion: { endpoint: `https://push.ejemplo/${n}`, keys: sub.keys } });
  }
  const manana = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(Date.now() + 86400000));
  await kata.post('disponibilidad', { fecha: manana, estado: 'todo' });
  await vivy.post('disponibilidad', { fecha: manana, estado: 'no' });
  const llegaron = [];
  env.PUSH_FETCH = async (url, op) => {
    assert.match(op.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    assert.equal(op.headers['Content-Encoding'], 'aes128gcm');
    llegaron.push(url.split('/').pop());
    return new Response('', { status: url.endsWith('/k') ? 410 : 201 });
  };
  const ids = Object.fromEntries((await admin.pedir('cuentas')).data.cuentas.map((x) => [x.nombre, x.id]));
  const r = await admin.post('agenda', { fecha: manana, hora: '15:00', cuentaId: ids.Gaby, clienta: 'Rosita', servicio: 'Manos' });
  assert.deepEqual(llegaron.sort(), ['g', 'k']);
  assert.equal(r.data.avisadas, 1, 'la de Kata ya no existe (410) y se borra');
  assert.equal((await kata.pedir('avisos/llave')).data.suscripciones, 0);
});

test('insumos: bajo el mínimo entra solo a la lista de compras y «se acabó» lo deja urgente', async () => {
  const admin = await configurar();
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '16.1.1.2');
  const r = await admin.post('insumos', { nombre: 'Tinte', variante: '5', marca: 'Igora', unidad: 'g', tamano: 60, minimo: 1, envases: 2 });
  assert.equal(r.status, 201);
  const id = r.data.producto.id;
  // Usa 70 g: queda 50 g (menos de 1 envase) → entra a la lista.
  const u = await kata.post('insumos/uso', { servicio: 'Color', items: [{ productoId: id, cantidad: 70 }] });
  assert.equal(u.data.enLista, 1);
  let compras = (await admin.pedir('compras')).data.pedidos.filter((p) => p.productoId === id && p.estado === 'pedido');
  assert.equal(compras.length, 1);
  // Otro uso no duplica el pedido.
  await kata.post('insumos/uso', { servicio: 'Color', items: [{ productoId: id, cantidad: 10 }] });
  // Se acabó: queda en cero y urgente.
  assert.equal((await kata.post(`insumos/${id}/se-acabo`, {})).status, 200);
  compras = (await admin.pedir('compras')).data.pedidos.filter((p) => p.productoId === id && p.estado === 'pedido');
  assert.equal(compras.length, 1);
  assert.equal(compras[0].urgente, true);
  const prod = (await kata.pedir('insumos')).data.productos.find((p) => p.id === id);
  assert.equal(prod.stock, 0);
});


test('calendario: link .ics privado por persona, solo con sus horas', async () => {
  const admin = await configurar();
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '17.1.1.2');
  await crearYEntrar(admin, 'Gaby', 'socia', '17.1.1.3');
  const ids = Object.fromEntries((await admin.pedir('cuentas')).data.cuentas.map((x) => [x.nombre, x.id]));
  const manana = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(Date.now() + 86400000));
  await admin.post('agenda', { fecha: manana, hora: '15:00', minutos: 90, cuentaId: ids.Kata, clienta: 'Rosita, la de siempre', servicio: 'Manos' });
  await admin.post('agenda', { fecha: manana, hora: '16:00', cuentaId: ids.Gaby, clienta: 'Otra', servicio: 'Pies' });
  const k = (await kata.pedir('calendario')).data;
  assert.equal(k.todas, null);
  const res = await manejar(new Request(k.propio), env);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Content-Type'), /text\/calendar/);
  const ics = await res.text();
  assert.match(ics, /SUMMARY:Rosita\\, la de siempre · Manos/);
  assert.doesNotMatch(ics, /Otra/);
  const f = manana.replace(/-/g, '');
  assert.match(ics, new RegExp(`DTSTART;TZID=America/Santiago:${f}T150000`));
  assert.match(ics, new RegExp(`DTEND;TZID=America/Santiago:${f}T163000`));
  // Diego (admin) además tiene el de todo el salón.
  const a = (await admin.pedir('calendario')).data;
  const todo = await (await manejar(new Request(a.todas), env)).text();
  assert.match(todo, /Kata · Rosita/);
  assert.match(todo, /Gaby · Otra/);
  // Un link inventado no sirve, y al pedir uno nuevo el anterior deja de funcionar.
  assert.equal((await manejar(new Request(k.propio.replace(/[0-9a-f]{48}/, 'a'.repeat(48))), env)).status, 404);
  await kata.post('calendario/nuevo', {});
  assert.equal((await manejar(new Request(k.propio), env)).status, 404);
});

test('avisos programados: el de mañana y el resumen del lunes salen una sola vez y a su hora', async () => {
  const admin = await configurar();
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '18.1.1.2');
  const ids = Object.fromEntries((await admin.pedir('cuentas')).data.cuentas.map((x) => [x.nombre, x.id]));
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  const manana = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date(Date.now() + 86400000));
  await admin.post('agenda', { fecha: manana, hora: '11:00', cuentaId: ids.Kata, clienta: 'Rosita', servicio: 'Manos' });
  // Antes de las 18:00 no hace nada.
  env.RELOJ = `${hoy}T12:00:00-03:00`;
  let r = await admin.post('cron', {});
  assert.equal(r.data.hecho.manana, undefined);
  // A las 19:00 avisa una vez.
  env.RELOJ = `${hoy}T19:00:00-03:00`;
  r = await admin.post('cron', {});
  assert.equal(r.data.hecho.manana.citas, 1);
  assert.equal(r.data.hecho.manana.sinConfirmar, 1);
  r = await kata.pedir('agenda/nuevas'); // el respaldo no lo repite
  assert.equal(r.status, 200);
  r = await admin.post('cron', {});
  assert.equal(r.data.hecho.manana, undefined);
  // Resumen del lunes a las 10:00.
  env.RELOJ = '2030-01-07T10:00:00-03:00'; // un lunes que no es hoy
  r = await admin.post('cron', {});
  assert.ok(r.data.hecho.semana.lineas.length >= 2);
  r = await admin.post('cron', {});
  assert.equal(r.data.hecho.semana, undefined);
  delete env.RELOJ;
});

test('tu día: en la mañana lo de hoy (clientas, aseo, días) y en la tarde lo que falta', async () => {
  const admin = await configurar();
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '19.1.1.2');
  await crearYEntrar(admin, 'Valeria', 'equipo', '19.1.1.3');
  const ids = Object.fromEntries((await admin.pedir('cuentas')).data.cuentas.map((x) => [x.nombre, x.id]));
  const dia = '2026-11-17'; // martes
  assert.equal((await admin.post('tareas', { texto: 'Barrer', cuentaId: ids.Kata, dias: [2] })).status, 201);
  await admin.post('agenda', { fecha: dia, hora: '11:00', cuentaId: ids.Kata, clienta: 'Rosita', servicio: 'Manos' });
  env.RELOJ = `${dia}T10:30:00-03:00`;
  let r = await admin.post('cron', {});
  // Kata (clienta + aseo + marcar días). Valeria no viene hoy y Diego no tiene nada → no les llega.
  assert.equal(r.data.hecho.dia.personas, 1);
  assert.equal((await admin.post('cron', {})).data.hecho.dia, undefined);
  // Kata barre; en la tarde igual le recuerda anotar en Mi mes. Diego ve que no hay servicios anotados.
  const t = (await admin.pedir('tareas')).data.lista.find((x) => x.texto === 'Barrer');
  assert.equal((await kata.post(`tareas/${t.id}/hecha`, {})).status, 200);
  env.RELOJ = `${dia}T16:30:00-03:00`;
  r = await admin.post('cron', {});
  assert.equal(r.data.hecho.tarde.personas, 2);
  // Domingo no hay.
  env.RELOJ = '2026-11-22T10:30:00-03:00';
  assert.equal((await admin.post('cron', {})).data.hecho.dia, undefined);
  delete env.RELOJ;
});

test('clientas: encuentra el mismo número con dos nombres y las junta sin perder visitas', async () => {
  const admin = await configurar();
  await admin.post('clientas', { contactos: [{ nombre: 'Naty Aravena', telefono: '+56 9 1111 2222' }], origen: 'manual' });
  const todas = (await admin.pedir('clientas')).data.clientas;
  const naty = todas.find((c) => c.nombre === 'Naty Aravena');
  // Simula la repetida con el mismo número en otro formato (como pasó en producción).
  await env.DB.prepare("INSERT INTO clientas (nombre, telefono, origen, creada) VALUES ('Naly Aravena', '56911112222', 'manual', '2026-01-01')").run();
  const naly = (await admin.pedir('clientas')).data.clientas.find((c) => c.nombre === 'Naly Aravena');
  await admin.post(`clientas/${naly.id}/visita`, { fecha: '2026-11-10' });
  await admin.post(`clientas/${naly.id}/ficha`, { alergias: 'Amoníaco' });
  const rep = (await admin.pedir('clientas/repetidas')).data;
  assert.equal(rep.mismoNumero.length, 1);
  assert.equal((await admin.post(`clientas/${naty.id}/juntar`, { con: naly.id, nombre: 'Naty Aravena' })).status, 200);
  const despues = (await admin.pedir('clientas')).data.clientas.filter((c) => /Aravena/.test(c.nombre));
  assert.equal(despues.length, 1);
  assert.equal(despues[0].visitas, 1);
  const ficha = (await admin.pedir(`clientas/${naty.id}/ficha`)).data;
  assert.match(JSON.stringify(ficha), /Amoníaco/);
  assert.equal((await admin.pedir('clientas/repetidas')).data.mismoNumero.length, 0);
});

test('ayuda: el equipo escribe, admin lo ve, responde y lo marca resuelto', async () => {
  const admin = await configurar();
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '21.1.1.2');
  assert.equal((await kata.post('ayuda', { tipo: 'falta', texto: 'Falta el tinte 5', pantalla: 'Insumos' })).status, 201);
  assert.equal((await kata.post('ayuda', { tipo: 'falla', texto: '' })).status, 400);
  const a = (await admin.pedir('ayuda')).data;
  assert.equal(a.admin, true);
  assert.equal(a.lista[0].quien, 'Kata');
  assert.equal((await kata.post(`ayuda/${a.lista[0].id}`, { estado: 'resuelta' })).status, 403);
  assert.equal((await admin.post(`ayuda/${a.lista[0].id}`, { estado: 'resuelta', respuesta: 'Ya lo compramos' })).status, 200);
  const k = (await kata.pedir('ayuda')).data;
  assert.equal(k.admin, false);
  assert.equal(k.lista[0].estado, 'resuelta');
  assert.equal(k.lista[0].respuesta, 'Ya lo compramos');
});

test('precios automáticos: el proveedor más barato es el costo, clientas con margen en números cerrados y equipo a costo', async () => {
  const admin = await configurar();
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '22.1.1.2');
  const r = await admin.post('insumos', {
    nombre: 'Bebida energética', categoria: 'Otros', unidad: 'u', tamano: 1, envases: 12, uso: 'venta',
    proveedores: [{ proveedor: 'Lider', precio: '1.190' }, { proveedor: 'Mayorista 10', precio: '890' }],
    margen: 60, alCosto: true,
  });
  assert.equal(r.status, 201);
  const p = (await admin.pedir('insumos')).data.productos.find((x) => x.nombre === 'Bebida energética');
  assert.equal(p.costo, 890);
  assert.equal(p.proveedor, 'Mayorista 10');
  assert.equal(p.precioVenta, 1500); // 890 × 1,6 = 1.424 → $1.500
  assert.equal(p.precioEquipo, 900);
  assert.equal(p.proveedores.length, 2);
  // Kata ve el precio al equipo y los proveedores, pero no los precios de compra.
  const k = (await kata.pedir('insumos')).data.productos.find((x) => x.id === p.id);
  assert.equal(k.precioEquipo, 900);
  assert.equal(k.costo, undefined);
  assert.equal(k.proveedores[0].precio, undefined);
  // Venta al equipo usa el precio de costo.
  assert.equal((await kata.post(`insumos/${p.id}/venta`, { unidades: 2, paraEquipo: true })).status, 200);
  const v = await env.DB.prepare('SELECT total FROM ventas WHERE producto_id = ?').bind(p.id).first();
  assert.equal(v.total, 1800);
});

test('precios de servicios: admin los cambia, la página los lee y se pueden devolver al original', async () => {
  const admin = await configurar();
  const kata = await crearYEntrar(admin, 'Kata', 'equipo', '23.1.1.2');
  const clave = 'Depilación|Depilación Rebaje Completo';
  assert.equal((await kata.post('precios-servicios', { clave, precio: '25000' })).status, 403);
  assert.equal((await admin.post('precios-servicios', { cambios: [{ clave, precio: '25000', tiempo: '30 min' }] })).status, 200);
  const r = await manejar(new Request('https://naamastudio.cl/api/portal/precios-servicios'), env);
  const d = await r.json();
  assert.deepEqual(d.cambios[clave], { precio: '25.000', tiempo: '30 min' });
  await admin.post('precios-servicios', { cambios: [{ clave, volver: true }] });
  const d2 = await (await manejar(new Request('https://naamastudio.cl/api/portal/precios-servicios'), env)).json();
  assert.equal(d2.cambios[clave], undefined);
});

test('«¿Quién vino?» se llena solo con Mi mes y la planilla; lo dudoso queda por confirmar', async () => {
  const { admin, gaby } = await crearEquipo();
  await admin.post('clientas', {
    contactos: [
      { nombre: 'Rosa Oteiza', telefono: '911110001' },
      { nombre: 'Claudia Pérez', telefono: '911110002' },
      { nombre: 'Claudia Soto', telefono: '911110003' },
    ],
    origen: 'contacto',
  });
  // Mi mes: «Rosa» calza con una sola clienta → visita anotada.
  await gaby.post('mi-mes', { servicio: 'Manos', clienta: 'Rosa', monto: 23000, fecha: '2026-11-02' });
  // «Claudia» calza con dos → por confirmar.
  await gaby.post('mi-mes', { servicio: 'Pies', clienta: 'Claudia', monto: 25000, fecha: '2026-11-03' });
  env.RELOJ = '2026-11-20T15:00:00Z';
  const lista = await admin.pedir('clientas');
  const rosa = lista.data.clientas.find((c) => c.nombre === 'Rosa Oteiza');
  assert.equal(rosa.visitas, 1);
  assert.equal(rosa.ultimaVisita, '2026-11-02');

  // La planilla contesta solo si el código es real.
  const { procesarFilas, filasDePlanilla } = await import('../portal-api/visitasAuto.js');
  const filas = filasDePlanilla([
    { f: '2026-03-10', c: 'Rosa ', s: 'Limpieza facial' },
    { f: '2026-03-10', c: 'Rosa', s: 'Limpieza facial' },
    { f: '2026-04-01', c: 'Claudia', s: 'Color' },
    { f: '2026-04-02', c: 'Caja', s: 'Venta' },
    { f: 'malo', c: 'Ana', s: 'x' },
  ]);
  const r = await procesarFilas(env.DB, filas, { hoy: '2026-11-20', ts: '2026-11-20T15:00:00Z' });
  assert.equal(r.anotadas, 1);
  assert.equal(r.porConfirmar, 1);
  // Repetir no duplica.
  assert.equal((await procesarFilas(env.DB, filas, { hoy: '2026-11-20', ts: 'x' })).nuevas, 0);

  const gabyNo = await gaby.pedir('visitas/por-confirmar');
  assert.equal(gabyNo.status, 403);
  const pc = await admin.pedir('visitas/por-confirmar');
  assert.equal(pc.data.grupos.length, 1);
  assert.equal(pc.data.grupos[0].n, 2);
  assert.equal(pc.data.grupos[0].candidatas.length, 2);
  const soto = pc.data.grupos[0].candidatas.find((c) => c.nombre === 'Claudia Soto');
  const ok = await admin.post('visitas/por-confirmar', { clave: pc.data.grupos[0].clave, clientaId: soto.id });
  assert.equal(ok.data.anotadas, 2);
  const despues = await admin.pedir('clientas');
  assert.equal(despues.data.clientas.find((c) => c.nombre === 'Claudia Soto').visitas, 2);
  assert.equal((await admin.pedir('visitas/por-confirmar')).data.grupos.length, 0);

  // Una clienta nueva que calza sola con lo pendiente se lleva sus visitas.
  await procesarFilas(env.DB, filasDePlanilla([{ f: '2026-05-05', c: 'Maite', s: 'Corte' }]), { hoy: '2026-11-20', ts: 'x' });
  await admin.post('clientas', { contactos: [{ nombre: 'Maite González', telefono: '911110009' }], origen: 'contacto' });
  const maite = (await admin.pedir('clientas')).data.clientas.find((c) => c.nombre === 'Maite González');
  assert.equal(maite.visitas, 1);

  // Sin planilla conectada, traer no rompe nada.
  const t = await admin.post('visitas/planilla', {});
  assert.equal(t.data.planillaConectada, false);
});

test('horas libres públicas: dicen qué hora está tomada, sin datos de la clienta', async () => {
  const admin = await configurar();
  const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Santiago' }).format(new Date());
  const r = await admin.post('agenda', { fecha: hoy, hora: '15:30', clienta: 'Clienta Secreta', servicio: 'Balayage', telefono: '+56911111111', minutos: 90 });
  assert.equal(r.status, 201);
  const anonimo = cliente('9.9.9.9');
  const h = await anonimo.pedir(`publico/horas?fecha=${hoy}`);
  assert.equal(h.status, 200);
  const diego = h.data.personas.find((p) => p.nombre === 'Diego');
  assert.deepEqual(diego.ocupadas, [['15:30', 90]]);
  const texto = JSON.stringify(h.data);
  assert.ok(!texto.includes('Secreta') && !texto.includes('Balayage') && !texto.includes('5691111'));
  assert.equal((await anonimo.pedir('publico/horas?fecha=2001-01-01')).status, 400);
});

test('reserva desde la web: queda «pedida» en la agenda y no deja tomar la misma hora dos veces', async () => {
  const { admin } = await crearEquipo();
  // Próximo día hábil (no domingo)
  let d = new Date(Date.now() + 2 * 86400000);
  if (d.getUTCDay() === 0) d = new Date(d.getTime() + 86400000);
  const fecha = d.toISOString().slice(0, 10);
  const web = cliente('7.7.7.7');
  const r = await web.post('publico/reserva', { fecha, hora: '15:30', servicio: 'Esmaltado permanente', minutos: 60, nombre: 'Antonia', persona: 'Gaby' });
  assert.equal(r.status, 201);
  assert.equal(r.data.con, 'Gaby');
  const otra = await cliente('8.8.8.8').post('publico/reserva', { fecha, hora: '15:30', servicio: 'Esmaltado permanente', nombre: 'Otra', persona: '', candidatas: ['Gaby'] });
  assert.equal(otra.status, 409);
  const ag = await admin.pedir(`agenda?fecha=${fecha}`);
  const cita = ag.data.citas.find((c) => c.clienta === 'Antonia');
  assert.equal(cita.estado, 'pedida');
  assert.equal(cita.por, 'Web');
  // Horas que no existen o días pasados no se aceptan
  assert.equal((await web.post('publico/reserva', { fecha, hora: '03:00', servicio: 'X', nombre: 'Y', persona: 'Gaby' })).status, 400);
  assert.equal((await web.post('publico/reserva', { fecha: '2001-01-02', hora: '10:30', servicio: 'X', nombre: 'Y', persona: 'Gaby' })).status, 400);
});

test('visitas a la web: se cuentan sin datos personales y solo Administración las ve', async () => {
  const { admin, gaby } = await crearEquipo();
  const web = cliente('6.6.6.6');
  assert.equal((await web.post('publico/visita', { tipo: 'visita', clave: '/servicios' })).status, 200);
  await web.post('publico/visita', { tipo: 'visita', clave: '/servicios' });
  await web.post('publico/visita', { tipo: 'origen', clave: 'instagram' });
  await web.post('publico/visita', { tipo: 'whatsapp', clave: '/reservar' });
  assert.equal((await web.post('publico/visita', { tipo: 'visita', clave: '<script>' })).status, 400);
  const v = await admin.pedir('visitas?dias=7');
  assert.equal(v.data.visitas, 2);
  assert.equal(v.data.whatsapp, 1);
  assert.deepEqual(v.data.origenes, [{ clave: 'instagram', n: 1 }]);
  assert.equal((await gaby.pedir('visitas')).status, 403);
});

test('reserva web: si eligió especialista, queda con ella aunque mande la lista completa', async () => {
  const admin = await configurar();
  await admin.post('cuentas', { nombre: 'Viviana', email: 'vivi@naama.cl', rol: 'equipo' });
  await admin.post('cuentas', { nombre: 'Valeria', email: 'vale@naama.cl', rol: 'equipo' });
  let d = new Date(Date.now() + 3 * 86400000);
  if (d.getUTCDay() === 0) d = new Date(d.getTime() + 86400000);
  const r = await cliente('5.5.5.5').post('publico/reserva', { fecha: d.toISOString().slice(0, 10), hora: '10:30', servicio: 'Corte de Dama', nombre: 'Ana', persona: 'Valeria', candidatas: ['Viviana', 'Valeria'] });
  assert.equal(r.status, 201);
  assert.equal(r.data.con, 'Valeria');
});

test('correos por Google: la gift card y la bienvenida salen por el script, que solo recibe un código', async () => {
  const admin = await configurar();
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const g = await admin.post('giftcards', { para: 'Antonia <b>', monto: '30.000', medio: 'Efectivo' });
  assert.equal(g.status, 201);

  // Sin conectar: queda guardado.
  let r = await admin.post(`giftcards/${g.data.giftcard.id}/correo`, { email: 'antonia@correo.cl', png: PNG });
  assert.equal(r.data.estado, 'pendiente');
  assert.equal((await admin.post(`giftcards/${g.data.giftcard.id}/correo`, { email: 'malo', png: PNG })).status, 400);
  assert.equal((await admin.post(`giftcards/${g.data.giftcard.id}/correo`, { email: 'a@b.cl', png: 'data:text/html,hola' })).status, 400);

  const llegados = [];
  env.CORREO_FETCH = async (url, opciones) => {
    assert.match(url, /script\.google\.com/);
    const { token } = JSON.parse(opciones.body);
    assert.match(token, /^[0-9a-f]{64}$/);
    assert.equal(Object.keys(JSON.parse(opciones.body)).length, 1, 'al script solo le llega el código');
    const c = await cliente('8.8.8.8').pedir(`correo/${token}`);
    assert.equal(c.status, 200);
    llegados.push({ token, ...c.data.correo });
    return new Response(JSON.stringify({ ok: true }));
  };
  assert.equal((await admin.post('correos/conectar', { url: 'https://evil.example/exec' })).status, 400);
  r = await admin.post('correos/conectar', { url: 'https://script.google.com/macros/s/AKfycbx_abcdefghijklmnopqrstuvwxyz/exec' });
  assert.equal(r.data.enviados, 1, 'el que esperaba sale al conectar');
  assert.equal(llegados[0].para, 'antonia@correo.cl');
  assert.match(llegados[0].html, /Antonia &lt;b&gt;/, 'los datos van escapados');
  assert.match(llegados[0].html, /cid:tarjeta/);
  assert.match(llegados[0].html, new RegExp(g.data.giftcard.codigo));
  assert.ok(llegados[0].imagen.startsWith('iVBOR'));

  // Ya enviado: el código no vuelve a servir y no quedan datos guardados.
  assert.equal((await cliente('8.8.8.8').pedir(`correo/${llegados[0].token}`)).status, 404);
  const fila = await env.DB.prepare('SELECT html, imagen, estado FROM correos WHERE id = 1').first();
  assert.equal(fila.estado, 'enviado');
  assert.equal(fila.html, null);
  assert.equal(fila.imagen, null);

  // Cuenta nueva: le llega la bienvenida con su clave temporal.
  r = await admin.post('cuentas', { nombre: 'Kata Pérez', email: 'kata@correo.cl', rol: 'equipo', extras: [] });
  assert.equal(r.status, 201);
  assert.equal(r.data.correo, 'enviado');
  assert.equal(llegados[1].para, 'kata@correo.cl');
  assert.match(llegados[1].html, new RegExp(r.data.claveTemporal));
  assert.match(llegados[1].html, /Hola Kata:/);

  // Solo Administración ve y conecta los correos.
  const kata = cliente('7.7.7.7');
  await kata.post('entrar', { email: 'kata@correo.cl', clave: r.data.claveTemporal });
  assert.equal((await kata.pedir('correos')).status, 403);
  const lista = await admin.pedir('correos');
  assert.equal(lista.data.conectado, true);
  assert.equal(lista.data.correos.length, 2);
  assert.equal(lista.data.correos[0].html, undefined);
});
